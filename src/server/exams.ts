import { randomInt } from 'node:crypto';
import { db, now } from './db';
import { recordAttempt, type Confidence } from './progress';
import { trackMistake } from './mistakes';
import { mcqTopics, questionTopics, weakOnly } from './analytics';
import { facts, images, mcqs, shortFile, SYSTEMS, topicBySlug, type Fact, type Mcq } from '../lib/data';
import {
  HISTORIES,
  isContested,
  isPlayable,
  matcher,
  PAPERS,
  STATUSES,
  type Filters,
  type Mine,
  type PoolItem,
} from '../lib/quiz';
import { pageKey } from '../lib/page-key';
import { DAY, dayKey, fromDayKey, weekStart } from '../lib/time';

export type Mode = 'quiz' | 'exam' | 'toacs';
export type Grade = 'got' | 'partial' | 'missed';
export interface Item {
  q: string;
  o?: string;
} // q: MCQ qid or atlas image file; o: shuffled option letters
export interface ExamRow {
  id: number;
  user_id: number;
  mode: Mode;
  title: string;
  config: string;
  items: string;
  time_limit: number | null;
  started_at: number;
  finished_at: number | null;
  score: number | null;
  total: number | null;
  challenge?: string | null;
}
export interface AnswerRow {
  item_id: string;
  choice: string | null;
  correct: number | null;
  flagged: number;
  ms: number;
  answered_at: number | null;
}

const GRACE = 5000; // network slack after the deadline
export const GRADES: Grade[] = ['got', 'partial', 'missed'];
export const TOACS_SECONDS = [30, 60, 90, 120];
const MAX_ITEM_MS = 600_000;

// ---- question pool -------------------------------------------------------
const words = (s: string) => new Set(s.toLowerCase().match(/[a-z]{4,}/g) || []);
const factsOnPage = new Map<string, Fact[]>();
for (const f of facts) {
  const k = pageKey(f.file, f.unit);
  factsOnPage.set(k, [...(factsOnPage.get(k) ?? []), f]);
}

// MCQs carry no system: borrow it from the fact on the same paper page whose wording overlaps most, else the page majority.
function deriveSystem(q: Mcq) {
  const cand = factsOnPage.get(pageKey(q.file, q.unit)) ?? [];
  if (!cand.length) return 'other';
  const w = words(q.stem + ' ' + Object.values(q.options).join(' '));
  let best = '',
    top = 0;
  for (const f of cand) {
    let s = 0;
    for (const t of words(f.fact)) if (w.has(t)) s++;
    if (s > top) {
      top = s;
      best = f.system;
    }
  }
  if (best) return best;
  const tally = new Map<string, number>();
  for (const f of cand) tally.set(f.system, (tally.get(f.system) ?? 0) + 1);
  return [...tally].sort((a, b) => b[1] - a[1])[0][0];
}

const usable = mcqs.filter(isPlayable);
export const mcqByQid = new Map(usable.map((m) => [m.qid, m]));
export const pool: PoolItem[] = usable.map((m) => ({
  qid: m.qid,
  paper: m.paper,
  system: deriveSystem(m),
  topics: mcqTopics.get(m.qid) ?? [],
  keyed: !!m.key && !isContested(m.verdict), // a key that can be scored; disputed keys are their own set
  disputed: isContested(m.verdict),
  notBlind: m.notBlind,
}));
const poolByQid = new Map(pool.map((p) => [p.qid, p]));

export function mine(userId: number): Mine {
  const latest = db
    .prepare(
      `SELECT qid, correct FROM mcq_attempts a WHERE user_id = ?
                             AND id = (SELECT MAX(id) FROM mcq_attempts b WHERE b.user_id = a.user_id AND b.qid = a.qid)`,
    )
    .all(userId) as { qid: string; correct: number | null }[];
  const marked = db
    .prepare(`SELECT DISTINCT item_id FROM marks WHERE user_id = ? AND item_type = 'mcq'`)
    .all(userId) as { item_id: string }[];
  return {
    answered: latest.map((r) => r.qid),
    wrong: latest.filter((r) => r.correct === 0).map((r) => r.qid),
    marked: marked.map((r) => r.item_id),
  };
}

