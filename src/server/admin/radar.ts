import { audit, db, now } from '../db';
import { notify } from '../notify';
import { DAY, daysUntil } from '../../lib/time';
import { analytics, getGoals } from '../analytics';
import { activeDays, freezeStates, peekStreak, STUDY_WINDOW } from '../streaks';
import { freezeState } from '../../lib/streak';
import { pacing } from '../pacing';
import { one, type Result } from './base';

// ---- class radar: who needs a hand ----
export type RadarFlag = 'never' | 'silent' | 'behind';
/**
 * Every student (not admins): readiness, days to the exam, due backlog, last study day, streak and pace, with flags
 * for never signed in, silent for 3 days or more, and behind pace. The student guide says admins can see this.
 */
export function classRadar() {
  const t = now();
  const last = new Map(
    (
      db
        .prepare(
          `SELECT user_id id, MAX(t) t FROM (
             SELECT user_id, MAX(reviewed_at) t FROM srs_log GROUP BY user_id
             UNION ALL SELECT user_id, MAX(created_at) FROM mcq_attempts GROUP BY user_id
             UNION ALL SELECT e.user_id, MAX(a.answered_at) FROM exam_answers a JOIN exams e ON e.id = a.exam_id GROUP BY e.user_id
             UNION ALL SELECT user_id, MAX(started_at) FROM active_time GROUP BY user_id
           ) GROUP BY user_id`,
        )
        .all() as { id: number; t: number | null }[]
    ).map((r) => [r.id, r.t ?? 0]),
  );
  const days = activeDays(t - STUDY_WINDOW),
    freezes = freezeStates();
  const users = db
    .prepare(
      "SELECT id, username, display_name name, must_change, last_seen_at seen FROM users WHERE role = 'member' AND disabled = 0 ORDER BY display_name",
    )
    .all() as { id: number; username: string; name: string; must_change: number; seen: number | null }[];
  return users.map((u) => {
    const g = getGoals(u.id),
      examDays = daysUntil(g.examDate),
      pace = pacing(u.id, examDays);
    const lastStudy = last.get(u.id) ?? 0;
    const flags: RadarFlag[] = [];
    if (!u.seen && u.must_change) flags.push('never');
    else if (lastStudy < t - 3 * DAY) flags.push('silent');
    if (pace.status === 'behind') flags.push('behind');
    return {
      id: u.id,
      username: u.username,
      name: u.name,
      lastSeen: u.seen,
      lastStudy,
      streak: peekStreak(days.get(u.id) ?? new Set(), freezes.get(u.id) ?? freezeState(null), t).streak,
      readiness: analytics(u.id).readiness.score,
      examDays,
      backlog: one('SELECT COUNT(*) n FROM srs_cards WHERE user_id = ? AND due <= ?', u.id, t),
      pace: pace.status,
      flags,
    };
  });
}

/** One-tap nudge from the radar: an in-app notification saying what would help most. */
export function nudgeStudent(actorId: number, uid: number): Result<{ ok: true }> {
  const r = classRadar().find((x) => x.id === uid);
  if (!r) return { error: 'Student not found.', status: 404 };
  const body = r.flags.includes('never')
    ? 'Your Lightbox account is ready. Sign in and set your exam date to get a daily plan.'
    : r.backlog > 0
      ? `You have ${r.backlog} card${r.backlog === 1 ? '' : 's'} waiting. Ten minutes today keeps them from piling up.`
      : 'A short session today keeps your streak and your plan on track.';
  notify(uid, { kind: 'nudge', title: 'A nudge from your admin', body, href: '/' }, actorId);
  audit(actorId, 'radar.nudge', r.username);
  return { ok: true };
}
