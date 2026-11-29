import { describe, expect, it } from 'vitest';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import { activeDays } from '../../src/server/streaks';
import { dashboard } from '../../src/server/progress';
import { analytics } from '../../src/server/analytics';
import { clearLeaderboard, leaderboard } from '../../src/server/class';
import { visitFor } from '../../src/server/visits';
import { DAY, dayKey, dayStart } from '../../src/lib/time';
import { facts, topics } from '../../src/lib/data';

// One definition of a study day, one streak on every screen, and only pages really opened count as visits.
const user = async (name: string) => {
  await createUser(null, name, name, 'member');
  return (db.prepare('SELECT id FROM users WHERE username = ?').get(name) as { id: number }).id;
};
const noon = (daysAgo: number) => dayStart() - daysAgo * DAY + 12 * 3_600_000;
// Times today must not be in the future.
const today = () => Math.min(Date.now(), noon(0));
const review = (uid: number, t: number) =>
  db.prepare('INSERT INTO srs_log (user_id, fact_id, rating, reviewed_at) VALUES (?, ?, 3, ?)').run(uid, 'F-M-001', t);
const focus = (uid: number, t: number, seconds: number) =>
  db
    .prepare("INSERT INTO study_sessions (user_id, kind, started_at, seconds) VALUES (?, 'focus', ?, ?)")
    .run(uid, t, seconds);
const station = (uid: number, t: number) => {
  const id = db
    .prepare(
      "INSERT INTO exams (user_id, mode, title, config, items, started_at) VALUES (?, 'toacs', 't', '{}', '[]', ?)",
    )
    .run(uid, t).lastInsertRowid;
  db.prepare("INSERT INTO exam_answers (exam_id, item_id, choice, answered_at) VALUES (?, 'x', 'got', ?)").run(id, t);
};
const streaks = (uid: number) => {
  clearLeaderboard();
  const board = leaderboard('week').find((r) => r.id === uid)!.streak;
  return [board, analytics(uid).heatmap.current, dashboard(uid).streak];
};

describe('study days', () => {
  it('count stations and focus sessions of a minute, and agree everywhere', async () => {
    const uid = await user('signals-a');
    station(uid, noon(1));
    focus(uid, today(), 40);
    focus(uid, noon(2), 20);
    expect([...activeDays(0, uid).get(uid)!].sort()).toEqual([dayKey(noon(1)), dayKey(today())]);
    expect(streaks(uid)).toEqual([2, 2, 2]);
  });

  it('show the same freeze-bridged streak, and only Home saves the freeze', async () => {
    const uid = await user('signals-b');
    review(uid, noon(2));
    review(uid, today());
    const prefs = () =>
      (db.prepare('SELECT prefs FROM profiles WHERE user_id = ?').get(uid) as { prefs: string } | undefined)?.prefs ??
      '';
    clearLeaderboard();
    expect(leaderboard('week').find((r) => r.id === uid)!.streak).toBe(2);
    expect(analytics(uid).heatmap.current).toBe(2);
    expect(analytics(uid).heatmap.longest).toBeGreaterThanOrEqual(2);
    expect(prefs()).not.toContain(dayKey(noon(1)));
    expect(dashboard(uid).streak).toBe(2);
    expect(prefs()).toContain(dayKey(noon(1)));
    expect(streaks(uid)).toEqual([2, 2, 2]);
  });
});

describe('visits', () => {
  it('are named by the server, for pages that exist', () => {
    const f = facts[0],
      t = topics[0];
    expect(visitFor(`/facts/${f.id}`)).toMatchObject({ kind: 'fact', title: expect.stringContaining(f.id) });
    expect(visitFor(`/study/${t.system}/${t.slug}`)).toMatchObject({ kind: 'topic', title: t.title });
    expect(visitFor('/sources/final-imm-feb-2025-2/3')).toMatchObject({ kind: 'source' });
    for (const bad of ['/facts/F-NOPE-999', '/study/wrong/' + t.slug, '/sources/nope/1', '/practice', '/facts'])
      expect(visitFor(bad)).toBeNull();
  });
});
