import { describe, expect, it } from 'vitest';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import { modelCheck, topicMastery } from '../../src/server/learner';
import { mcqTopics } from '../../src/server/analytics';
import { mcqs } from '../../src/lib/data';
import { isContested } from '../../src/lib/quiz';
import { DAY } from '../../src/lib/time';

// The admin can see whether the learner model predicts students' next answers better than plain accuracy.
const user = async (name: string) => {
  await createUser(null, name, name, 'member');
  return (db.prepare('SELECT id FROM users WHERE username = ?').get(name) as { id: number }).id;
};
const keyed = mcqs.filter((m) => m.key && !isContested(m.verdict) && (mcqTopics.get(m.qid)?.length ?? 0) > 0);
const answer = db.prepare(
  "INSERT INTO mcq_attempts (user_id, qid, choice, correct, created_at, source) VALUES (?, ?, 'A', ?, ?, 'bank')",
);

describe('the model as of a moment', () => {
  it('only uses evidence from before that moment', async () => {
    const uid = await user('mc-a');
    const q = keyed[0],
      slug = mcqTopics.get(q.qid)![0];
    const t = Date.now() - 5 * DAY;
    answer.run(uid, q.qid, 0, t);
    const before = topicMastery(uid, t - DAY, { until: t - DAY }).get(slug)!;
    const after = topicMastery(uid, t + DAY, { until: t + DAY }).get(slug)!;
    expect(before.evidence).toBe(0);
    expect(after.evidence).toBeGreaterThan(0);
    expect(after.mastery).toBeLessThan(before.mastery);
  });
});

describe('the model check', () => {
  it('scores the model and plain accuracy on the same later answers', async () => {
    const uid = await user('mc-b');
    const q = keyed[1];
    for (let d = 20; d >= 1; d--) answer.run(uid, q.qid, d % 3 === 0 ? 0 : 1, Date.now() - d * DAY);
    const r = modelCheck({ days: 30 });
    expect(r.answers).toBeGreaterThanOrEqual(20);
    expect(r.brier.model).toBeGreaterThan(0);
    expect(r.brier.plain).toBeGreaterThan(0);
    expect(r.brier.base).toBeGreaterThan(0);
    expect(r.bins.reduce((a, b) => a + b.n, 0)).toBe(r.answers);
    for (const b of r.bins) if (b.n) expect(b.observed).toBeGreaterThanOrEqual(0);
  });
});
