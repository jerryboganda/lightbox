import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { explainMistake, mcqPageFacts, retrieve, type Chunk } from '../../src/server/ai';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import { mcqById, mcqs } from '../../src/lib/data';

// "Why B, not C?" is told the verdict and the evidence, so it never defends a disputed key as simply right.
let fetchMock = vi.fn();
let uid = 0;
beforeAll(async () => {
  await createUser(null, 'mistake-a', 'mistake-a', 'member', 'test-pass-123');
  uid = (db.prepare("SELECT id FROM users WHERE username = 'mistake-a'").get() as { id: number }).id;
});
beforeEach(() => {
  const chunk = JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] });
  const headers = { 'content-type': 'text/event-stream' };
  fetchMock = vi.fn(async () => new Response(`data: ${chunk}\n\ndata: [DONE]\n\n`, { headers }));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('OPENCODE_API_KEY', 'test-key');
  for (const k of ['AI_MODEL', 'AI_BASE_URL', 'AI_FALLBACK', 'AI_FALLBACK_MODEL', 'AI_DAILY_CAP']) vi.stubEnv(k, '');
  db.exec('DELETE FROM ai_usage; DELETE FROM ai_cache;');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function prompt(qid: string, choice: string) {
  const g: AsyncGenerator<Chunk, unknown> = explainMistake(uid, qid, choice);
  while (!(await g.next()).done);
  const { messages } = JSON.parse(fetchMock.mock.calls.at(-1)![1].body) as { messages: { content: string }[] };
  return messages.at(-1)!.content;
}

describe('mistake explanation', () => {
  it('weighs a disputed key against the evidence and says what to write', async () => {
    const m = mcqById.get('FEB2025-Q14')!;
    const p = await prompt(m.qid, 'C');
    expect(p).toContain('DISPUTED');
    expect(p).toMatch(/without seeing the key: C\) Anechoic rim/i);
    expect(p).toContain(m.note);
    expect(p).toContain('pubmed.ncbi.nlm.nih.gov/19006776');
    for (const head of ['**Printed key:**', '**What the evidence supports:**', '**What to write in the exam:**'])
      expect(p).toContain(head);
    expect(p).not.toContain(`**Why ${m.key} is right:**`);
  });

  it('gives a checked key the verdict, the blind answer and the sources', async () => {
    const p = await prompt('FEB2025-Q12', 'C');
    expect(p).toContain('KEY CORRECT');
    expect(p).toMatch(/without seeing the key: C\) Dermoid/i);
    expect(p).toContain('radiopaedia.org/articles/hematocolpos');
    expect(p).toContain('**Why A is right:**');
    expect(p).not.toContain('**Printed key:**');
  });

  it('retrieves facts about the option the student chose, too', async () => {
    // The first wrong option whose own facts would not be found from the page, the stem and the key.
    const found = mcqs
      .filter((m) => m.key && Object.keys(m.options).length >= 2)
      .flatMap((m) =>
        Object.keys(m.options)
          .filter((c) => c !== m.key)
          .map((choice) => {
            const had = new Set([...mcqPageFacts(m), ...retrieve(`${m.stem} ${m.options[m.key]}`, 6)]);
            return { m, choice, extra: retrieve(m.options[choice], 3).find((f) => !had.has(f)) };
          }),
      )
      .find((x) => x.extra)!;
    expect(found).toBeTruthy();
    expect(await prompt(found.m.qid, found.choice)).toContain(`[${found.extra!.id}]`);
  });
});
