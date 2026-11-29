import { describe, expect, it, vi } from 'vitest';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import { configOf, createTopicQuiz, finish, itemsOf, own, saveAnswer, topicQuestions } from '../../src/server/exams';
import { fixRechecks, weakOnly } from '../../src/server/analytics';
import { mcqTopics } from '../../src/server/analytics';
import { mcqById, topics } from '../../src/lib/data';
import { DAY } from '../../src/lib/time';

// A Fix-it check tests the topic itself: its own questions first, and a check of only system questions clears nothing.
const user = async (name: string) => {
  await createUser(null, name, name, 'member');
  return (db.prepare('SELECT id FROM users WHERE username = ?').get(name) as { id: number }).id;
};
const ownQs = (slug: string) => topicQuestions(slug).filter((p) => mcqTopics.get(p.qid)?.includes(slug));
/** Answers every question in a check correctly. */
const pass = (uid: number, id: number) => {
  for (const { q } of itemsOf(own(uid, id)!)) saveAnswer(uid, id, { item: q, choice: mcqById.get(q)!.key });
  return finish(uid, id)!;
};

describe('Fix-it checks', () => {
  it('ask the topic’s own questions first', async () => {
    const uid = await user('fix-a');
    const t = topics.find((x) => ownQs(x.slug).length >= 1 && topicQuestions(x.slug).length >= 3)!;
    const id = createTopicQuiz(uid, t.slug) as number;
    const asked = itemsOf(own(uid, id)!).map((i) => i.q);
    const mine = new Set(ownQs(t.slug).map((p) => p.qid));
    expect(mine.has(asked[0]) || asked.some((q) => mine.has(q))).toBe(true);
    expect(configOf(own(uid, id)!).own).toBe(asked.filter((q) => mine.has(q)).length);
  });

  it('clear a weak topic only when the check had one of its own questions', async () => {
    const uid = await user('fix-b');
    const sysOnly = topics.find((x) => ownQs(x.slug).length === 0 && topicQuestions(x.slug).length >= 3)!;
    db.prepare(
      "INSERT INTO marks (user_id, item_type, item_id, kind, created_at) VALUES (?, 'topic', ?, 'weak', ?)",
    ).run(uid, sysOnly.slug, Date.now() - DAY);
    pass(uid, createTopicQuiz(uid, sysOnly.slug) as number);
    expect(weakOnly(uid, Infinity).some((w) => w.slug === sysOnly.slug)).toBe(true);
  });

  it('come back for a re-check after 3 and then 7 days', async () => {
    const uid = await user('fix-c');
    const t = topics.find((x) => ownQs(x.slug).length >= 1)!;
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    try {
      pass(uid, createTopicQuiz(uid, t.slug) as number);
      expect(fixRechecks(uid).map((r) => r.slug)).not.toContain(t.slug);
      vi.setSystemTime(Date.now() + 3 * DAY + 60_000);
      expect(fixRechecks(uid).map((r) => r.slug)).toContain(t.slug);
      pass(uid, createTopicQuiz(uid, t.slug) as number);
      vi.setSystemTime(Date.now() + 4 * DAY);
      expect(fixRechecks(uid).map((r) => r.slug)).not.toContain(t.slug);
      vi.setSystemTime(Date.now() + 3 * DAY + 60_000);
      expect(fixRechecks(uid).map((r) => r.slug)).toContain(t.slug);
      pass(uid, createTopicQuiz(uid, t.slug) as number);
      vi.setSystemTime(Date.now() + 30 * DAY);
      expect(fixRechecks(uid).map((r) => r.slug)).not.toContain(t.slug);
    } finally {
      vi.useRealTimers();
    }
  });
});
