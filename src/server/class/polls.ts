import { db, now } from '../db';
import { DAY } from '../../lib/time';
import { mcqById } from '../../lib/data';
import { isPlayable } from '../../lib/quiz';
import { fail, type Fail } from './base';

// ---- polls ----
type PollRow = {
  id: number;
  item_type: 'mcq' | 'custom';
  item_id: string | null;
  question: string;
  options: string;
  closes_at: number | null;
  closed: number;
  created_at: number;
};
export interface PollView {
  id: number;
  kind: 'mcq' | 'custom';
  itemId: string | null;
  question: string;
  context: string | null;
  href: string | null;
  options: { key: string; label: string; votes?: number }[];
  total: number;
  mine: string | null;
  open: boolean;
  closesAt: number | null;
}
const options = (json: string) => {
  try {
    return Object.entries(JSON.parse(json) as Record<string, unknown>).filter(
      (e): e is [string, string] => typeof e[1] === 'string',
    );
  } catch {
    return [];
  }
};
const isOpen = (p: PollRow) => !p.closed && (!p.closes_at || p.closes_at > now());
export const pollEligible = (qid: string) => {
  const m = mcqById.get(qid);
  return !!m && isPlayable(m) && (m.verdict === 'DISPUTED' || !m.key);
};

/** The class poll for a disputed or unkeyed MCQ, created on first request. */
export function mcqPoll(qid: string) {
  if (!pollEligible(qid)) return null;
  db.prepare(
    "INSERT OR IGNORE INTO polls (item_type, item_id, question, options, created_at) VALUES ('mcq', ?, 'Which answer would you choose?', ?, ?)",
  ).run(qid, JSON.stringify(mcqById.get(qid)!.options), now());
  return db.prepare("SELECT * FROM polls WHERE item_type = 'mcq' AND item_id = ?").get(qid) as PollRow;
}
export const pollById = (id: number) => db.prepare('SELECT * FROM polls WHERE id = ?').get(id) as PollRow | undefined;

/** Counts stay hidden until you vote (or the poll closes), so early votes don't steer later ones. */
export function pollView(uid: number, p: PollRow): PollView {
  const counts = new Map(
    (
      db.prepare('SELECT choice, COUNT(*) n FROM poll_votes WHERE poll_id = ? GROUP BY choice').all(p.id) as {
        choice: string;
        n: number;
      }[]
    ).map((r) => [r.choice, r.n]),
  );
  const mine =
    (
      db.prepare('SELECT choice FROM poll_votes WHERE poll_id = ? AND user_id = ?').get(p.id, uid) as
        { choice: string } | undefined
    )?.choice ?? null;
  const open = isOpen(p),
    show = !!mine || !open,
    m = p.item_type === 'mcq' ? mcqById.get(p.item_id ?? '') : undefined;
  return {
    id: p.id,
    kind: p.item_type,
    itemId: p.item_id,
    question: p.question,
    context: m?.stem ?? null,
    href: m ? `/practice/mcq?q=${encodeURIComponent(m.qid)}` : null,
    options: options(p.options).map(([key, label]) =>
      show ? { key, label, votes: counts.get(key) ?? 0 } : { key, label },
    ),
    total: [...counts.values()].reduce((a, b) => a + b, 0),
    mine,
    open,
    closesAt: p.closes_at,
  };
}

export function votePoll(uid: number, id: number, choice: unknown): PollView | Fail {
  const p = pollById(id);
  if (!p) return fail('Poll not found.', 404);
  if (!isOpen(p)) return fail('This poll has closed.', 409);
  if (typeof choice !== 'string' || !options(p.options).some(([k]) => k === choice))
    return fail('Choose one of the options.');
  db.prepare(
    `INSERT INTO poll_votes (poll_id, user_id, choice, created_at) VALUES (?, ?, ?, ?)
              ON CONFLICT (poll_id, user_id) DO UPDATE SET choice = excluded.choice, created_at = excluded.created_at`,
  ).run(id, uid, choice, now());
  return pollView(uid, p);
}

// Custom polls from the admin, plus disputed-MCQ polls with a vote in the last two weeks.
export const OPEN_POLLS = `FROM polls p WHERE p.closed = 0 AND (p.closes_at IS NULL OR p.closes_at > ?)
  AND (p.item_type = 'custom' OR EXISTS (SELECT 1 FROM poll_votes v WHERE v.poll_id = p.id AND v.created_at > ?))`;
export const openPolls = (limit = 6) =>
  db
    .prepare(`SELECT p.* ${OPEN_POLLS} ORDER BY p.item_type = 'custom' DESC, p.created_at DESC LIMIT ?`)
    .all(now(), now() - 14 * DAY, limit) as PollRow[];
/** Every poll with a vote or a question of its own, newest first, marked open or closed (the polls page). */
export const allPolls = () =>
  (
    db
      .prepare(
        `SELECT p.* FROM polls p WHERE p.item_type = 'custom' OR EXISTS (SELECT 1 FROM poll_votes v WHERE v.poll_id = p.id)
         ORDER BY p.created_at DESC LIMIT 500`,
      )
      .all() as PollRow[]
  ).map((p) => ({ ...p, open: !p.closed && (p.closes_at === null || p.closes_at > now()) }));

/** Open polls this person has not voted in yet (Home nudge). */
export const unvotedPolls = (uid: number) =>
  (
    db
      .prepare(
        `SELECT COUNT(*) n ${OPEN_POLLS} AND NOT EXISTS (SELECT 1 FROM poll_votes m WHERE m.poll_id = p.id AND m.user_id = ?)`,
      )
      .get(now(), now() - 14 * DAY, uid) as { n: number }
  ).n;
