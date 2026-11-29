// Answers to admin-approved AI questions: kept like past-paper answers (source 'ai'), with misses on the mistake
// schedule, but never mixed into past-paper accuracy. Their mistakes are listed here, not in the MCQ bank.
import { db, now } from './db';
import { trackMistake } from './mistakes';

export const aiQid = (id: number) => `AI-${id}`;
const idOf = (qid: string) => (qid.startsWith('AI-') ? Number(qid.slice(3)) : NaN);

/** Scores an answer to an approved AI question. Null when the question or option does not exist. */
export function recordAiAttempt(uid: number, id: number, choice: unknown): { correct: 0 | 1 } | null {
  const row = db.prepare("SELECT options, key FROM ai_mcqs WHERE id = ? AND status = 'approved'").get(id) as
    { options: string; key: string } | undefined;
  if (!row || typeof choice !== 'string') return null;
  let options: Record<string, string>;
  try {
    options = JSON.parse(row.options);
  } catch {
    return null;
  }
  if (!Object.hasOwn(options, choice)) return null;
  const correct = choice === row.key ? 1 : 0;
  db.prepare(
    "INSERT INTO mcq_attempts (user_id, qid, choice, correct, created_at, source) VALUES (?, ?, ?, ?, ?, 'ai')",
  ).run(uid, aiQid(id), choice, correct, now());
  trackMistake(uid, aiQid(id), choice, correct);
  return { correct };
}

/** The latest answer to each AI question. */
export const aiHistory = (uid: number) =>
  new Map(
    (
      db
        .prepare(
          `SELECT qid, choice, correct, created_at at FROM mcq_attempts a WHERE user_id = ? AND source = 'ai'
           AND id = (SELECT MAX(id) FROM mcq_attempts b WHERE b.user_id = a.user_id AND b.qid = a.qid)`,
        )
        .all(uid) as { qid: string; choice: string; correct: number; at: number }[]
    ).map((r) => [idOf(r.qid), r]),
  );

/** AI questions missed before and due again. */
export const aiDue = (uid: number, t = now()) =>
  (
    db
      .prepare(
        "SELECT qid FROM mistakes WHERE user_id = ? AND cleared_at IS NULL AND due <= ? AND qid LIKE 'AI-%' ORDER BY due",
      )
      .all(uid, t) as { qid: string }[]
  ).map((r) => idOf(r.qid));
