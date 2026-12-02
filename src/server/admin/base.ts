import { db, now } from '../db';
import { type SessionUser } from '../auth';
import { DAY, dayKey, dayStart, sqlDayKey } from '../../lib/time';
import { images } from '../../lib/data';

export type Row = Record<string, any>;
export type Result<T> = T | { error: string; status?: number; [k: string]: unknown };

export const one = (sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as { n: number }).n;
export const pick = <T extends readonly string[]>(list: T, v: unknown) =>
  list.includes(v as string) ? (v as T[number]) : null;
export const iso = (t: number | null | undefined) => (t ? new Date(t).toISOString() : null);
export const parse = <T>(s: unknown, fallback: T): T => {
  try {
    return JSON.parse(String(s)) ?? fallback;
  } catch {
    return fallback;
  }
};
export const imageByFile = new Map(images.map((i) => [i.file, i]));

export const isAdmin = (u: SessionUser | null | undefined): u is SessionUser => u?.role === 'admin';
export const denied = () => Response.json({ error: 'Admins only.' }, { status: 403 });

// ---- overview ----
export function overview() {
  const t = now(),
    t0 = dayStart(t),
    from = t0 - 13 * DAY;
  const kpi = {
    members: one('SELECT COUNT(*) n FROM users WHERE disabled = 0'),
    awaiting: one('SELECT COUNT(*) n FROM users WHERE disabled = 0 AND must_change = 1'),
    activeToday: one('SELECT COUNT(*) n FROM users WHERE disabled = 0 AND last_seen_at >= ?', t0),
    active7: one('SELECT COUNT(*) n FROM users WHERE disabled = 0 AND last_seen_at >= ?', t0 - 6 * DAY),
    openReports: one("SELECT COUNT(*) n FROM reports WHERE status = 'open'"),
    hiddenComments: one('SELECT COUNT(*) n FROM comments WHERE hidden = 1 AND deleted = 0'),
    comments7: one('SELECT COUNT(*) n FROM comments WHERE created_at >= ?', t0 - 6 * DAY),
    pendingAi: one("SELECT COUNT(*) n FROM ai_mcqs WHERE status = 'pending'"),
    aiToday: one('SELECT COALESCE(SUM(n), 0) n FROM ai_usage WHERE day = ?', dayKey(t)),
    openPolls: one('SELECT COUNT(*) n FROM polls WHERE closed = 0 AND (closes_at IS NULL OR closes_at > ?)', t),
  };
  // ponytail: day counts scan srs_log / mcq_attempts / comments by time; add created-at indexes if a class ever outgrows this.
  const per = (table: string, col: string) =>
    new Map(
      (
        db.prepare(`SELECT ${sqlDayKey(col)} d, COUNT(*) n FROM ${table} WHERE ${col} >= ? GROUP BY d`).all(from) as {
          d: string;
          n: number;
        }[]
      ).map((r) => [r.d, r.n]),
    );
  const rv = per('srs_log', 'reviewed_at'),
    an = per('mcq_attempts', 'created_at'),
    cm = per('comments', 'created_at');
  const days = Array.from({ length: 14 }, (_, i) => {
    const day = dayKey(from + i * DAY);
    return { day, reviews: rv.get(day) ?? 0, answers: an.get(day) ?? 0, comments: cm.get(day) ?? 0 };
  });
  return { kpi, days };
}

/** Badges on the console tabs: what is waiting in each. */
export const navCounts = () => ({
  users: one('SELECT COUNT(*) n FROM users WHERE disabled = 0'),
  moderation: one("SELECT COUNT(*) n FROM reports WHERE status = 'open'"),
  polls: one('SELECT COUNT(*) n FROM polls WHERE closed = 0 AND (closes_at IS NULL OR closes_at > ?)', now()),
  ai: one("SELECT COUNT(*) n FROM ai_mcqs WHERE status = 'pending'"),
  announcements: one(
    'SELECT COUNT(*) n FROM announcements WHERE active = 1 AND (expires_at IS NULL OR expires_at > ?)',
    now(),
  ),
});
