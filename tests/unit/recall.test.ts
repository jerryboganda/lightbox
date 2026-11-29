import { describe, expect, it, vi } from 'vitest';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import { gradeRecall, recallDue, recallItems, recallPool } from '../../src/server/recall';
import { activeDays } from '../../src/server/streaks';
import { DAY, dayKey } from '../../src/lib/time';

// Recall mode: the questions printed without options, answered privately and self-graded against the paper.
const user = async (name: string) => {
  await createUser(null, name, name, 'member');
  return (db.prepare('SELECT id FROM users WHERE username = ?').get(name) as { id: number }).id;
};

describe('recall questions', () => {
  it('are the past-paper questions with an answer line but no options, each with its facts', () => {
    expect(recallPool.length).toBe(93);
    const items = recallItems(0);
    expect(items.every((x) => x.answer && x.facts.length > 0)).toBe(true);
    expect(items.find((x) => x.qid === 'AUG2025-Q01')!.facts.map((f) => f.id)).toEqual(['F-AUG-001']);
  });

  it('record a self-grade, bring a miss back after a day and count as study', async () => {
    const uid = await user('recall-a');
    expect(gradeRecall(uid, 'AUG2025-Q01', 'nope', 0)).toBeTypeOf('string');
    expect(gradeRecall(uid, 'FEB2025-Q12', 'got', 0)).toBeTypeOf('string'); // has options: not a recall question
    expect(gradeRecall(uid, 'AUG2025-Q01', 'missed', 4000)).toBeNull();
    expect(gradeRecall(uid, 'AUG2025-Q02', 'got', 4000)).toBeNull();
    expect(recallItems(uid).find((x) => x.qid === 'AUG2025-Q01')).toMatchObject({ last: 'missed', due: false });
    expect(recallDue(uid)).toEqual([]);
    expect(recallDue(uid, Date.now() + 2 * DAY)).toEqual(['AUG2025-Q01']);
    expect(
      activeDays(Date.now() - DAY, uid)
        .get(uid)
        ?.has(dayKey()),
    ).toBe(true);
  });

  it('clear a miss after it is got right each time it comes back', async () => {
    const uid = await user('recall-b');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    try {
      gradeRecall(uid, 'AUG2025-Q03', 'partial', 0);
      for (const days of [1, 3, 7, 21]) {
        vi.setSystemTime(Date.now() + (days + 1) * DAY);
        expect(recallDue(uid)).toEqual(['AUG2025-Q03']);
        gradeRecall(uid, 'AUG2025-Q03', 'got', 0);
      }
      vi.setSystemTime(Date.now() + 60 * DAY);
      expect(recallDue(uid)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
