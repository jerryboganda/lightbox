import { db, now } from '../db';
import { DAY, dayStart, sqlDayKey } from '../../lib/time';
import { activeDays, freezeStates, peekStreak, STUDY_WINDOW } from '../streaks';
import { freezeState } from '../../lib/streak';
import { getProfile, setPrefs } from '../profile';

// ---- leaderboard ----
// Points reward learning: cards remembered (not Again), questions solved, mistakes cleared, days a goal was met,
// the weekly challenge score, helpful explanations and a steady streak. Wrong answers and Again ratings earn nothing.
export const POINTS = { review: 1, mcq: 2, cleared: 3, goalDay: 5, challenge: 2, upvote: 3, streakDay: 5 } as const;
export const STREAK_CAP = { week: 7, all: 30 } as const;
export type Board = keyof typeof STREAK_CAP;
export interface Standing {
  rank: number;
  id: number;
  name: string;
  admin: boolean;
  points: number;
  streak: number;
  cards: number;
  solved: number;
  right: number;
  keyed: number;
  /** Weekly challenge score (right answers). */
  exam: number;
  cleared: number;
  goalDays: number;
  upvotes: number;
  /** The student chose to be left off the board for everyone else. */
  hidden: boolean;
}

function compute(board: Board): Standing[] {
  const t = now(),
    today = dayStart(t),
    since = board === 'week' ? today - 6 * DAY : 0;
  const by = <T extends { id: number }>(sql: string, ...a: unknown[]) =>
    new Map((db.prepare(sql).all(...a) as T[]).map((r) => [r.id, r]));
  const reviews = by<{ id: number; n: number }>(
    'SELECT user_id id, COUNT(*) n FROM srs_log WHERE reviewed_at >= ? AND rating > 1 GROUP BY user_id',
    since,
  );
  const cleared = by<{ id: number; n: number }>(
    'SELECT user_id id, COUNT(*) n FROM mistakes WHERE cleared_at >= ? GROUP BY user_id',
    since,
  );
  // A day counts when the student's card goal (or 30) was met that day.
  const goalDays = by<{ id: number; n: number }>(
    `SELECT d.user_id id, COUNT(*) n FROM (
       SELECT l.user_id, ${sqlDayKey('l.reviewed_at')} day, COUNT(*) c FROM srs_log l WHERE l.reviewed_at >= ? AND l.rating > 1
       GROUP BY l.user_id, day) d LEFT JOIN goals g ON g.user_id = d.user_id
     WHERE d.c >= MAX(1, COALESCE(NULLIF(g.cards, 0), 30)) GROUP BY d.user_id`,
    since,
  );
  const mcq = by<{ id: number; solved: number; hits: number; keyed: number }>(
    `SELECT user_id id, COUNT(DISTINCT CASE WHEN correct = 1 THEN qid END) solved,
    SUM(correct = 1) hits, SUM(correct IS NOT NULL) keyed FROM mcq_attempts WHERE created_at >= ? GROUP BY user_id`,
    since,
  );
  const exam = by<{ id: number; n: number }>(
    'SELECT user_id id, MAX(COALESCE(score, 0)) n FROM exams WHERE challenge IS NOT NULL AND finished_at >= ? GROUP BY user_id, challenge',
    since,
  );
  const ups = by<{ id: number; n: number }>(
    `SELECT c.user_id id, COUNT(*) n FROM votes v JOIN comments c ON c.id = CAST(v.item_id AS INTEGER)
    WHERE v.item_type = 'comment' AND c.deleted = 0 AND c.hidden = 0 AND v.created_at >= ? GROUP BY c.user_id`,
    since,
  );
  // The same streak Home shows (freezes included), without saving anyone's freeze.
  const days = activeDays(t - STUDY_WINDOW),
    freezes = freezeStates();
  const streak = (id: number) => peekStreak(days.get(id) ?? new Set(), freezes.get(id) ?? freezeState(null), t).streak;
  const users = db.prepare('SELECT id, display_name name, role FROM users WHERE disabled = 0').all() as {
    id: number;
    name: string;
    role: string;
  }[];
  const rows = users
    .map((u) => {
      const m = mcq.get(u.id),
        s = streak(u.id);
      const r = {
        id: u.id,
        name: u.name,
        admin: u.role === 'admin',
        streak: s,
        cards: reviews.get(u.id)?.n ?? 0,
        solved: m?.solved ?? 0,
        right: m?.hits ?? 0,
        keyed: m?.keyed ?? 0,
        exam: exam.get(u.id)?.n ?? 0,
        cleared: cleared.get(u.id)?.n ?? 0,
        goalDays: goalDays.get(u.id)?.n ?? 0,
        upvotes: ups.get(u.id)?.n ?? 0,
        hidden: !!getProfile(u.id).prefs.hideOnBoard,
      };
      return {
        ...r,
        rank: 0,
        points:
          r.cards * POINTS.review +
          r.solved * POINTS.mcq +
          r.cleared * POINTS.cleared +
          r.goalDays * POINTS.goalDay +
          r.exam * POINTS.challenge +
          r.upvotes * POINTS.upvote +
          Math.min(s, STREAK_CAP[board]) * POINTS.streakDay,
      };
    })
    .sort((a, b) => b.points - a.points || b.streak - a.streak || a.name.localeCompare(b.name));
  rows.forEach((r, i) => (r.rank = i && rows[i - 1].points === r.points ? rows[i - 1].rank : i + 1));
  return rows;
}

// ponytail: per-process 60 s memo; the board is a handful of grouped scans, recompute per request if it ever needs to be live.
const memo = new Map<Board, { at: number; rows: Standing[] }>();
export function leaderboard(board: Board) {
  const m = memo.get(board);
  if (m && m.at > now() - 60_000) return m.rows;
  const rows = compute(board);
  memo.set(board, { at: now(), rows });
  return rows;
}
export const clearLeaderboard = () => memo.clear();
/** Takes the student off (or back onto) the board others see. */
export function setBoardHidden(uid: number, hidden: boolean) {
  setPrefs(uid, { hideOnBoard: hidden });
  memo.clear();
}
