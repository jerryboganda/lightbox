import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import { AI, type Chunk, cachedAid } from '../../src/server/ai';
import { explainPrompt } from '../../src/server/ai/explain';
import { markViva, vivaFinish, vivaQuestions } from '../../src/server/viva';
import { prewarmStatus, prewarmTargets, runPrewarm } from '../../src/server/prewarm';
import { cardByFact, facts, topicBySlug, topics } from '../../src/lib/data';

// Viva mode asks one oral question at a time from a topic's cards and marks the answer; the pre-generation job
// makes the class's shared answers ahead of time, without spending anyone's daily requests.
const enc = new TextEncoder();
const deltas = (...parts: string[]) =>
  new Response(
    new ReadableStream({
      start(c) {
        for (const p of parts)
          c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`));
        c.enqueue(enc.encode('data: [DONE]\n\n'));
        c.close();
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
async function run<R>(g: AsyncGenerator<Chunk, R>) {
  let r = await g.next();
  while (!r.done) r = await g.next();
  return r.value;
}

let fetchMock = vi.fn();
let uid = 0,
  admin = 0;
beforeAll(async () => {
  await createUser(null, 'viva-m', 'viva-m', 'member', 'test-pass-123');
  await createUser(null, 'viva-a', 'viva-a', 'admin', 'test-pass-123');
  uid = (db.prepare("SELECT id FROM users WHERE username = 'viva-m'").get() as { id: number }).id;
  admin = (db.prepare("SELECT id FROM users WHERE username = 'viva-a'").get() as { id: number }).id;
});
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('OPENCODE_API_KEY', 'test-key');
  for (const k of ['AI_MODEL', 'AI_BASE_URL', 'AI_FALLBACK', 'AI_FALLBACK_MODEL']) vi.stubEnv(k, '');
  db.exec('DELETE FROM ai_usage; DELETE FROM ai_cache;');
  AI.retryMs = 0;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  AI.retryMs = 1500;
});

describe('viva mode', () => {
  const t = topics.find((x) =>
    x.sections.flatMap((s) => s.bullets.flatMap((b) => b.ids)).some((id) => cardByFact.has(id)),
  )!;

  it('asks the topic’s card questions, with the answer kept for after', () => {
    const qs = vivaQuestions(t.slug)!;
    expect(qs.length).toBeGreaterThan(0);
    expect(qs.length).toBeLessThanOrEqual(5);
    for (const q of qs) {
      expect(q.question).toBe(cardByFact.get(q.factId)!.front);
      expect(q.answer).toBe(cardByFact.get(q.factId)!.back);
    }
    expect(vivaQuestions('no-such-topic')).toBeNull();
  });

  it('marks an oral answer against the fact and suggests a grade', async () => {
    const q = vivaQuestions(t.slug)![0];
    fetchMock.mockImplementation(async () => deltas(`**Mark:** Partly\n**Model answer:** see [${q.factId}].`));
    const r = await run(markViva(uid, q.factId, 'Something close'));
    expect(r.grade).toBe('partial');
    expect(r.cites.map((c) => c.id)).toEqual([q.factId]);
    const prompt = JSON.parse(fetchMock.mock.calls[0][1].body).messages.at(-1).content;
    expect(prompt).toContain(q.question);
    expect(prompt).toContain(`[${q.factId}]`);
  });

  it('marks the missed facts as weak spots', () => {
    const qs = vivaQuestions(t.slug)!;
    expect(vivaFinish(uid, [qs[0].factId, 'F-NOPE-999'])).toBe(1);
    expect(
      db
        .prepare("SELECT COUNT(*) n FROM marks WHERE user_id = ? AND kind = 'weak' AND item_id = ?")
        .get(uid, qs[0].factId),
    ).toEqual({ n: 1 });
  });
});

describe('pre-generating shared answers', () => {
  it('looks up explanation context without scanning the corpus for each answer', () => {
    const fact = facts.find((f) => f.topics.length > 1) ?? facts[0];
    const topicFacts = facts.filter((f) => f !== fact && f.topics.some((slug) => fact.topics.includes(slug)));
    const pageFacts = facts.filter((f) => f !== fact && f.file === fact.file && f.unit === fact.unit);
    const expected = [fact, ...[...new Set([...topicFacts, ...pageFacts])].slice(0, 10)];
    const scan = vi.spyOn(facts, 'filter');
    try {
      expect(explainPrompt(fact).provided).toEqual(expected);
      expect(scan).not.toHaveBeenCalled();
    } finally {
      scan.mockRestore();
    }
  });

  it('lists missing answers without rebuilding prompts for an empty cache', () => {
    const prepare = vi.spyOn(db, 'prepare');
    try {
      expect(prewarmTargets(['explain'])).toHaveLength(facts.length);
      expect(prepare.mock.calls.filter(([sql]) => sql === 'SELECT body FROM ai_cache WHERE key = ?').length).toBe(0);
    } finally {
      prepare.mockRestore();
    }
  });

  it('makes missing topic aids without using anyone’s daily requests, and skips what exists', async () => {
    vi.stubEnv('AI_DAILY_CAP', '0'); // nobody has requests left
    const before = prewarmTargets(['aid']).length;
    expect(before).toBeGreaterThan(2);
    fetchMock.mockImplementation(async () => deltas('- A recap point [F-M-001].'));
    await runPrewarm(admin, { kinds: ['aid'], limit: 2, now: true });
    expect(prewarmStatus()).toMatchObject({ running: false, done: 2, failed: 0 });
    expect(prewarmTargets(['aid']).length).toBe(before - 2);
    const first = topics.find((x) => cachedAid(x.slug, 'recap'));
    expect(first && topicBySlug.has(first.slug)).toBe(true);
  });
});
