// The day at a glance: goals that follow today's plan unless the student set them by hand, and what is done.
import { getGoals, today, type Goals } from './analytics';
import { todayPlan } from './planner';

const CARD_STEPS = ['review', 'new'],
  QUESTION_STEPS = ['mistakes', 'recall', 'ai', 'quiz'];

/** The goals for today: the stored ones, or (when set automatically) the plan's cards, questions and minutes. */
export function dailyGoals(uid: number): Goals {
  const g = getGoals(uid);
  if (!g.auto) return g;
  const p = todayPlan(uid);
  const sum = (ids: string[]) => p.steps.filter((s) => ids.includes(s.id)).reduce((n, s) => n + (s.n ?? 0), 0);
  return { ...g, cards: sum(CARD_STEPS), mcqs: sum(QUESTION_STEPS), minutes: p.minutes };
}

export const todayStats = (uid: number) => today(uid, dailyGoals(uid));
