import { describe, expect, it } from 'vitest';
import { default_w, Rating } from 'ts-fsrs';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import { fitMemory, memoryOf } from '../../src/server/fit';
import { getProfile } from '../../src/server/profile';
import { DAY } from '../../src/lib/time';
import { cards } from '../../src/lib/data';

// Flashcard timing learns from each student's own reviews: how long a first "Good" or "Again" really lasts.
const user = async (name: string) => {
  await createUser(null, name, name, 'member');
  return (db.prepare('SELECT id FROM users WHERE username = ?').get(name) as { id: number }).id;
};
const log = db.prepare('INSERT INTO srs_log (user_id, fact_id, rating, reviewed_at, client_id) VALUES (?, ?, ?, ?, ?)');
let n = 0;
/** A card first rated `first`, then reviewed `after` days later and remembered (or not). */
const history = (uid: number, fact: string, first: number, after: number, remembered: boolean) => {
  const t = Date.now() - 60 * DAY;
  log.run(uid, fact, first, t, `fit-${n++}`);
  log.run(uid, fact, remembered ? Rating.Good : Rating.Again, t + after * DAY, `fit-${n++}`);
};

describe('fitting the scheduler to a student', () => {
  it('keeps the defaults until there are enough reviews', async () => {
    const uid = await user('fit-few');
    for (const c of cards.slice(0, 5)) history(uid, c.factId, Rating.Good, 3, true);
    expect(fitMemory(uid)).toBeNull();
    expect(memoryOf(uid)).toEqual(default_w.slice(0, 4));
  });

  it('lengthens a first Good that the student keeps remembering, and shortens a first Again they keep forgetting', async () => {
    const uid = await user('fit-strong');
    for (const c of cards.slice(0, 40)) history(uid, c.factId, Rating.Good, 12, true);
    for (const c of cards.slice(40, 70)) history(uid, c.factId, Rating.Again, 2, false);
    const w = fitMemory(uid)!;
    expect(w).toHaveLength(4);
    expect(w[2]).toBeGreaterThan(default_w[2]);
    expect(w[0]).toBeLessThanOrEqual(default_w[0]);
    // Again ≤ Hard ≤ Good ≤ Easy always holds.
    for (let i = 1; i < 4; i++) expect(w[i]).toBeGreaterThanOrEqual(w[i - 1]);
    expect(getProfile(uid).prefs.fsrs).toMatchObject({ w, n: 70 });
    expect(memoryOf(uid)).toEqual(w);
  });
});

describe('scheduling with the fitted timing', () => {
  it('gives a new card the student’s own stability, and tells the flashcard player', async () => {
    const { srsQueue, srsReview } = await import('../../src/server/progress');
    const uid = await user('fit-use');
    for (const c of cards.slice(0, 40)) history(uid, c.factId, Rating.Good, 12, true);
    const w = fitMemory(uid)!;
    const fresh = cards[200].factId;
    srsReview(uid, fresh, Rating.Good, Date.now(), 'fit-use-1');
    const row = db.prepare('SELECT card FROM srs_cards WHERE user_id = ? AND fact_id = ?').get(uid, fresh) as {
      card: string;
    };
    expect(JSON.parse(row.card).stability).toBeCloseTo(w[2], 2);
    expect(srsQueue(uid).memory).toEqual(w);
  });
});