// ---- creation -----------------------------------------------------------
export interface Build {
  mode: 'quiz' | 'exam';
  filters: Filters;
  count: number;
  shuffle: boolean;
  shuffleOptions: boolean;
  perQuestion: number;
  totalSeconds: number;
  title: string;
}

const strs = (v: unknown, allowed: string[]) =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && allowed.includes(x)))] : [];
const int = (v: unknown, lo: number, hi: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= lo && n <= hi ? n : null;
};

// Untrusted JSON from the builder -> a validated build, or an error message.
export function parseBuild(b: any): Build | string {
  if (!b || typeof b !== 'object') return 'Send a quiz configuration.';
  if (b.mode !== 'quiz' && b.mode !== 'exam') return 'Choose practice or exam mode.';
  const f = b.filters ?? {};
  const history = f.history === 'weak' || HISTORIES.some(([h]) => h === f.history) ? f.history : 'any';
  const count = int(b.count, 1, 200);
  if (count === null) return 'Choose between 1 and 200 questions.';
  let perQuestion = 0,
    totalSeconds = 0;
  if (b.mode === 'exam') {
    const per = int(b.perQuestion, 15, 600),
      total = int(b.totalMinutes, 1, 360);
    if (b.timing === 'total') {
      if (total === null) return 'Total time must be 1 to 360 minutes.';
      totalSeconds = total * 60;
    } else {
      if (per === null) return 'Time per question must be 15 to 600 seconds.';
      perQuestion = per;
    }
  }
  const title =
    typeof b.title === 'string'
      ? b.title
          .replace(/[\u0000-\u001f]/g, '')
          .trim()
          .slice(0, 80)
      : '';
  return {
    mode: b.mode,
    count,
    perQuestion,
    totalSeconds,
    title,
    shuffle: b.shuffle === true,
    shuffleOptions: b.shuffleOptions === true,
    filters: {
      papers: strs(f.papers, Object.keys(PAPERS)),
      systems: strs(f.systems, Object.keys(SYSTEMS)),
      topics: strs(f.topics, [...topicBySlug.keys()]),
      qids: strs(
        f.qids,
        pool.map((p) => p.qid),
      ).slice(0, 40),
      status: strs(
        f.status,
        STATUSES.map(([s]) => s),
      ) as Filters['status'],
      history,
    },
  };
}

