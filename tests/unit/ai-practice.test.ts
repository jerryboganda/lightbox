import { describe, expect, it } from 'vitest';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import { aiDue, aiHistory, recordAiAttempt } from '../../src/server/ai-practice';
import { activeDays } from '../../src/server/streaks';
import { DAY, dayKey } from '../../src/lib/time';
import { facts } from '../../src/lib/data';

// Approved AI questions count: answers are kept, misses come back, and they stay apart from past-paper accuracy.
const user = async (name: string) => {
  await createUser(null, name, name, 'member');
  return (db.prepare('SELECT id FROM users WHERE username = ?').get(name) as { id: number }).id;
};
const question = (status: string) =>
  Number(
    db
      .prepare(
        `INSERT INTO ai_mcqs (created_by, topic_slug, fact_ids, stem, options, key, explanation, status, created_at)
         VALUES (NULL, NULL, ?, 'Stem?', '{"A":"one","B":"two","C":"three","D":"four"}', 'B', 'Because.', ?, ?)`,
      )
      .run(JSON.stringify([facts[0].id]), status, Date.now()).lastInsertRowid,
  );

describe('AI practice answers', () => {
  it('are scored, remembered and kept out of past-paper accuracy', async () => {
    const uid = await user('aip-a');
    const id = question('approved');
    expect(recordAiAttempt(uid, id, 'B')).toEqual({ correct: 1 });
    expect(aiHistory(uid).get(id)).toMatchObject({ correct: 1 });
    expect(db.prepare('SELECT source FROM mcq_attempts WHERE user_id = ? AND qid = ?').get(uid, `AI-${id}`)).toEqual({
      source: 'ai',
    });
    expect(
      activeDays(Date.now() - DAY, uid)
        .get(uid)
        ?.has(dayKey()),
    ).toBe(true);
  });

  it('bring a wrong answer back after a day, and refuse questions not approved', async () => {
    const uid = await user('aip-b');
    const id = question('approved');
    expect(recordAiAttempt(uid, id, 'A')).toEqual({ correct: 0 });
    expect(aiDue(uid)).toEqual([]);
    expect(aiDue(uid, Date.now() + 2 * DAY)).toEqual([id]);
    expect(recordAiAttempt(uid, question('pending'), 'B')).toBeNull();
    expect(recordAiAttempt(uid, id, 'Z')).toBeNull();
  });
});
