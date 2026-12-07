import { describe, expect, it } from 'vitest';
import { Rating } from 'ts-fsrs';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import { snooze, srsQueue, srsReview, unsnooze } from '../../src/server/progress';
import { recordActive, studyMinutes } from '../../src/server/activity';
import { cards } from '../../src/lib/data';
import { dayStart, DAY } from '../../src/lib/time';

// The daily flow: cards can wait until tomorrow, and study time adds up by itself without counting a minute twice.
const user = async (name: string) => {
  await createUser(null, name, name, 'member');
  return (db.prepare('SELECT id FROM users WHERE username = ?').get(name) as { id: number }).id;
};

describe('Not now', () => {
  it('hides a new or a due card until tomorrow', async () => {
    const uid = await user('flow-a');
    const fresh = srsQueue(uid).fresh[0];
    expect(snooze(uid, fresh)).toBe(true);
    expect(srsQueue(uid).fresh).not.toContain(fresh);
    const f = cards[5].factId;
    srsReview(uid, f, Rating.Again, Date.now() - 60 * 60_000, 'n-1');
    db.prepare('UPDATE srs_cards SET due = ? WHERE user_id = ?').run(Date.now() - 1000, uid);
    expect(srsQueue(uid).due.map((d) => d.factId)).toContain(f);
    expect(snooze(uid, f)).toBe(true);
    expect(srsQueue(uid).due.map((d) => d.factId)).not.toContain(f);
    expect(
      (db.prepare('SELECT due FROM srs_cards WHERE user_id = ? AND fact_id = ?').get(uid, f) as { due: number }).due,
    ).toBe(dayStart() + DAY);
    expect(snooze(uid, 'F-NOPE-999')).toBe(false);
    // Undo brings both back today.
    unsnooze(uid, fresh);
    unsnooze(uid, f);
    expect(srsQueue(uid).fresh).toContain(fresh);
    expect(srsQueue(uid).due.map((d) => d.factId)).toContain(f);
  });
});

describe('study time', () => {
  it('adds cards, answers, reading and focus sessions, counting overlaps once', async () => {
    const uid = await user('flow-b');
    const t = dayStart() - 12 * 60 * 60_000; // yesterday at noon in Pakistan
    srsReview(uid, cards[0].factId, Rating.Good, t + 60_000, 'm-1', 60_000); // 1 min on a card
    expect(recordActive(uid, 'read', t + 5 * 60_000, 120, 'read-1')).toBe(true); // 2 min reading
    db.prepare(
      "INSERT INTO study_sessions (user_id, kind, started_at, seconds, client_id) VALUES (?, 'focus', ?, ?, 'f-1')",
    ).run(
      uid,
      t,
      10 * 60, // a 10-minute focus session around both
    );
    expect(studyMinutes(uid, dayStart(t))).toBe(10);
    expect(recordActive(uid, 'read', t + 20 * 60_000, 180, 'read-2')).toBe(true);
    expect(studyMinutes(uid, dayStart(t))).toBe(13);
    expect(recordActive(uid, 'read', t, 99_999, 'bad')).toBe(false);
  });
});
