import { describe, expect, it } from 'vitest';
import { Rating } from 'ts-fsrs';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import { recordAttempt, srsQueue, srsReview } from '../../src/server/progress';
import { saveOnboarding } from '../../src/server/profile';
import { analytics, mcqTopics, weakOnly } from '../../src/server/analytics';
import { backlog, recordSelfTest, roadmap, topicMastery } from '../../src/server/learner';
import { questionFacts } from '../../src/server/qlinks';
import { cardByFact, mcqs, topicBySlug, topics } from '../../src/lib/data';
import { isContested } from '../../src/lib/quiz';
import { DAY } from '../../src/lib/time';

// One model of what each student knows (Wave 5): it starts from their own rating, recent evidence counts more,
// weakness fades after good work, and every screen reads the same number.
const user = async (name: string) => {
  await createUser(null, name, name, 'member');
  return (db.prepare('SELECT id FROM users WHERE username = ?').get(name) as { id: number }).id;
};
// A keyed, undisputed question linked to a topic with cards.
const q = mcqs.find(
  (m) =>
    m.key &&
    !isContested(m.verdict) &&
    Object.keys(m.options).length > 1 &&
    (mcqTopics.get(m.qid) ?? []).length > 0 &&
    questionFacts(m.qid).some((f) => cardByFact.has(f.id)),
)!;
const slug = mcqTopics.get(q.qid)![0];
const sys = topicBySlug.get(slug)!.system;
const wrong = Object.keys(q.options).find((k) => k !== q.key)!;
const answerAt = (uid: number, choice: string, at: number) =>
  db
    .prepare(
      "INSERT INTO mcq_attempts (user_id, qid, choice, correct, created_at, ms, source) VALUES (?, ?, ?, ?, ?, 20000, 'bank')",
    )
    .run(uid, q.qid, choice, choice === q.key ? 1 : 0, at);

describe('learner model', () => {
  it('starts from the student’s own rating of the system', async () => {
    const lo = await user('lm-lo'),
      hi = await user('lm-hi');
    saveOnboarding(lo, { minutes: 30, confidence: { [sys]: 1 } });
    saveOnboarding(hi, { minutes: 30, confidence: { [sys]: 5 } });
    expect(topicMastery(lo).get(slug)!.mastery).toBeLessThan(0.35);
    expect(topicMastery(hi).get(slug)!.mastery).toBeGreaterThan(0.65);
  });

  it('counts recent evidence more, and weakness fades after good work', async () => {
    const a = await user('lm-a'),
      b = await user('lm-b');
    for (let i = 0; i < 4; i++) answerAt(a, wrong, Date.now() - i * 60_000);
    for (let i = 0; i < 4; i++) answerAt(b, wrong, Date.now() - 200 * DAY - i * 60_000);
    const ma = topicMastery(a).get(slug)!.mastery,
      mb = topicMastery(b).get(slug)!.mastery;
    expect(ma).toBeLessThan(mb);
    expect(weakOnly(a).map((w) => w.slug)).toContain(slug);
    // Good answers since bring it back up, and the topic leaves the weak list.
    for (let i = 0; i < 10; i++) answerAt(a, q.key!, Date.now() + i);
    expect(topicMastery(a).get(slug)!.mastery).toBeGreaterThan(ma + 0.2);
    expect(weakOnly(a).map((w) => w.slug)).not.toContain(slug);
  });

  it('is the same number on the weak list, Analytics and the reader', async () => {
    const u = await user('lm-same');
    for (let i = 0; i < 3; i++) answerAt(u, wrong, Date.now() - i);
    const m = topicMastery(u).get(slug)!.mastery;
    expect(weakOnly(u).find((w) => w.slug === slug)!.mastery).toBe(m);
    expect(analytics(u).weak.find((w) => w.slug === slug)!.mastery).toBe(m);
  });

  it('takes self-test answers as evidence', async () => {
    const u = await user('lm-self');
    const f = questionFacts(q.qid).find((x) => cardByFact.has(x.id))!;
    const before = topicMastery(u).get(f.topics[0])!.mastery;
    for (let i = 0; i < 3; i++) expect(recordSelfTest(u, f.id, false)).toBe(true);
    expect(topicMastery(u).get(f.topics[0])!.mastery).toBeLessThan(before);
    expect(recordSelfTest(u, 'F-NOPE-999', true)).toBe(false);
  });
});

