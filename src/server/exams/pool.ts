import { db } from '../db';
import { mcqTopics } from '../analytics';
import { facts, mcqs, type Fact, type Mcq } from '../../lib/data';
import { isContested, isPlayable, type Mine, type PoolItem } from '../../lib/quiz';
import { pageKey } from '../../lib/page-key';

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

export const GRACE = 5000; // network slack after the deadline
export const GRADES: Grade[] = ['got', 'partial', 'missed'];
export const TOACS_SECONDS = [30, 60, 90, 120];
export const MAX_ITEM_MS = 600_000;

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
export const poolByQid = new Map(pool.map((p) => [p.qid, p]));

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
