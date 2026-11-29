// Recall mode: past-paper questions printed without options. The student answers privately, reveals the paper's answer
// line with the facts it is about, and grades themself. Misses come back on the mistake schedule (1, 3, 7, 21 days).
import { db, now } from './db';
import { mcqs } from '../lib/data';
import { isPlayable } from '../lib/quiz';
import { questionFacts } from './qlinks';
import { questionTopics } from './analytics';
import { trackMistake } from './mistakes';

export type RecallGrade = 'got' | 'partial' | 'missed';
export const RECALL_GRADES: RecallGrade[] = ['got', 'partial', 'missed'];

export const recallPool = mcqs.filter((m) => m.keyEvidence && !isPlayable(m));
const inPool = new Set(recallPool.map((m) => m.qid));
export const isRecall = (qid: string) => inPool.has(qid);

/** Recall questions due again (misses on their schedule), oldest first. */
export const recallDue = (uid: number, t = now()) =>
  (
    db
      .prepare(
        'SELECT qid FROM mistakes WHERE user_id = ? AND cleared_at IS NULL AND due <= ? ORDER BY due, created_at',
      )
      .all(uid, t) as { qid: string }[]
  )
    .map((r) => r.qid)
    .filter(isRecall);

export function recallItems(uid: number) {
  const last = new Map(
    (
      db
        .prepare(
          `SELECT qid, choice FROM mcq_attempts a WHERE user_id = ? AND source = 'recall'
           AND id = (SELECT MAX(id) FROM mcq_attempts b WHERE b.user_id = a.user_id AND b.qid = a.qid)`,
        )
        .all(uid) as { qid: string; choice: RecallGrade }[]
    ).map((r) => [r.qid, r.choice]),
  );
  const due = new Set(recallDue(uid));
  return recallPool.map((m) => ({
    qid: m.qid,
    paper: m.paper,
    stem: m.stem,
    answer: m.keyEvidence,
    facts: questionFacts(m.qid).map((f) => ({ id: f.id, fact: f.fact, label: f.label })),
    topics: questionTopics(m.qid),
    last: last.get(m.qid) ?? null,
    due: due.has(m.qid),
  }));
}
export type RecallItem = ReturnType<typeof recallItems>[number];

/** Records a self-grade. Returns an error message, or null. Partly and Missed both bring the question back. */
export function gradeRecall(uid: number, qid: string, grade: unknown, ms: unknown): string | null {
  if (!isRecall(qid)) return 'That is not a recall question.';
  if (!RECALL_GRADES.includes(grade as RecallGrade)) return 'Grade with got, partial or missed.';
  const g = grade as RecallGrade,
    t = typeof ms === 'number' && Number.isFinite(ms) ? Math.max(0, Math.min(3_600_000, Math.round(ms))) : null;
  db.prepare(
    "INSERT INTO mcq_attempts (user_id, qid, choice, correct, created_at, ms, source) VALUES (?, ?, ?, ?, ?, ?, 'recall')",
  ).run(uid, qid, g, g === 'got' ? 1 : 0, now(), t);
  trackMistake(uid, qid, g, g === 'got' ? 1 : 0);
  return null;
}
