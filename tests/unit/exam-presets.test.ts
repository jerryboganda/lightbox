import { describe, expect, it, vi } from 'vitest';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import {
  createExam,
  createTopicQuiz,
  itemsOf,
  own,
  parseBuild,
  pool,
  saveAnswer,
  topicQuestions,
} from '../../src/server/exams';
import { fixPass, paperPreset } from '../../src/lib/quiz';
import { createAnswerQueue } from '../../src/scripts/answer-queue';
import { topics } from '../../src/lib/data';

// No timed exam goes unscored, a practice quiz ends itself, and exam answers outlive a reload.
const user = async (name: string) => {
  await createUser(null, name, name, 'member');
  return (db.prepare('SELECT id FROM users WHERE username = ?').get(name) as { id: number }).id;
};
const build = (o: object) => {
  const b = parseBuild({ mode: 'quiz', count: 5, filters: {}, ...o });
  if (typeof b === 'string') throw new Error(b);
  return b;
};
const keyed = new Set(pool.filter((p) => p.keyed).map((p) => p.qid));

describe('timed exams', () => {
  it('are refused when nothing in them could be scored', async () => {
    const uid = await user('preset-a');
    expect(pool.some((p) => p.paper === 'AUG2025' && p.keyed)).toBe(false);
    expect(createExam(uid, build({ mode: 'exam', perQuestion: 60, filters: { papers: ['AUG2025'] } }))).toBeTypeOf(
      'string',
    );
  });

  it('always include a question that can be scored', async () => {
    const uid = await user('preset-b');
    expect(pool[0].keyed).toBe(false);
    const id = createExam(uid, build({ mode: 'exam', perQuestion: 60, count: 1 })) as number;
    expect(itemsOf(own(uid, id)!).map((i) => keyed.has(i.q))).toEqual([true]);
  });

  it('offer a paper without any key as practice only', () => {
    expect(paperPreset(pool, 'AUG2025', 'IMM Aug 2025')).toMatchObject({
      timed: false,
      body: { mode: 'quiz' },
      meta: expect.stringContaining('practice only'),
    });
    expect(paperPreset(pool, 'FEB2025', 'IMM Feb 2025')).toMatchObject({ timed: true, body: { mode: 'exam' } });
  });
});

describe('practice quizzes', () => {
  it('finish themselves once every question is checked', async () => {
    const uid = await user('preset-c');
    const id = createExam(uid, build({ count: 2, filters: { status: ['keyed'] } })) as number;
    const [a, b] = itemsOf(own(uid, id)!);
    expect(saveAnswer(uid, id, { item: a.q, choice: 'A' })).not.toHaveProperty('done');
    expect(saveAnswer(uid, id, { item: b.q, choice: 'A' })).toMatchObject({ ok: true, done: true });
    expect(own(uid, id)).toMatchObject({ finished_at: expect.any(Number), total: 2 });
    // Late time and flags are accepted quietly; a late answer is not.
    expect(saveAnswer(uid, id, { item: a.q, ms: 500, flagged: true })).toMatchObject({ ok: true, done: true });
    expect(saveAnswer(uid, id, { item: a.q, choice: 'B' })).toMatchObject({ status: 409, finished: true });
  });

  it('count a Fix-it check as soon as its last question is checked', async () => {
    const uid = await user('preset-d');
    const t = topics.find((t) => topicQuestions(t.slug).length >= 3)!;
    const id = createTopicQuiz(uid, t.slug, 3, 5) as number;
    for (const { q } of itemsOf(own(uid, id)!)) saveAnswer(uid, id, { item: q, choice: 'A' });
    expect(own(uid, id)!.finished_at).toBeTruthy();
  });

  it('word the pass mark by the number of questions', () => {
    expect([1, 2, 3].map(fixPass)).toEqual([1, 2, 2]);
  });
});

describe('answer queue', () => {
  const store = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    };
  };
  const ok = (body: object = { ok: true }, status = 200) => Response.json(body, { status });

  it('keeps unsaved answers through a reload and sends them in order', async () => {
    const s = store();
    const offline = createAnswerQueue(7, {
      store: s,
      post: vi.fn().mockRejectedValue(new Error('offline')),
      retryMs: 1e9,
    });
    await offline.push({ item: 'Q1', choice: 'A' });
    await offline.push({ item: 'Q2', choice: 'B' });
    const post = vi.fn(async (_s: object) => ok());
    const reloaded = createAnswerQueue(7, { store: s, post });
    expect(reloaded.pending().map((x) => x.item)).toEqual(['Q1', 'Q2']);
    await reloaded.flush();
    expect(post.mock.calls.map((c) => c[0])).toEqual([
      { item: 'Q1', choice: 'A' },
      { item: 'Q2', choice: 'B' },
    ]);
    expect(s.getItem('lb-answers-7')).toBeNull();
  });

  it('keeps answers while signed out or the server is down, and drops them once the session is closed', async () => {
    for (const status of [401, 503]) {
      const q = createAnswerQueue(8, { store: store(), post: async () => ok({}, status), retryMs: 1e9 });
      await q.push({ item: 'Q1', choice: 'A' });
      expect(q.pending()).toHaveLength(1);
    }
    const closed = vi.fn(),
      s = store();
    const q = createAnswerQueue(9, { store: s, post: async () => ok({ finished: true }, 409) });
    q.on({ closed });
    await q.push({ item: 'Q1', choice: 'A' });
    expect(closed).toHaveBeenCalled();
    expect(q.pending()).toEqual([]);
    expect(s.getItem('lb-answers-9')).toBeNull();
  });
});

describe('disputed keys', () => {
  it('are not scored, do not join the mistake bank and do not count in an exam total', async () => {
    const { recordAttempt } = await import('../../src/server/progress');
    const { finish } = await import('../../src/server/exams');
    const uid = await user('disputed-a');
    const r = recordAttempt(uid, 'FEB2025-Q14', 'C');
    expect(r).toMatchObject({ correct: null, reveal: { key: 'D' } });
    expect(db.prepare('SELECT 1 FROM mistakes WHERE user_id = ? AND qid = ?').get(uid, 'FEB2025-Q14')).toBeUndefined();
    const id = createExam(
      uid,
      build({ mode: 'exam', perQuestion: 60, count: 200, filters: { papers: ['FEB2025'] } }),
    ) as number;
    const scorable = itemsOf(own(uid, id)!).filter((i) => {
      const p = pool.find((x) => x.qid === i.q)!;
      return p.keyed && !p.disputed;
    }).length;
    expect(finish(uid, id)!.total).toBe(scorable);
  });
});
