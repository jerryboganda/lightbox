import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AI, callModel, coachGrade, explainFact, quota, sse, type Chunk } from '../../src/server/ai';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import { streamAi } from '../../src/components/islands/AiText';
import { facts } from '../../src/lib/data';

// Waiting for the AI honestly: no charge for answers nobody saw, no cut-off answers shared, one request per item.
const enc = new TextEncoder();
const sseBody = (chunks: string[]) =>
  new Response(
    new ReadableStream({
      start(c) {
        for (const x of chunks) c.enqueue(enc.encode(x));
        c.close();
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
const delta = (content: string, finish: string | null = null) =>
  `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: finish }] })}\n\n`;
const answer = (text: string, finish = 'stop') => sseBody([delta(text, finish), 'data: [DONE]\n\n']);
async function run<R>(g: AsyncGenerator<Chunk, R>) {
  const statuses: object[] = [];
  let text = '',
    r = await g.next();
  while (!r.done) {
    if (typeof r.value === 'string') text += r.value;
    else statuses.push(r.value);
    r = await g.next();
  }
  return { text, statuses, result: r.value };
}
const call = (userId: number, o: Partial<Parameters<typeof callModel>[0]> = {}) =>
  callModel({
    kind: 'tutor',
    userId,
    session: 'test',
    messages: [{ role: 'user', content: 'hi' }],
    stream: true,
    ...o,
  });

let fetchMock = vi.fn();
const ids: number[] = [];
beforeAll(async () => {
  for (const u of ['wait-a', 'wait-b', 'wait-c', 'wait-d']) {
    await createUser(null, u, u, 'member', 'test-pass-123');
    ids.push((db.prepare('SELECT id FROM users WHERE username = ?').get(u) as { id: number }).id);
  }
});
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('OPENCODE_API_KEY', 'test-key');
  for (const k of ['AI_MODEL', 'AI_BASE_URL', 'AI_FALLBACK', 'AI_FALLBACK_MODEL', 'AI_DAILY_CAP']) vi.stubEnv(k, '');
  db.exec('DELETE FROM ai_usage; DELETE FROM ai_cache;');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  AI.queueMs = 8_000;
});

/** A fetch that answers when the test says so, and rejects if its request is aborted first. */
function gated() {
  const gates: ((r: Response) => void)[] = [];
  fetchMock.mockImplementation(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        gates.push(resolve);
        init.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
      }),
  );
  return gates;
}

