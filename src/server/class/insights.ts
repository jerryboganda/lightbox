import { db, now } from '../db';
import { DAY } from '../../lib/time';
import { factTopics, mcqTopics } from '../analytics';
import { clip } from '../../lib/text';
import { mcqById, topicBySlug } from '../../lib/data';

// ---- class insights ----
// Aggregate and anonymous: no names, and nothing is shown unless at least INSIGHT_MIN different people contributed.
export const INSIGHT_MIN = 3;
export interface Insights {
  missed: {
    qid: string;
    stem: string;
    href: string;
    pct: number;
    people: number;
    trap: { key: string; label: string; pct: number } | null;
  }[];
  topics: { slug: string; title: string; href: string; people: number; again: number; wrong: number }[];
  people: number;
  answers: number;
  since: number;
}
let insightMemo: { at: number; v: Insights } | null = null;
export function classInsights(): Insights {
  if (insightMemo && insightMemo.at > now() - 5 * 60_000) return insightMemo.v;
  const since = now() - 30 * DAY;
  const rows = db
    .prepare(
      `SELECT qid, COUNT(DISTINCT user_id) people, COUNT(*) n, SUM(correct = 0) wrong FROM mcq_attempts
    WHERE correct IS NOT NULL AND created_at >= ? GROUP BY qid HAVING people >= ? AND wrong > 0`,
    )
    .all(since, INSIGHT_MIN) as { qid: string; people: number; n: number; wrong: number }[];
  const trapQ = db.prepare(
    `SELECT choice, COUNT(*) n FROM mcq_attempts WHERE qid = ? AND correct = 0 AND created_at >= ? GROUP BY choice ORDER BY n DESC LIMIT 1`,
  );
  const missed = rows
    .filter((r) => mcqById.has(r.qid))
    .map((r) => ({ ...r, rate: r.wrong / r.n }))
    .sort((a, b) => b.rate - a.rate || b.people - a.people)
    .slice(0, 6)
    .map((r) => {
      const m = mcqById.get(r.qid)!,
        t = trapQ.get(r.qid, since) as { choice: string; n: number } | undefined;
      return {
        qid: r.qid,
        stem: clip(m.stem, 160),
        href: `/practice/mcq?q=${encodeURIComponent(r.qid)}`,
        pct: Math.round(r.rate * 100),
        people: r.people,
        trap:
          t && m.options[t.choice]
            ? { key: t.choice, label: clip(m.options[t.choice], 80), pct: Math.round((t.n / r.wrong) * 100) }
            : null,
      };
    });
  // Topics where several people pressed Again or got an MCQ wrong in the last 30 days.
  const ev = new Map<string, { users: Set<number>; again: number; wrong: number }>();
  const add = (slugs: readonly string[] | Iterable<string> | undefined, uid: number, k: 'again' | 'wrong') => {
    for (const s of slugs ?? []) {
      let e = ev.get(s);
      if (!e) ev.set(s, (e = { users: new Set(), again: 0, wrong: 0 }));
      e.users.add(uid);
      e[k]++;
    }
  };
  for (const r of db
    .prepare('SELECT user_id u, fact_id f FROM srs_log WHERE rating = 1 AND reviewed_at >= ?')
    .all(since) as { u: number; f: string }[])
    add(factTopics.get(r.f), r.u, 'again');
  for (const r of db
    .prepare('SELECT user_id u, qid FROM mcq_attempts WHERE correct = 0 AND created_at >= ?')
    .all(since) as { u: number; qid: string }[])
    add(mcqTopics.get(r.qid), r.u, 'wrong');
  const topics = [...ev]
    .filter(([s, e]) => e.users.size >= INSIGHT_MIN && topicBySlug.has(s))
    .map(([slug, e]) => {
      const t = topicBySlug.get(slug)!;
      return {
        slug,
        title: t.title,
        href: `/study/${t.system}/${slug}`,
        people: e.users.size,
        again: e.again,
        wrong: e.wrong,
      };
    })
    .sort((a, b) => b.people - a.people || b.again + 2 * b.wrong - (a.again + 2 * a.wrong))
    .slice(0, 6);
  const tot = db
    .prepare('SELECT COUNT(DISTINCT user_id) people, COUNT(*) n FROM mcq_attempts WHERE created_at >= ?')
    .get(since) as { people: number; n: number };
  insightMemo = { at: now(), v: { missed, topics, people: tot.people, answers: tot.n, since } };
  return insightMemo.v;
}