describe('reviews and new cards', () => {
  it('turns a wrong answer into its flashcard, due today', async () => {
    const u = await user('lm-miss');
    recordAttempt(u, q.qid, wrong);
    const f = questionFacts(q.qid).find((x) => cardByFact.has(x.id))!;
    const row = db.prepare('SELECT due FROM srs_cards WHERE user_id = ? AND fact_id = ?').get(u, f.id) as {
      due: number;
    };
    expect(row.due).toBeLessThanOrEqual(Date.now());
  });

  it('introduces cards from past papers first', async () => {
    const u = await user('lm-yield');
    const fresh = srsQueue(u).fresh;
    const asked = new Set(mcqs.flatMap((m) => questionFacts(m.qid).map((f) => f.id)));
    expect(asked.has(fresh[0])).toBe(true);
  });

  it('orders due cards by forgetting risk and says how long a backlog takes', async () => {
    const u = await user('lm-risk');
    const ids = [...new Set(topics.flatMap((t) => t.sections.flatMap((s) => s.bullets.flatMap((b) => b.ids))))]
      .filter((id) => cardByFact.has(id))
      .slice(0, 30);
    // Half reviewed long ago (low recall), half yesterday (high recall); all due now.
    ids.forEach((id, i) => srsReview(u, id, Rating.Good, Date.now() - (i % 2 ? 1 : 60) * DAY, `rk-${i}`));
    db.prepare('UPDATE srs_cards SET due = ? WHERE user_id = ?').run(Date.now() - 1000, u);
    const due = srsQueue(u).due;
    const recalls = due.map((d) => d.recall!);
    expect(recalls[0]).toBeLessThanOrEqual(recalls[recalls.length - 1]);
    expect(backlog(u, 1)).toMatchObject({ due: ids.length, days: expect.any(Number) });
    expect(backlog(u, 1).days).toBeGreaterThan(1);
    expect(backlog(u, 240).days).toBe(1);
  });
});

describe('readiness and roadmap', () => {
  it('gives every readiness part an action and says where marks are lost', async () => {
    const u = await user('lm-ready');
    for (let i = 0; i < 12; i++) answerAt(u, wrong, Date.now() - i);
    const r = analytics(u).readiness;
    for (const p of r.parts)
      expect(p.action).toMatchObject({ label: expect.any(String), href: expect.stringMatching(/^\//) });
    expect(r.bySystem.find((s) => s.key === sys)).toMatchObject({ answered: 12, acc: 0 });
    expect(r.week).toMatch(/lost/i);
  });

  it('splits the run-up into build, consolidate and taper with weekly targets', async () => {
    const u = await user('lm-road');
    const at = (days: number) => {
      const d = new Date(Date.now() + days * DAY).toISOString().slice(0, 10);
      db.prepare(
        'INSERT INTO goals (user_id, cards, mcqs, minutes, exam_date, updated_at, auto) VALUES (?, 30, 20, 60, ?, 0, 1) ON CONFLICT (user_id) DO UPDATE SET exam_date = excluded.exam_date',
      ).run(u, d);
      return roadmap(u)!;
    };
    expect(at(40).phase).toBe('build');
    expect(at(10).phase).toBe('consolidate');
    expect(at(2).phase).toBe('taper');
    const r = at(40);
    expect(r.weekly.length).toBeGreaterThan(0);
    expect(r.weekly.every((w) => w.target > 0 && w.target <= w.left)).toBe(true);
  });
});
