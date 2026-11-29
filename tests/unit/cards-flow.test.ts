import { describe, expect, it, vi } from 'vitest';
import { Rating } from 'ts-fsrs';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import { LEECH, srsReview, srsUndo } from '../../src/server/progress';
import { reviewStore, type KV, type Review } from '../../src/scripts/review-store';
import { cards } from '../../src/lib/data';

// A mis-tapped rating can be taken back, on the server and on the device.
const user = async (name: string) => {
  await createUser(null, name, name, 'member');
  return (db.prepare('SELECT id FROM users WHERE username = ?').get(name) as { id: number }).id;
};
const card = (uid: number, f: string) =>
  db.prepare('SELECT card FROM srs_cards WHERE user_id = ? AND fact_id = ?').get(uid, f) as
    { card: string } | undefined;
const logs = (uid: number) =>
  (db.prepare('SELECT COUNT(*) n FROM srs_log WHERE user_id = ?').get(uid) as { n: number }).n;

describe('undoing a rating on the server', () => {
  it('restores the card as it was, or removes a card that was new', async () => {
    const uid = await user('undo-a');
    const f = cards[0].factId;
    srsReview(uid, f, Rating.Good, Date.now() - 60_000, 'u-1');
    const before = card(uid, f)!.card;
    srsReview(uid, f, Rating.Again, Date.now(), 'u-2');
    expect(srsUndo(uid, 'u-2')).toBe(true);
    expect(card(uid, f)!.card).toBe(before);
    expect(logs(uid)).toBe(1);
    expect(srsUndo(uid, 'u-1')).toBe(true);
    expect(card(uid, f)).toBeUndefined();
    expect(logs(uid)).toBe(0);
  });

  it('only undoes the latest rating of a card, and only for its owner', async () => {
    const uid = await user('undo-b'),
      other = await user('undo-c');
    const f = cards[1].factId;
    srsReview(uid, f, Rating.Good, Date.now() - 60_000, 'v-1');
    srsReview(uid, f, Rating.Good, Date.now(), 'v-2');
    expect(srsUndo(uid, 'v-1')).toBe(false);
    expect(srsUndo(other, 'v-2')).toBe(false);
    expect(srsUndo(uid, 'unknown')).toBe(true); // never synced: nothing to take back
    expect(logs(uid)).toBe(2);
  });

  it('takes back the weak mark a leech rating added', async () => {
    const uid = await user('undo-d');
    const f = cards[2].factId;
    srsReview(uid, f, Rating.Good, Date.now() - 60_000, 'w-0');
    // One lapse short of a leech, in review.
    const c = { ...JSON.parse(card(uid, f)!.card), state: 2, lapses: LEECH - 1, stability: 5, scheduled_days: 5 };
    db.prepare('UPDATE srs_cards SET card = ? WHERE user_id = ? AND fact_id = ?').run(JSON.stringify(c), uid, f);
    srsReview(uid, f, Rating.Again, Date.now(), 'w-1');
    const weak = () =>
      db.prepare("SELECT 1 FROM marks WHERE user_id = ? AND item_id = ? AND kind = 'weak'").get(uid, f);
    expect(weak()).toBeTruthy();
    srsUndo(uid, 'w-1');
    expect(weak()).toBeUndefined();
  });
});

describe('undoing a rating on the device', () => {
  const memory = (): KV => {
    const m = new Map<string, unknown>();
    return {
      get: async <T>(k: string) => m.get(k) as T | undefined,
      set: async (k, v) => void m.set(k, v),
      update: async <T>(k: string, f: (v: T | undefined) => T) => void m.set(k, f(m.get(k) as T | undefined)),
      del: async (k) => void m.delete(k),
    };
  };
  const r = (id: string): Review => ({ factId: cards[0].factId, rating: 3, reviewedAt: Date.now(), clientId: id });

  it('drops a review that never left the device, and asks the server to undo one that did', async () => {
    const undo = vi.fn(async () => Response.json({ ok: true }));
    const post = vi.fn(async (b: Review[]) => Response.json({ acked: b.map((x) => x.clientId) }));
    const offline = reviewStore(9, memory(), vi.fn().mockRejectedValue(new Error('offline')), undo);
    await offline.add(r('local'));
    await offline.undo('local');
    expect(await offline.pending()).toEqual([]);

    const s = reviewStore(9, memory(), post, undo);
    await s.add(r('sent'));
    await s.flush();
    await s.undo('sent');
    expect(undo).toHaveBeenCalledWith('sent');
  });

  it('keeps an undo made offline and sends it later', async () => {
    const kv = memory();
    let online = false;
    const undo = vi.fn(async () => (online ? Response.json({ ok: true }) : Promise.reject(new Error('offline'))));
    const s = reviewStore(10, kv, async (b) => Response.json({ acked: b.map((x) => x.clientId) }), undo);
    await s.add(r('x'));
    await s.flush();
    await s.undo('x');
    online = true;
    await s.flush();
    expect(undo).toHaveBeenLastCalledWith('x');
    expect(await kv.get('lb-srs-undo:10')).toEqual([]);
  });
});
