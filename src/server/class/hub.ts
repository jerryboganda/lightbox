import { db, now } from '../db';
import { DAY, dayStart } from '../../lib/time';
import { clip } from '../../lib/text';
import { mcqById } from '../../lib/data';
import { isContested, isPlayable } from '../../lib/quiz';
import { OPEN_POLLS } from './polls';
import { itemLink } from './base';
import { INSIGHT_MIN } from './insights';

// ---- class hub ----
export function classStats() {
  const n = (sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as { n: number }).n;
  return {
    members: n('SELECT COUNT(*) n FROM users WHERE disabled = 0'),
    activeToday: n('SELECT COUNT(*) n FROM users WHERE disabled = 0 AND last_seen_at >= ?', dayStart()),
    discussions: n(
      'SELECT COUNT(*) n FROM comments WHERE deleted = 0 AND hidden = 0 AND created_at > ?',
      now() - 7 * DAY,
    ),
    openPolls: n(`SELECT COUNT(*) n ${OPEN_POLLS}`, now(), now() - 14 * DAY),
  };
}

export interface FeedItem {
  id: number;
  author: string;
  body: string;
  createdAt: number;
  reply: boolean;
  type: string;
  title: string;
  href: string;
}
export function feed(limit = 10): FeedItem[] {
  const rows = db
    .prepare(
      `SELECT c.id, u.display_name author, c.body, c.created_at createdAt, c.parent_id parentId, c.item_type type, c.item_id itemId
    FROM comments c JOIN users u ON u.id = c.user_id WHERE c.deleted = 0 AND c.hidden = 0 AND u.disabled = 0 ORDER BY c.created_at DESC, c.id DESC LIMIT ?`,
    )
    .all(Math.min(50, limit)) as {
    id: number;
    author: string;
    body: string;
    createdAt: number;
    parentId: number | null;
    type: string;
    itemId: string;
  }[];
  return rows.flatMap((r) => {
    const l = itemLink(r.type, r.itemId);
    return l
      ? [
          {
            id: r.id,
            author: r.author,
            body: clip(r.body, 280),
            createdAt: r.createdAt,
            reply: r.parentId !== null,
            type: r.type,
            title: clip(l.title, 120),
            href: l.href,
          },
        ]
      : [];
  });
}

// ---- class traps ----
/**
 * Questions the class misses most (last 30 days, at least INSIGHT_MIN people), keyed and undisputed, that this
 * student has not answered or last got wrong. For a plan step.
 */
export function classTraps(uid: number, limit = 5) {
  const since = now() - 30 * DAY;
  const last = new Map(
    (
      db
        .prepare(
          'SELECT qid, correct FROM mcq_attempts WHERE user_id = ? AND correct IS NOT NULL ORDER BY created_at, id',
        )
        .all(uid) as { qid: string; correct: number }[]
    ).map((r) => [r.qid, r.correct]),
  );
  return (
    db
      .prepare(
        `SELECT qid, COUNT(DISTINCT user_id) people, COUNT(*) n, SUM(correct = 0) wrong FROM mcq_attempts
         WHERE correct IS NOT NULL AND created_at >= ? AND user_id != ? GROUP BY qid HAVING people >= ? AND wrong > 0`,
      )
      .all(since, uid, INSIGHT_MIN) as { qid: string; people: number; n: number; wrong: number }[]
  )
    .filter((r) => {
      const m = mcqById.get(r.qid);
      return m && m.key && !isContested(m.verdict) && isPlayable(m) && last.get(r.qid) !== 1;
    })
    .map((r) => ({ qid: r.qid, pct: Math.round((r.wrong / r.n) * 100), people: r.people }))
    .sort((a, b) => b.pct - a.pct || b.people - a.people)
    .slice(0, limit);
}
