// Study time without the timer: cards, answers, TOACS stations, reading and focus sessions each cover a stretch of
// time; the stretches are merged, so a minute studied two ways (a card during a focus session) counts once.
import { db, now } from './db';
import { DAY } from '../lib/time';

export const ACTIVE_KINDS = ['read'] as const;
const MAX_STRETCH = 10 * 60_000; // one card or answer counts for at most 10 minutes, so a walk-away does not

/** Records time spent reading (a page reports it while it is on screen). False for impossible input. */
export function recordActive(uid: number, kind: unknown, startedAt: unknown, seconds: unknown, clientId: unknown) {
  if (!ACTIVE_KINDS.includes(kind as (typeof ACTIVE_KINDS)[number])) return false;
  if (!Number.isInteger(seconds) || (seconds as number) < 1 || (seconds as number) > 4 * 3600) return false;
  if (!Number.isInteger(startedAt) || (startedAt as number) < now() - 7 * DAY || (startedAt as number) > now() + 60_000)
    return false;
  if (typeof clientId !== 'string' || !/^[\w-]{3,64}$/.test(clientId)) return false;
  db.prepare(
    'INSERT INTO active_time (user_id, kind, started_at, seconds, client_id) VALUES (?, ?, ?, ?, ?) ON CONFLICT (client_id) DO NOTHING',
  ).run(uid, kind, startedAt, seconds, clientId);
  return true;
}

/** Whole minutes studied between `from` and `to`, every source merged. */
export function studyMinutes(uid: number, from: number, to = from + DAY) {
  const spans = db
    .prepare(
      `SELECT reviewed_at - MIN(COALESCE(ms, 0), ${MAX_STRETCH}) a, reviewed_at b FROM srs_log WHERE user_id = @uid AND reviewed_at >= @from AND reviewed_at < @to
       UNION ALL SELECT created_at - MIN(COALESCE(ms, 0), ${MAX_STRETCH}), created_at FROM mcq_attempts
         WHERE user_id = @uid AND source IN ('bank', 'recall', 'ai') AND created_at >= @from AND created_at < @to
       UNION ALL SELECT a.answered_at - MIN(COALESCE(a.ms, 0), ${MAX_STRETCH}), a.answered_at FROM exam_answers a JOIN exams e ON e.id = a.exam_id
         WHERE e.user_id = @uid AND a.answered_at >= @from AND a.answered_at < @to
       UNION ALL SELECT started_at, started_at + seconds * 1000 FROM active_time WHERE user_id = @uid AND started_at >= @from AND started_at < @to
       UNION ALL SELECT started_at, started_at + seconds * 1000 FROM study_sessions
         WHERE user_id = @uid AND kind = 'focus' AND started_at >= @from AND started_at < @to
       ORDER BY a`,
    )
    .all({ uid, from, to }) as { a: number; b: number }[];
  let total = 0,
    end = -Infinity;
  for (const { a, b } of spans) {
    if (b <= end) continue;
    total += b - Math.max(a, end);
    end = b;
  }
  return Math.round(total / 60_000);
}