describe('quota', () => {
  it('refunds a request closed before the first word', async () => {
    gated();
    const ac = new AbortController();
    const pending = run(call(ids[0], { signal: ac.signal }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(quota(ids[0]).used).toBe(1);
    ac.abort();
    await expect(pending).rejects.toThrow(/abort/i);
    expect(quota(ids[0]).used).toBe(0);
  });

  it('tells the daily limit apart from a busy server', async () => {
    vi.stubEnv('AI_DAILY_CAP', '1');
    fetchMock.mockImplementation(async () => answer('ok'));
    await run(call(ids[0]));
    await expect(run(call(ids[0]))).rejects.toMatchObject({ status: 429, code: 'cap' });
    AI.queueMs = 30;
    vi.stubEnv('AI_DAILY_CAP', '30');
    const gates = gated();
    const busy = [run(call(ids[1])), run(call(ids[2]))];
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    await expect(run(call(ids[1]))).rejects.toMatchObject({ code: 'self' });
    await expect(run(call(ids[3]))).rejects.toMatchObject({ code: 'busy' });
    gates.forEach((g) => g(answer('ok')));
    await Promise.all(busy);
  });

  it('reports the place in the queue while waiting', async () => {
    const gates = gated();
    const first = [run(call(ids[0])), run(call(ids[1]))];
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    const third = run(call(ids[2]));
    await new Promise((r) => setTimeout(r, 10));
    gates[0](answer('a'));
    await vi.waitFor(() => expect(gates).toHaveLength(3));
    gates[1](answer('b'));
    gates[2](answer('c'));
    await Promise.all(first);
    expect((await third).statuses[0]).toEqual({ queue: 1 });
  });
});

describe('cut-off answers', () => {
  const fact = facts[0].id;

  it('are never cached, whether the model ran out of room or the stream broke off', async () => {
    for (const cut of [() => answer('Half an', 'length'), () => sseBody([delta('Half an')])]) {
      db.exec('DELETE FROM ai_cache;');
      fetchMock.mockReset();
      fetchMock.mockImplementation(async () => cut());
      expect((await run(explainFact(ids[0], fact))).result).toMatchObject({ cut: true });
      await run(explainFact(ids[1], fact));
      expect(fetchMock).toHaveBeenCalledTimes(2);
    }
  });

  it('are cached when complete', async () => {
    fetchMock.mockImplementation(async () => answer('Whole answer'));
    expect((await run(explainFact(ids[0], fact))).result.cut).toBeUndefined();
    expect((await run(explainFact(ids[1], fact))).result.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('the same item opened at once', () => {
  const fact = facts[1].id;

  it('shares one request; the second student waits and is not charged', async () => {
    const gates = gated();
    const a = run(explainFact(ids[0], fact));
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    const b = run(explainFact(ids[1], fact));
    await new Promise((r) => setTimeout(r, 10));
    gates[0](answer('Shared answer'));
    const [ra, rb] = await Promise.all([a, b]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(rb).toMatchObject({ text: 'Shared answer', statuses: [{ shared: true }], result: { cached: true } });
    expect(ra.text).toBe('Shared answer');
    expect(quota(ids[1]).used).toBe(0);
  });

  it('lets the second student ask if the first request fails or is closed', async () => {
    const gates = gated();
    const ac = new AbortController();
    const a = run(explainFact(ids[0], fact, false, ac.signal));
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    const b = run(explainFact(ids[1], fact));
    await new Promise((r) => setTimeout(r, 10));
    ac.abort();
    await expect(a).rejects.toThrow(/abort/i);
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    gates[1](answer('Mine'));
    expect((await b).text).toBe('Mine');
    expect(quota(ids[0]).used).toBe(0);
  });
});

describe('event stream', () => {
  it('keeps the connection open with comments, not empty answer chunks', async () => {
    vi.useFakeTimers();
    try {
      let release = () => {};
      async function* slow(): AsyncGenerator<Chunk, object> {
        yield { queue: 2 };
        await new Promise<void>((r) => (release = r));
        yield 'text';
        return {};
      }
      const res = await sse(slow(), new AbortController());
      const body = res.text();
      await vi.advanceTimersByTimeAsync(17_000);
      release();
      const out = await body;
      expect(out).toContain('data: {"queue":2}');
      expect(out).toContain(': ping');
      expect(out).not.toContain('data: {"d":""}');
    } finally {
      vi.useRealTimers();
    }
  });

  it('is read by the browser without empty updates', async () => {
    fetchMock.mockResolvedValue(
      sseBody([
        ': ping\n\n',
        'data: {"queue":1}\n\n',
        'data: {"d":""}\n\n',
        'data: {"d":"Hi"}\n\n',
        'data: {"done":true}\n\n',
      ]),
    );
    const deltas: string[] = [],
      statuses: object[] = [];
    const r = await streamAi(
      '/x',
      {},
      (d) => deltas.push(d),
      undefined,
      (s) => statuses.push(s),
    );
    expect(deltas).toEqual(['Hi']);
    expect(statuses).toEqual([{ queue: 1 }]);
    expect(r.done).toBeTruthy();
  });
});

describe('coach grade', () => {
  it('takes the first grade word on the line', () => {
    expect(coachGrade('**Suggested grade:** Got it. Nothing important missed.')).toBe('got');
    expect(coachGrade('Suggested grade: Partly, you got the sign but missed the cause')).toBe('partial');
    expect(coachGrade('Suggested grade: Missed. You got nothing yet.')).toBe('missed');
    expect(coachGrade('Suggested grade: Not got it yet')).toBe('missed');
  });
});
