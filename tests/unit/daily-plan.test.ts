import { describe, expect, it } from 'vitest';
import { Rating } from 'ts-fsrs';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import { noteVisit, srsQueue, srsReview } from '../../src/server/progress';
import { setGoals } from '../../src/server/analytics';
import { pace, todayPlan } from '../../src/server/planner';
import { dailyGoals, todayStats } from '../../src/server/daily';
import { cards } from '../../src/lib/data';

// Today's plan is kept on the server, ticks itself off from real work, and sets the daily goals unless the student
// set them by hand.
const user = async (name: string) => {
  await createUser(null, name, name, 'member');
  return (db.prepare('SELECT id FROM users WHERE username = ?').get(name) as { id: number }).id;
};

describe('stored plan', () => {
  it('keeps the same plan through the day and ticks steps from real work', async () => {
    const uid = await user('plan-a');
    const p = todayPlan(uid, 30);
    expect(todayPlan(uid).steps.map((s) => s.title)).toEqual(p.steps.map((s) => s.title));
    const learn = p.steps.find((s) => s.id === 'new')!;
    expect(learn.n).toBeGreaterThan(0);
    expect(learn.done).toBe(0);
    const fresh = srsQueue(uid).fresh.slice(0, learn.n!);
    fresh.forEach((f, i) => srsReview(uid, f, Rating.Good, Date.now() + i, `pl-${i}`, 5000));
    const after = todayPlan(uid).steps.find((s) => s.id === 'new')!;
    expect(after.done).toBe(learn.n);
    expect(after.complete).toBe(true);
    // A new budget rebuilds the plan and keeps what was already done.
    const longer = todayPlan(uid, 60);
    expect(longer.minutes).toBe(60);
    expect(longer.steps.find((s) => s.id === 'new')?.complete ?? true).toBe(true);
  });

  it('takes any budget from 10 to 240 minutes', async () => {
    const uid = await user('plan-b');
    expect(todayPlan(uid, 500).minutes).toBe(240);
    expect(todayPlan(uid, 5).minutes).toBe(10);
    expect(todayPlan(uid, 45).minutes).toBe(45);
  });
});

describe('personal pace', () => {
  it('times cards from how fast this student really goes', async () => {
    const uid = await user('plan-c');
    expect(pace(uid).personal).toBe(false);
    const fresh = cards.slice(0, 40).map((c) => c.factId); // more than one day's new cards
    fresh.forEach((f, i) => srsReview(uid, f, Rating.Good, Date.now() - 1000 * i, `pc-${i}`, 20_000));
    const p = pace(uid);
    expect(p.personal).toBe(true);
    expect(p.review).toBe(3); // 20 s a card
  });
});

describe('daily goals', () => {
  it('follow the plan until the student sets them by hand', async () => {
    const uid = await user('plan-d');
    const p = todayPlan(uid, 30);
    const cards = p.steps.filter((s) => s.id === 'review' || s.id === 'new').reduce((n, s) => n + (s.n ?? 0), 0);
    const g = dailyGoals(uid);
    expect(g.auto).toBe(true);
    expect(g.cards).toBe(cards);
    expect(g.minutes).toBe(30);
    setGoals(uid, { cards: 77, mcqs: 11, minutes: 50, examDate: null });
    expect(dailyGoals(uid)).toMatchObject({ auto: false, cards: 77, mcqs: 11, minutes: 50 });
    setGoals(uid, { cards: 77, mcqs: 11, minutes: 50, examDate: null, auto: true });
    expect(dailyGoals(uid).cards).toBe(cards);
  });

  it('count study minutes without a timer', async () => {
    const uid = await user('plan-e');
    const f = srsQueue(uid).fresh[0];
    srsReview(uid, f, Rating.Good, Date.now(), 'pe-1', 3 * 60_000);
    expect(todayStats(uid).done.minutes).toBe(3);
  });
});

describe('reading run', () => {
  it('reads a run of short unread notes and moves on to the next one', async () => {
    const uid = await user('plan-f');
    const read = todayPlan(uid, 90).steps.find((s) => s.id === 'read')!;
    expect(read.ids!.length).toBeGreaterThanOrEqual(1);
    expect(read.href).toBe(read.ids![0]);
    noteVisit(uid, 'topic', read.ids![0], 'first');
    const after = todayPlan(uid).steps.find((s) => s.id === 'read')!;
    expect(after.done).toBe(1);
    if (read.ids!.length > 1) expect(after.href).toBe(read.ids![1]);
    else expect(after.complete).toBe(true);
  });
});
