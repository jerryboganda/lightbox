import { db, now } from '../db';
import { recordAttempt, type Confidence } from '../progress';
import { trackMistake } from '../mistakes';
import { questionTopics } from '../analytics';
import { images } from '../../lib/data';
import { isContested, revealOf, type Filters, type Reveal } from '../../lib/quiz';
import { GRACE, GRADES, MAX_ITEM_MS, mcqByQid, type AnswerRow, type ExamRow, type Grade, type Item } from './pool';
import { createToacs, insert } from './create';

// ---- reading -------------------------------------------------------------
export const own = (userId: number, id: number) =>
  db.prepare('SELECT * FROM exams WHERE id = ? AND user_id = ?').get(id, userId) as ExamRow | undefined;
// Skips items the regenerated data no longer has, so an old session never 500s.
const imageFiles = new Set(images.map((i) => i.file));
export const itemsOf = (e: ExamRow) =>
  (JSON.parse(e.items) as Item[]).filter((i) => (e.mode === 'toacs' ? imageFiles.has(i.q) : mcqByQid.has(i.q)));
export const configOf = (e: ExamRow) =>
  JSON.parse(e.config) as {
    pos?: number;
    seconds?: number;
    group?: string;
    filters?: Filters;
    fix?: string;
    before?: number | null;
    own?: number;
  };
export const deadlineOf = (e: ExamRow) => (e.time_limit ? e.started_at + e.time_limit * 1000 : null);
export const answersOf = (examId: number) =>
  new Map(
    (
      db
        .prepare('SELECT item_id, choice, correct, flagged, ms, answered_at FROM exam_answers WHERE exam_id = ?')
        .all(examId) as AnswerRow[]
    ).map((a) => [a.item_id, a]),
  );

// Opening a timed session after its deadline settles it first.
export function load(userId: number, id: number) {
  const e = own(userId, id);
  if (!e) return null;
  const dl = deadlineOf(e);
  return !e.finished_at && dl && now() > dl + GRACE ? finishRow(e) : e;
}

// ---- answering -----------------------------------------------------------
export interface Save {
  item: string;
  choice?: string | null;
  flagged?: boolean;
  ms?: number;
  pos?: number;
  confidence?: Confidence | null;
}
type SaveResult =
  | { ok: true; correct?: number | null; reveal?: Reveal; topics?: ReturnType<typeof questionTopics>; done?: true }
  | { error: string; status: number; finished?: boolean; reveal?: Reveal };

// One transaction: the exam_answers row and any mcq_attempts row land together.
export const saveAnswer = (userId: number, examId: number, s: Save) => db.transaction(() => save(userId, examId, s))();

function save(userId: number, examId: number, s: Save): SaveResult {
  const e = own(userId, examId);
  if (!e) return { error: 'Session not found.', status: 404 };
  // A finished practice quiz still takes late time and flags (it finishes itself while the player is open).
  const late = !!e.finished_at && e.mode === 'quiz' && s.choice === undefined;
  if (e.finished_at && !late) return { error: 'This session is already finished.', status: 409, finished: true };
  const items = itemsOf(e);
  if (!items.some((i) => i.q === s.item)) return { error: 'That item is not in this session.', status: 400 };
  const dl = deadlineOf(e);
  if (dl && now() > dl + GRACE) {
    finishRow(e);
    return { error: 'Time is up.', status: 409, finished: true };
  }

  const prev = db
    .prepare(
      'SELECT item_id, choice, correct, flagged, ms, answered_at FROM exam_answers WHERE exam_id = ? AND item_id = ?',
    )
    .get(examId, s.item) as AnswerRow | undefined;
  let { choice = null, correct = null, flagged = 0, ms = 0, answered_at = null } = prev ?? {};
  ms = Math.min(ms + Math.max(0, Math.min(MAX_ITEM_MS, Math.round(s.ms ?? 0))), 24 * 3_600_000);
  if (s.flagged !== undefined) flagged = s.flagged ? 1 : 0;
  let feedback: ReturnType<typeof recordAttempt> | undefined;

  if (s.choice !== undefined) {
    if (e.mode === 'toacs') {
      if (s.choice !== null && !GRADES.includes(s.choice as Grade))
        return { error: 'Grade with got, partial or missed.', status: 400 };
      choice = s.choice; // null takes a grade back
      correct = choice === 'got' ? 1 : choice === 'missed' ? 0 : null;
      answered_at = choice ? now() : null;
      // Partly and Missed bring the station back on the mistake schedule.
      if (choice) trackMistake(userId, `TOACS:${s.item}`, choice, choice === 'got' ? 1 : 0);
    } else {
      const m = mcqByQid.get(s.item)!;
      if (s.choice !== null && !Object.hasOwn(m.options, s.choice)) return { error: 'Unknown option.', status: 400 };
      if (e.mode === 'quiz') {
        if (choice) return { error: 'You already checked this question.', status: 409, reveal: revealOf(m) };
        if (s.choice === null) return { error: 'Choose an option first.', status: 400 };
        feedback = recordAttempt(userId, m.qid, s.choice, ms, 'quiz', s.confidence ?? null)!;
        correct = feedback.correct;
      }
      choice = s.choice;
      answered_at = choice ? now() : null;
    }
  }
  db.prepare(
    `INSERT INTO exam_answers (exam_id, item_id, choice, correct, flagged, ms, answered_at) VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT (exam_id, item_id) DO UPDATE SET choice = excluded.choice, correct = excluded.correct, flagged = excluded.flagged, ms = excluded.ms, answered_at = excluded.answered_at`,
  ).run(examId, s.item, choice, correct, flagged, ms, answered_at);
  if (s.pos !== undefined && s.pos >= 0 && s.pos < items.length)
    db.prepare(`UPDATE exams SET config = json_set(config, '$.pos', ?) WHERE id = ?`).run(s.pos, examId);
  // A practice quiz ends with its last checked question, so it counts (Fix-it) without pressing Finish.
  let done = late;
  if (feedback) {
    const answers = answersOf(examId);
    if (items.every((i) => answers.get(i.q)?.choice)) {
      finishRow(e);
      done = true;
    }
  }
  return { ok: true, ...feedback, ...(done && { done }) };
}

