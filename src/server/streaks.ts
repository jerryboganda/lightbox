import { db, now } from './db';
import { freezeState, walkStreak, type FreezeState, type StreakResult } from '../lib/streak';
import { DAY, dayKey, TZ_OFFSET_MS } from '../lib/time';

// Streak freezes live in profiles.prefs. Raw SQL here (not profile.ts) because profile.ts imports analytics,
// and analytics reads frozen days from this module.

const prefsOf = (uid: number) => {
  const raw = (db.prepare('SELECT prefs FROM profiles WHERE user_id = ?').get(uid) as { prefs: string } | undefined)
    ?.prefs;
  try {
    const v = JSON.parse(raw ?? '{}');
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** Days already bridged by a freeze (read-only; for analytics and the leaderboard). */
export const frozenDays = (uid: number) => new Set(freezeState(prefsOf(uid) as any).used);

export const freezeOf = (uid: number) => freezeState(prefsOf(uid) as any);

/** All members' freezes at once, for the leaderboard. Members without a profile have the starting freeze. */
export function freezeStates() {
  const out = new Map<number, FreezeState>();
  for (const r of db.prepare('SELECT user_id id, prefs FROM profiles').all() as { id: number; prefs: string }[]) {
    try {
      out.set(r.id, freezeState(JSON.parse(r.prefs)));
    } catch {
      /* bad prefs: the starting state */
    }
  }
  return out;
}

/** How far back streaks look. */
export const STUDY_WINDOW = 400 * DAY;

/**
 * Every study day per member: card reviews, answers (bank, quizzes, exams and TOACS) and focus sessions of at least a
 * minute (rounded). Home, Analytics and the leaderboard all count streaks from this.
 */
export function activeDays(since: number, uid?: number) {
  const mine = uid === undefined ? '' : 'AND user_id = @uid';
  const rows = db
    .prepare(
      `SELECT user_id id, t FROM (
        SELECT user_id, reviewed_at t FROM srs_log WHERE reviewed_at >= @since ${mine}
        UNION ALL SELECT user_id, created_at FROM mcq_attempts WHERE source IN ('bank', 'recall', 'ai') AND created_at >= @since ${mine}
        UNION ALL SELECT user_id, a.answered_at FROM exam_answers a JOIN exams e ON e.id = a.exam_id
          WHERE a.answered_at >= @since ${mine}
        UNION ALL SELECT user_id, started_at FROM study_sessions
          WHERE kind = 'focus' AND seconds >= 30 AND started_at >= @since ${mine}
      ) GROUP BY user_id, (t + ${TZ_OFFSET_MS}) / ${DAY}`,
    )
    .all(uid === undefined ? { since } : { since, uid }) as { id: number; t: number }[];
  const out = new Map<number, Set<string>>();
  for (const r of rows) (out.get(r.id) ?? out.set(r.id, new Set()).get(r.id)!).add(dayKey(r.t));
  return out;
}

/** The streak Home would show, without saving a freeze it would spend (Analytics and the leaderboard). */
export const peekStreak = (active: Set<string>, st: FreezeState, t = now()) =>
  walkStreak((k) => active.has(k), dayKey, t, st);

/** The streak for a set of active day keys; spends a freeze on a single missed day and saves the result. */
export function liveStreak(uid: number, active: Set<string>, t = now()): StreakResult {
  const p = prefsOf(uid),
    st = freezeState(p as any);
  const r = walkStreak((k) => active.has(k), dayKey, t, st);
  if (r.freezes !== st.freezes || r.earned !== st.earned || r.spent.length || r.used.length !== st.used.length) {
    const prefs = JSON.stringify({ ...p, freezes: r.freezes, freezeUsed: r.used, freezeEarned: r.earned });
    db.prepare(
      `INSERT INTO profiles (user_id, prefs, updated_at) VALUES (?, ?, ?)
                ON CONFLICT (user_id) DO UPDATE SET prefs = excluded.prefs, updated_at = excluded.updated_at`,
    ).run(uid, prefs, t);
  }
  return r;
}
