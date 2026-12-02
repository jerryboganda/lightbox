import { describe, expect, it } from 'vitest';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import { createExam, itemsOf, own, parseBuild, playerItems, saveAnswer } from '../../src/server/exams';
import { recordAttempt } from '../../src/server/progress';
import { GET as dataGet } from '../../src/pages/api/data/[name]';
import { mcqs } from '../../src/lib/data';
import { isContested } from '../../src/lib/quiz';

// The answer key reaches the browser only once a question is answered, so the bank and the leaderboard stay honest.
const user = async (name: string) => {
  await createUser(null, name, name, 'member');
  return (db.prepare('SELECT id FROM users WHERE username = ?').get(name) as { id: number }).id;
};
const SECRET = ['key', 'keyEvidence', 'myAnswer', 'reason', 'evidence', 'note', 'confidence'];
const keyed = mcqs.filter((m) => m.key && !isContested(m.verdict) && Object.keys(m.options).length > 1);

describe('answer keys', () => {
  it('are not in the question bank the browser downloads', async () => {
    const r = await dataGet({ params: { name: 'mcqs' } } as never);
    const list = (await (r as Response).json()) as Record<string, unknown>[];
    expect(list.length).toBe(mcqs.length);
    for (const f of SECRET) expect(list.some((m) => f in m)).toBe(false);
    const one = list.find((m) => m.qid === keyed[0].qid)!;
    expect(one).toMatchObject({ qid: keyed[0].qid, keyed: true, options: keyed[0].options });
  });

  it('come back with the answer, with the explanation', async () => {
    const uid = await user('keys-a'),
      m = keyed[0];
    const r = recordAttempt(uid, m.qid, m.key)!;
    expect(r.correct).toBe(1);
    expect(r.reveal).toMatchObject({ key: m.key, keyEvidence: m.keyEvidence, verdict: m.verdict });
  });

  it('stay on the server in a practice quiz until each question is checked', async () => {
    const uid = await user('keys-b');
    const b = parseBuild({ mode: 'quiz', count: 2, filters: { status: ['keyed'] } });
    if (typeof b === 'string') throw new Error(b);
    const id = createExam(uid, b) as number;
    const [a] = itemsOf(own(uid, id)!);
    for (const it of playerItems(own(uid, id)!)) for (const f of SECRET) expect(it).not.toHaveProperty(f);
    const saved = saveAnswer(uid, id, { item: a.q, choice: 'A' });
    expect(saved).toMatchObject({ ok: true, reveal: { key: expect.any(String) } });
    const items = playerItems(own(uid, id)!);
    expect(items.find((x) => x.qid === a.q)).toHaveProperty('reveal.key');
    expect(items.find((x) => x.qid !== a.q)).not.toHaveProperty('reveal');
    // Checking twice is refused, but the answer is shown again so a reload can still explain it.
    expect(saveAnswer(uid, id, { item: a.q, choice: 'B' })).toMatchObject({ status: 409, reveal: expect.any(Object) });
  });
});

describe('the practice quiz answer queue', () => {
  it('hands each reply back, so a checked question can show its key once the server has marked it', async () => {
    const { createAnswerQueue } = await import('../../src/scripts/answer-queue');
    const mem = new Map<string, string>();
    const store = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    };
    const reply = { ok: true, correct: 1, reveal: { key: 'A' } };
    const q = createAnswerQueue(9, { store, post: async () => Response.json(reply) });
    const got: [string, unknown][] = [];
    q.on({ result: (s, body) => got.push([s.item, body]) });
    await q.push({ item: 'Q1', choice: 'A' });
    expect(got).toEqual([['Q1', reply]]);
  });
});