export function finish(userId: number, id: number) {
  const e = own(userId, id);
  return e ? (e.finished_at ? e : finishRow(e)) : null;
}

export function finishRow(e: ExamRow): ExamRow {
  return db.transaction(() => {
    const fresh = db.prepare('SELECT * FROM exams WHERE id = ?').get(e.id) as ExamRow;
    if (fresh.finished_at) return fresh;
    const items = itemsOf(fresh),
      ans = answersOf(fresh.id);
    let score = 0,
      total = 0;
    if (fresh.mode === 'toacs') {
      total = items.length;
      for (const a of ans.values()) score += a.choice === 'got' ? 1 : a.choice === 'partial' ? 0.5 : 0;
    } else {
      const mark = db.prepare('UPDATE exam_answers SET correct = ? WHERE exam_id = ? AND item_id = ?');
      for (const { q } of items) {
        const m = mcqByQid.get(q),
          a = ans.get(q);
        if (!m) continue;
        if (m.key && !isContested(m.verdict)) total++;
        if (!a?.choice) continue;
        if (fresh.mode === 'exam') {
          const r = recordAttempt(fresh.user_id, q, a.choice, a.ms, 'exam');
          mark.run(r?.correct ?? null, fresh.id, q);
          if (r?.correct === 1) score++;
        } else if (a.correct === 1) score++;
      }
    }
    const dl = deadlineOf(fresh);
    const at = dl ? Math.min(now(), dl) : now();
    db.prepare('UPDATE exams SET finished_at = ?, score = ?, total = ? WHERE id = ?').run(at, score, total, fresh.id);
    return { ...fresh, finished_at: at, score, total };
  })();
}

// "Retake wrong ones" / "Repeat missed": a fresh practice session from what was not got right.
export function retake(userId: number, id: number): number | string {
  const e = own(userId, id);
  if (!e?.finished_at) return 'Finish the session first.';
  const ans = answersOf(e.id),
    items = itemsOf(e);
  if (e.mode === 'toacs') {
    const files = items.filter((i) => ans.get(i.q)?.choice !== 'got').map((i) => i.q);
    if (!files.length) return 'Nothing missed in this session.';
    return createToacs(
      userId,
      files.length,
      configOf(e).seconds ?? 60,
      '',
      files,
      `Repeat missed · ${files.length} station${files.length === 1 ? '' : 's'}`,
    );
  }
  const qs = items.filter((i) => mcqByQid.get(i.q)?.key && ans.get(i.q)?.correct !== 1).map((i) => ({ q: i.q }));
  if (!qs.length) return 'No wrong answers to retake.';
  return insert(userId, 'quiz', `Retake · ${qs.length} wrong or unanswered`, { retakeOf: e.id }, qs, null);
}
