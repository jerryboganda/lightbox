import { db } from '../db';
import { DAY, dayKey, dayStart } from '../../lib/time';
import { type Row } from './base';

// ---- AI usage ----
export function aiUsage() {
  const from = dayStart() - 13 * DAY,
    keys = Array.from({ length: 14 }, (_, i) => dayKey(from + i * DAY));
  const at = new Map(keys.map((k, i) => [k, i]));
  const rows = db
    .prepare(
      'SELECT a.user_id id, a.day, a.n, a.tokens, u.username, u.display_name name FROM ai_usage a JOIN users u ON u.id = a.user_id WHERE a.day >= ?',
    )
    .all(keys[0]) as Row[];
  const users = new Map<
    number,
    { id: number; username: string; name: string; n: number[]; tokens: number[]; total: number; totalTokens: number }
  >();
  const days = keys.map((day) => ({ day, n: 0, tokens: 0 }));
  for (const r of rows) {
    const i = at.get(r.day);
    if (i === undefined) continue;
    let u = users.get(r.id);
    if (!u)
      users.set(
        r.id,
        (u = {
          id: r.id,
          username: r.username,
          name: r.name,
          n: Array(14).fill(0),
          tokens: Array(14).fill(0),
          total: 0,
          totalTokens: 0,
        }),
      );
    u.n[i] += r.n;
    u.tokens[i] += r.tokens;
    u.total += r.n;
    u.totalTokens += r.tokens;
    days[i].n += r.n;
    days[i].tokens += r.tokens;
  }
  const all = db.prepare('SELECT COALESCE(SUM(n), 0) n, COALESCE(SUM(tokens), 0) tokens FROM ai_usage').get() as {
    n: number;
    tokens: number;
  };
  const cache = db.prepare('SELECT COUNT(*) entries, COALESCE(SUM(hits), 0) hits FROM ai_cache').get() as {
    entries: number;
    hits: number;
  };
  return {
    days,
    users: [...users.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name)),
    total: days.reduce((s, d) => s + d.n, 0),
    tokens: days.reduce((s, d) => s + d.tokens, 0),
    allTime: all,
    cache,
  };
}
