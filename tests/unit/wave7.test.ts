import { beforeAll, describe, expect, it } from 'vitest';
import { Rating } from 'ts-fsrs';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import { learnFacts, recordAttempt, srsReview } from '../../src/server/progress';
import { classTraps } from '../../src/server/class';
import { clearLeaderboard, leaderboard, setBoardHidden } from '../../src/server/class';
import { activeAnnouncements, announce, classRadar } from '../../src/server/admin';
import { plan } from '../../src/server/planner';
import { summary } from '../../src/server/push';
import { cards, mcqs } from '../../src/lib/data';
import { isContested } from '../../src/lib/quiz';
import { DAY, dayKey, dayStart } from '../../src/lib/time';

// Wave 7: the class's data helps each student, and the admin sees who needs a hand.
const user = async (name: string, role: 'member' | 'admin' = 'member') => {
  await createUser(null, name, name, role);
  return (db.prepare('SELECT id FROM users WHERE username = ?').get(name) as { id: number }).id;
};
const keyed = mcqs.filter((m) => m.key && !isContested(m.verdict) && Object.keys(m.options).length > 1);
const q = keyed[7];
const wrongOf = (m: (typeof keyed)[number]) => Object.keys(m.options).find((k) => k !== m.key)!;

let admin = 0;
beforeAll(async () => {
  admin = await user('w7-admin', 'admin');
});

describe('class traps', () => {
  it('offers the questions the class misses most, unless this student already got them right', async () => {
    for (const n of ['w7-a', 'w7-b', 'w7-c']) recordAttempt(await user(n), q.qid, wrongOf(q));
    const fresh = await user('w7-fresh'),
      solid = await user('w7-solid');
    recordAttempt(solid, q.qid, q.key!);
    expect(classTraps(fresh).map((x) => x.qid)).toContain(q.qid);
    expect(classTraps(solid).map((x) => x.qid)).not.toContain(q.qid);
    const step = plan(fresh, 60).steps.find((s) => s.id === 'traps')!;
    expect(step).toBeTruthy();
    expect(step.start?.type).toBe('exam');
    expect((step.start as unknown as { body: { filters: { qids: string[] } } }).body.filters.qids).toContain(q.qid);
  });
});

describe('class radar', () => {
  it('lists every student with flags for never signed in, silent and behind', async () => {
    const quiet = await user('w7-quiet');
    db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(Date.now() - 5 * DAY, quiet);
    srsReview(quiet, cards[0].factId, Rating.Good, Date.now() - 5 * DAY, 'w7-q1');
    const never = await user('w7-never');
    const rows = classRadar();
    const r = rows.find((x) => x.id === quiet)!;
    expect(r).toMatchObject({ username: 'w7-quiet', flags: expect.arrayContaining(['silent']) });
    expect(r.lastStudy).toBeGreaterThan(0);
    expect(rows.find((x) => x.id === never)!.flags).toContain('never');
    expect(rows.some((x) => x.id === admin)).toBe(false); // students only
  });
});

describe('smart reminders', () => {
  it('stays quiet right after studying', async () => {
    const u = await user('w7-r1');
    const reviewedAt = dayStart() - 15 * 60_000;
    learnFacts(u, [cards[1].factId]);
    srsReview(u, cards[2].factId, Rating.Good, reviewedAt, 'w7-r1a');
    expect(summary(u, reviewedAt + 5 * 60_000)).toMatchObject({ kind: 'recent', quiet: true });
    expect(summary(u, reviewedAt + 30 * 60_000)).toMatchObject({ kind: 'recent', quiet: true });
    expect(summary(u, reviewedAt + 2 * 3600_000)).toMatchObject({ quiet: false });
  });

  it('warns that a streak ends tonight, and marks exam milestones', async () => {
    const u = await user('w7-r2');
    srsReview(u, cards[3].factId, Rating.Good, dayStart() - DAY + 10 * 3600_000, 'w7-r2a'); // studied yesterday
    const evening = dayStart() + 20 * 3600_000;
    expect(summary(u, evening)).toMatchObject({ kind: 'streak', quiet: false });
    expect(summary(u, evening).title).toMatch(/streak ends tonight/i);
    const exam = dayKey(Date.now() + 7 * DAY); // a Pakistan-time date
    db.prepare(
      'INSERT INTO goals (user_id, cards, mcqs, minutes, exam_date, updated_at) VALUES (?, 30, 20, 60, ?, 0)',
    ).run(u, exam);
    expect(summary(u, dayStart() + 9 * 3600_000).title).toMatch(/Exam in 7 days/);
  });
});

describe('learning-based leaderboard', () => {
  it('gives points for learning, none for Again ratings, and lets students hide', async () => {
    const u = await user('w7-lb');
    srsReview(u, cards[4].factId, Rating.Again, Date.now(), 'w7-lb1');
    clearLeaderboard();
    expect(leaderboard('week').find((r) => r.id === u)!.cards).toBe(0);
    srsReview(u, cards[5].factId, Rating.Good, Date.now(), 'w7-lb2');
    clearLeaderboard();
    expect(leaderboard('week').find((r) => r.id === u)!.cards).toBe(1);
    setBoardHidden(u, true);
    clearLeaderboard();
    expect(leaderboard('week').find((r) => r.id === u)!.hidden).toBe(true);
  });
});

describe('announcement expiry', () => {
  it('drops an announcement from dashboards once it expires', () => {
    const a = announce(admin, 'Short-lived note', false, 1);
    expect('id' in a).toBe(true);
    expect(activeAnnouncements().some((x) => x.body === 'Short-lived note')).toBe(true);
    db.prepare('UPDATE announcements SET expires_at = ? WHERE body = ?').run(Date.now() - 1000, 'Short-lived note');
    expect(activeAnnouncements().some((x) => x.body === 'Short-lived note')).toBe(false);
  });
});

describe('AI review fast lane', () => {
  it('puts the riskiest pending question first, saying why', async () => {
    const { listAiMcqs } = await import('../../src/server/admin');
    const f = cards[6].factId;
    const ins = db.prepare(
      "INSERT INTO ai_mcqs (created_by, fact_ids, stem, options, key, explanation, created_at) VALUES (?, ?, ?, ?, 'A', ?, ?)",
    );
    const good = Number(
      ins.run(
        admin,
        JSON.stringify([f]),
        'A sound question?',
        JSON.stringify({ A: 'One', B: 'Two', C: 'Three' }),
        `Because the note says so, as fact [${f}] states plainly and in full detail here.`,
        1,
      ).lastInsertRowid,
    );
    const risky = Number(
      ins.run(
        admin,
        JSON.stringify([f]),
        'A shaky question?',
        JSON.stringify({ A: 'Same', B: 'Same', C: 'Other' }),
        'Short.',
        2,
      ).lastInsertRowid,
    );
    const list = listAiMcqs('pending').filter((m) => m.id === good || m.id === risky);
    expect(list[0].id).toBe(risky);
    expect(list[0].risk.reasons).toEqual(expect.arrayContaining(['empty or repeated options', 'thin explanation']));
    expect(list[1].risk.score).toBe(0);
  });
});
