import { describe, expect, it } from 'vitest';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import { createToacs, itemsOf, own, saveAnswer } from '../../src/server/exams';
import { images } from '../../src/lib/data';
import { DAY } from '../../src/lib/time';

// TOACS remembers each station: unseen ones first, and missed ones come back on the 1-3-7-21 schedule.
const user = async (name: string) => {
  await createUser(null, name, name, 'member');
  return (db.prepare('SELECT id FROM users WHERE username = ?').get(name) as { id: number }).id;
};
const run = (uid: number, n = 5) => itemsOf(own(uid, createToacs(uid, n, 60, '') as number)!).map((i) => i.q);

describe('TOACS stations', () => {
  it('show unseen images before ones already graded', async () => {
    const uid = await user('toacs-a');
    const first = run(uid);
    const id = createToacs(uid, 5, 60, '', first) as number;
    for (const f of first) saveAnswer(uid, id, { item: f, choice: 'got' });
    const next = run(uid);
    expect(next.some((f) => first.includes(f))).toBe(false);
  });

  it('bring a missed station back once it is due', async () => {
    const uid = await user('toacs-b');
    const missed = images[0].file;
    const id = createToacs(uid, 5, 60, '', [missed]) as number;
    saveAnswer(uid, id, { item: missed, choice: 'missed' });
    expect(db.prepare('SELECT qid FROM mistakes WHERE user_id = ?').get(uid)).toEqual({ qid: `TOACS:${missed}` });
    db.prepare('UPDATE mistakes SET due = ? WHERE user_id = ?').run(Date.now() - DAY, uid);
    expect(run(uid)[0]).toBe(missed);
  });
});