function shuffled<T>(a: T[]) {
  const r = [...a];
  for (let i = r.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
}

const insert = (userId: number, mode: Mode, title: string, config: object, items: Item[], timeLimit: number | null) =>
  Number(
    db
      .prepare(
        'INSERT INTO exams (user_id, mode, title, config, items, time_limit, started_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(userId, mode, title, JSON.stringify({ ...config, pos: 0 }), JSON.stringify(items), timeLimit, now())
      .lastInsertRowid,
  );

export function createExam(userId: number, b: Build): number | string {
  const list = pool.filter(matcher(b.filters, mine(userId)));
  if (!list.length) return 'No questions match these filters.';
  const picked = (b.shuffle ? shuffled(list) : list).slice(0, b.count);
  // A timed exam always scores something.
  const scorable = (p: PoolItem) => p.keyed && !p.disputed;
  if (b.mode === 'exam' && !picked.some(scorable)) {
    const keyed = list.find(scorable);
    if (!keyed)
      return 'None of these questions has an answer key, so an exam could not be scored. Practise them instead.';
    picked[picked.length - 1] = keyed;
  }
  const items: Item[] = picked.map((p) => {
    const letters = Object.keys(mcqByQid.get(p.qid)!.options);
    return b.shuffleOptions ? { q: p.qid, o: shuffled(letters).join('') } : { q: p.qid };
  });
  const n = items.length,
    seconds = b.perQuestion * n || b.totalSeconds;
  const title =
    b.title ||
    (b.mode === 'exam'
      ? `Timed exam · ${n} question${n === 1 ? '' : 's'}`
      : `Custom quiz · ${n} question${n === 1 ? '' : 's'}`);
  return insert(
    userId,
    b.mode,
    title,
    { filters: b.filters, shuffle: b.shuffle, shuffleOptions: b.shuffleOptions, perQuestion: b.perQuestion || null },
    items,
    b.mode === 'exam' ? seconds : null,
  );
}

/**
 * "Smart 10": the scorable questions that most need practice, in order: mistakes due again, questions on weak
 * topics not yet got right, questions never tried, then the ones answered right longest ago.
 */
export function smartPick(userId: number, count = 10): string[] {
  const keyed = pool.filter((p) => p.keyed);
  const due = new Set(
    (
      db
        .prepare('SELECT qid FROM mistakes WHERE user_id = ? AND cleared_at IS NULL AND due <= ? ORDER BY due')
        .all(userId, now()) as { qid: string }[]
    ).map((r) => r.qid),
  );
  const last = new Map(
    (
      db
        .prepare('SELECT qid, MAX(created_at) at, correct FROM mcq_attempts WHERE user_id = ? GROUP BY qid')
        .all(userId) as { qid: string; at: number; correct: number | null }[]
    ).map((r) => [r.qid, r]),
  );
  const weak = new Set(weakOnly(userId, 5).map((w) => w.slug));
  const rank = (p: PoolItem) => {
    const a = last.get(p.qid);
    if (due.has(p.qid)) return 0;
    if (a?.correct !== 1 && p.topics.some((t) => weak.has(t))) return 1;
    if (!a) return 2;
    return 3;
  };
  return shuffled(keyed)
    .map((p) => ({ p, r: rank(p), at: last.get(p.qid)?.at ?? 0 }))
    .sort((a, b) => a.r - b.r || (a.r === 3 ? a.at - b.at : 0))
    .slice(0, count)
    .map((x) => x.p.qid);
}

/** A practice quiz of the Smart picks. */
export function createSmart(userId: number, count = 10): number | string {
  const picked = smartPick(userId, Math.max(1, Math.min(40, count)));
  if (!picked.length) return 'No questions to practise yet.';
  return insert(
    userId,
    'quiz',
    `Smart ${picked.length}`,
    { smart: true, shuffle: false, shuffleOptions: false, perQuestion: null },
    picked.map((q) => ({ q })),
    null,
  );
}

/** Questions for one topic: keyed MCQs from the topic's own paper pages first, then the rest of its system. */
export function topicQuestions(slug: string) {
  const t = topicBySlug.get(slug);
  if (!t) return [];
  const own = pool.filter((p) => p.keyed && mcqTopics.get(p.qid)?.includes(slug));
  const ids = new Set(own.map((p) => p.qid));
  return [...own, ...pool.filter((p) => p.keyed && p.system === t.system && !ids.has(p.qid))];
}

export const FIX_COUNT = 3;

/** Fix-it check: a short untimed quiz on a topic, preferring questions the student hasn't yet got right. */
export function createTopicQuiz(
  userId: number,
  slug: string,
  count = FIX_COUNT,
  before: number | null = null,
): number | string {
  const t = topicBySlug.get(slug);
  if (!t) return 'Unknown topic.';
  const m = mine(userId),
    right = new Set(m.answered.filter((q) => !m.wrong.includes(q)));
  const qs = topicQuestions(slug);
  if (!qs.length) return 'No keyed questions cover this topic yet.';
  // The topic's own questions first (ones not yet got right before others), then its system's.
  const ownQ = (p: PoolItem) => !!mcqTopics.get(p.qid)?.includes(slug);
  const order = (l: PoolItem[]) => [
    ...shuffled(l.filter((p) => !right.has(p.qid))),
    ...shuffled(l.filter((p) => right.has(p.qid))),
  ];
  const picked = [...order(qs.filter(ownQ)), ...order(qs.filter((p) => !ownQ(p)))].slice(0, count);
  return insert(
    userId,
    'quiz',
    `Fix-it check · ${t.title}`,
    // own: how many of the topic's own questions were asked; a check with none cannot clear the topic.
    { fix: slug, before, own: picked.filter(ownQ).length, shuffle: true, shuffleOptions: false, perQuestion: null },
    picked.map((p) => ({ q: p.qid })),
    null,
  );
}

/** "Quiz me" from a tutor answer: keyed questions on the topics of the facts it cited, unanswered ones first. */
export function createFactsQuiz(userId: number, factIds: string[], count = 5): number | string {
  const fs = factIds
    .slice(0, 20)
    .map((id) => facts.find((f) => f.id === id))
    .filter((f): f is Fact => !!f);
  const slugs = [...new Set(fs.flatMap((f) => f.topics))].filter((s) => topicBySlug.has(s));
  if (!slugs.length) return 'These facts are not filed under a topic yet.';
  const seen = new Set<string>(),
    qs: PoolItem[] = [];
  // Questions from the cited topics' own pages come before same-system ones.
  const lists = slugs.map(topicQuestions);
  for (const own of [true, false])
    for (const l of lists)
      for (const p of l) {
        if (seen.has(p.qid) || (own && !slugs.some((s) => mcqTopics.get(p.qid)?.includes(s)))) continue;
        seen.add(p.qid);
        qs.push(p);
      }
  if (!qs.length) return 'No keyed questions cover these facts yet.';
  const m = mine(userId),
    done = new Set(m.answered);
  const picked = [
    ...shuffled(qs.filter((p) => !done.has(p.qid)).slice(0, count * 4)),
    ...shuffled(qs.filter((p) => done.has(p.qid))),
  ].slice(0, count);
  const name = topicBySlug.get(slugs[0])!.title + (slugs.length > 1 ? ` +${slugs.length - 1}` : '');
  return insert(
    userId,
    'quiz',
    `Tutor quiz · ${name}`,
    { shuffle: true, shuffleOptions: false, perQuestion: null },
    picked.map((p) => ({ q: p.qid })),
    null,
  );
}

/** The latest Fix-it check on a topic. */
export const lastFix = (userId: number, slug: string) =>
  db
    .prepare(
      `SELECT * FROM exams WHERE user_id = ? AND mode = 'quiz' AND json_extract(config, '$.fix') = ? ORDER BY id DESC LIMIT 1`,
    )
    .get(userId, slug) as ExamRow | undefined;

export const toacsGroup = (sourceFile: string) =>
  shortFile(sourceFile).replace(/^WhatsApp Image .*/, 'WhatsApp images');
export const toacsGroups = () =>
  [...new Set(images.map((i) => toacsGroup(i.sourceFile)))].map((g) => ({
    group: g,
    n: images.filter((i) => toacsGroup(i.sourceFile) === g).length,
  }));

export function createToacs(
  userId: number,
  count: number,
  seconds: number,
  group: string,
  files?: string[],
  title?: string,
): number | string {
  if (!TOACS_SECONDS.includes(seconds)) return 'Choose 30, 60, 90 or 120 seconds per station.';
  let list = files
    ? images.filter((i) => files.includes(i.file)).sort((a, b) => files.indexOf(a.file) - files.indexOf(b.file))
    : images.filter((i) => !group || toacsGroup(i.sourceFile) === group);
  if (!list.length) return 'No images in that source.';
  if (!files) {
    // Missed stations due again first, then ones never graded, then the ones graded longest ago.
    const due = new Set(
      (
        db
          .prepare(
            "SELECT qid FROM mistakes WHERE user_id = ? AND cleared_at IS NULL AND due <= ? AND qid LIKE 'TOACS:%'",
          )
          .all(userId, now()) as { qid: string }[]
      ).map((r) => r.qid.slice(6)),
    );
    const seen = new Map(
      (
        db
          .prepare(
            `SELECT a.item_id file, MAX(a.answered_at) at FROM exam_answers a JOIN exams e ON e.id = a.exam_id
             WHERE e.user_id = ? AND e.mode = 'toacs' AND a.choice IS NOT NULL GROUP BY a.item_id`,
          )
          .all(userId) as { file: string; at: number }[]
      ).map((r) => [r.file, r.at]),
    );
    const rank = (f: string) => (due.has(f) ? 0 : seen.has(f) ? 2 : 1);
    list = shuffled(list)
      .sort((a, b) => rank(a.file) - rank(b.file) || (seen.get(a.file) ?? 0) - (seen.get(b.file) ?? 0))
      .slice(0, Math.max(5, Math.min(30, count)));
  }
  return insert(
    userId,
    'toacs',
    title || `TOACS · ${list.length} stations`,
    { seconds, group },
    list.map((i) => ({ q: i.file })),
    null,
  );
}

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
  | { ok: true; correct?: number | null; key?: string; done?: true }
  | { error: string; status: number; finished?: boolean };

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
  let feedback: { correct: number | null; key: string } | undefined;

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
        if (choice) return { error: 'You already checked this question.', status: 409 };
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

function finishRow(e: ExamRow): ExamRow {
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

// ---- views ---------------------------------------------------------------
export function playerItems(e: ExamRow) {
  return itemsOf(e).map(({ q, o }) => {
    const m = mcqByQid.get(q)!;
    const order = o ? o.split('') : Object.keys(m.options);
    const base = {
      qid: m.qid,
      paper: m.paper,
      stem: m.stem,
      options: order.map((l) => [l, m.options[l]] as [string, string]),
    };
    // Practice mode shows feedback in place; exam mode keeps keys server-side until the end.
    return e.mode === 'quiz'
      ? {
          ...base,
          key: m.key,
          keyEvidence: m.keyEvidence,
          myAnswer: m.myAnswer,
          confidence: m.confidence,
          reason: m.reason,
          verdict: m.verdict,
          evidence: m.evidence,
          note: m.note,
          notBlind: m.notBlind,
          notBlindReason: m.notBlindReason,
          topics: questionTopics(m.qid),
        }
      : base;
  });
}

export function results(e: ExamRow) {
  const ans = answersOf(e.id);
  const rows = itemsOf(e).map(({ q }, n) => {
    const m = mcqByQid.get(q)!,
      a = ans.get(q),
      p = poolByQid.get(q)!;
    const scored = !!m.key && !isContested(m.verdict); // a disputed key is shown, not scored
    const correct = a?.choice && scored ? (a.choice === m.key ? 1 : 0) : null;
    return {
      n: n + 1,
      m,
      system: p.system,
      choice: a?.choice ?? null,
      correct,
      flagged: !!a?.flagged,
      ms: a?.ms ?? 0,
      keyed: scored,
      disputed: isContested(m.verdict),
      topics: questionTopics(q),
    };
  });
  const answered = rows.filter((r) => r.choice).length;
  const totalMs = rows.reduce((s, r) => s + r.ms, 0);
  const group = (key: (r: (typeof rows)[number]) => string) => {
    const g = new Map<string, { n: number; keyed: number; right: number }>();
    for (const r of rows) {
      const x = g.get(key(r)) ?? { n: 0, keyed: 0, right: 0 };
      x.n++;
      if (r.keyed) x.keyed++;
      if (r.correct === 1) x.right++;
      g.set(key(r), x);
    }
    return [...g].map(([k, v]) => ({ key: k, ...v })).sort((a, b) => b.n - a.n);
  };
  return {
    rows,
    answered,
    right: rows.filter((r) => r.correct === 1).length,
    wrong: rows.filter((r) => r.correct === 0).length,
    unanswered: rows.length - answered,
    unscored: rows.filter((r) => !r.keyed).length,
    flagged: rows.filter((r) => r.flagged).length,
    disputed: rows.filter((r) => r.disputed).length,
    keyed: rows.filter((r) => r.keyed).length,
    timeUsed: (e.finished_at ?? now()) - e.started_at,
    avgMs: answered ? totalMs / answered : 0,
    byPaper: group((r) => r.m.paper),
    bySystem: group((r) => r.system),
  };
}

export function toacsStations(e: ExamRow) {
  const byFile = new Map(images.map((i) => [i.file, i]));
  return itemsOf(e).map(({ q }) => {
    const im = byFile.get(q)!;
    const fs = facts
      .filter((f) => f.file === im.sourceFile && f.unit === im.page)
      .sort((a, b) => Number(a.status !== 'verified') - Number(b.status !== 'verified'))
      .map((f) => ({ id: f.id, fact: f.fact, label: f.label }));
    return {
      file: im.file,
      caption: im.caption,
      sourceFile: im.sourceFile,
      page: im.page,
      group: toacsGroup(im.sourceFile),
      facts: fs,
    };
  });
}

export function recent(userId: number, limit = 5, offset = 0) {
  return (
    db
      .prepare(
        `SELECT e.id, e.mode, e.title, e.started_at, e.finished_at, e.score, e.total, e.time_limit, json_array_length(e.items) n,
                        (SELECT COUNT(*) FROM exam_answers a WHERE a.exam_id = e.id AND a.choice IS NOT NULL) answered
                      FROM exams e WHERE e.user_id = ? ORDER BY e.started_at DESC, e.id DESC LIMIT ? OFFSET ?`,
      )
      .all(userId, limit, offset) as (Pick<
      ExamRow,
      'id' | 'mode' | 'title' | 'started_at' | 'finished_at' | 'score' | 'total' | 'time_limit'
    > & { n: number; answered: number })[]
  ).map((r) => ({
    ...r,
    expired: !r.finished_at && !!r.time_limit && now() > r.started_at + r.time_limit * 1000 + GRACE,
  }));
}

export const examHref = (r: { id: number; mode: Mode }) =>
  r.mode === 'toacs' ? `/practice/toacs/${r.id}` : `/practice/exam/${r.id}`;

// ---- weekly class challenge ----------------------------------------------
// The same timed set for everyone, Monday to Sunday (Pakistan time). Keyed, undisputed questions only, spread
// across systems and kept clear of the last four weeks. One attempt each; the first finished attempt is the score.
export const CHALLENGE = { count: 15, perQuestion: 60 } as const;
export const weekKey = (t = now()) => dayKey(weekStart(t));
export const weekEnds = (week: string) => fromDayKey(week) + 7 * DAY;

/** Deterministic pick for a week: a seeded shuffle, round-robin over systems. */
export function pickChallenge(week: string, avoid: Set<string>, count: number = CHALLENGE.count) {
  let seed = [...week].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261) >>> 0;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const ok = pool.filter((p) => p.keyed && !p.disputed);
  const fresh = ok.filter((p) => !avoid.has(p.qid));
  const src = fresh.length >= count ? fresh : ok;
  const bySys = new Map<string, PoolItem[]>();
  for (const p of [...src].sort((a, b) => a.qid.localeCompare(b.qid)))
    (bySys.get(p.system) ?? bySys.set(p.system, []).get(p.system)!).push(p);
  const lists = [...bySys.values()].map((l) => {
    for (let i = l.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [l[i], l[j]] = [l[j], l[i]];
    }
    return l;
  });
  for (let i = lists.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [lists[i], lists[j]] = [lists[j], lists[i]];
  }
  const out: string[] = [];
  for (let r = 0; out.length < count && lists.some((l) => l.length > r); r++)
    for (const l of lists) if (l[r] && out.length < count) out.push(l[r].qid);
  return out;
}

export function challengeItems(week = weekKey()): string[] {
  const row = db.prepare('SELECT items FROM challenges WHERE week = ?').get(week) as { items: string } | undefined;
  if (row) return (JSON.parse(row.items) as string[]).filter((q) => mcqByQid.has(q));
  const avoid = new Set(
    (
      db.prepare('SELECT items FROM challenges WHERE week < ? ORDER BY week DESC LIMIT 4').all(week) as {
        items: string;
      }[]
    ).flatMap((r) => JSON.parse(r.items) as string[]),
  );
  const items = pickChallenge(week, avoid);
  db.prepare('INSERT OR IGNORE INTO challenges (week, items, created_at) VALUES (?, ?, ?)').run(
    week,
    JSON.stringify(items),
    now(),
  );
  return (
    JSON.parse(
      (db.prepare('SELECT items FROM challenges WHERE week = ?').get(week) as { items: string }).items,
    ) as string[]
  ).filter((q) => mcqByQid.has(q));
}

const myChallenge = (userId: number, week: string) =>
  db.prepare('SELECT * FROM exams WHERE user_id = ? AND challenge = ? ORDER BY id LIMIT 1').get(userId, week) as
    ExamRow | undefined;

/** Starts (or resumes) this week's challenge; returns the exam id. */
export function startChallenge(userId: number): number | string {
  const week = weekKey(),
    had = myChallenge(userId, week);
  if (had) return had.id;
  const qs = challengeItems(week);
  if (!qs.length) return 'No questions are available for a challenge yet.';
  return db.transaction(() => {
    const again = myChallenge(userId, week);
    if (again) return again.id;
    const id = insert(
      userId,
      'exam',
      `Weekly challenge · week of ${week}`,
      { challenge: week, shuffle: false, shuffleOptions: false, perQuestion: CHALLENGE.perQuestion },
      qs.map((q) => ({ q })),
      qs.length * CHALLENGE.perQuestion,
    );
    db.prepare('UPDATE exams SET challenge = ? WHERE id = ?').run(week, id);
    return id;
  })();
}

export interface ChallengeEntry {
  rank: number;
  userId: number;
  name: string;
  score: number;
  total: number;
  ms: number;
}
/** Finished attempts for a week, best score then fastest. Settles attempts whose time ran out. */
export function challengeBoard(week = weekKey()): ChallengeEntry[] {
  for (const e of db
    .prepare(
      'SELECT * FROM exams WHERE challenge = ? AND finished_at IS NULL AND time_limit IS NOT NULL AND started_at + time_limit * 1000 + ? < ?',
    )
    .all(week, GRACE, now()) as ExamRow[])
    finishRow(e);
  const rows = db
    .prepare(
      `SELECT e.user_id userId, u.display_name name, e.score, e.total, e.finished_at - e.started_at ms FROM exams e JOIN users u ON u.id = e.user_id
    WHERE e.challenge = ? AND e.finished_at IS NOT NULL AND u.disabled = 0 AND e.id = (SELECT MIN(id) FROM exams x WHERE x.user_id = e.user_id AND x.challenge = e.challenge)
    ORDER BY e.score DESC, ms ASC, u.display_name`,
    )
    .all(week) as Omit<ChallengeEntry, 'rank'>[];
  const ranked = rows.map((r) => ({ ...r, rank: 0 }));
  ranked.forEach(
    (r, i) => (r.rank = i && ranked[i - 1].score === r.score && ranked[i - 1].ms === r.ms ? ranked[i - 1].rank : i + 1),
  );
  return ranked;
}

export function challengeStatus(userId: number) {
  const week = weekKey(),
    board = challengeBoard(week),
    e = myChallenge(userId, week);
  const n = challengeItems(week).length;
  const mine = e
    ? {
        id: e.id,
        href: examHref(e),
        finished: !!e.finished_at,
        score: e.score,
        total: e.total,
        rank: board.find((b) => b.userId === userId)?.rank ?? null,
      }
    : null;
  const done = board.filter((b) => b.total > 0);
  const avg = done.length ? Math.round((done.reduce((s, b) => s + b.score / b.total, 0) / done.length) * 100) : null;
  return {
    week,
    n,
    minutes: Math.round((n * CHALLENGE.perQuestion) / 60),
    endsAt: weekEnds(week),
    mine,
    players: board.length,
    avg,
    top: board.slice(0, 5),
  };
}
