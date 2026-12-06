import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import {
  AI,
  type Chunk,
  cachedHook,
  citeIds,
  callModel,
  coachAnswer,
  createChat,
  explainFact,
  saveAnswerToNotes,
  setFeedback,
  topicAid,
  topicFacts,
  tutorReply,
} from '../../src/server/ai';
import { answerChecks, grounding } from '../../src/lib/grounding';
import { facts, mcqs, topicBySlug, topics } from '../../src/lib/data';
import { mcqTopics } from '../../src/server/analytics';

// Wave 4: answers are honest about their sources, the effort fits the feature, the tutor knows the learner, and
// shared answers the class marks down are made again.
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
  let text = '',
    r = await g.next();
  while (!r.done) {
    if (typeof r.value === 'string') text += r.value;
    r = await g.next();
  }
  return { text, result: r.value };
}
const body = (i = 0) => JSON.parse(fetchMock.mock.calls[i][1].body);

let fetchMock = vi.fn();
const ids: Record<string, number> = {};
beforeAll(async () => {
  for (const u of ['tr-a', 'tr-b', 'tr-c', 'tr-d']) {
    await createUser(null, u, u, 'member', 'test-pass-123');
    ids[u] = (db.prepare('SELECT id FROM users WHERE username = ?').get(u) as { id: number }).id;
  }
});
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('OPENCODE_API_KEY', 'test-key');
  for (const k of ['AI_MODEL', 'AI_BASE_URL', 'AI_FALLBACK', 'AI_FALLBACK_MODEL', 'AI_DAILY_CAP']) vi.stubEnv(k, '');
  db.exec('DELETE FROM ai_usage; DELETE FROM ai_cache; DELETE FROM ai_feedback;');
  AI.retryMs = 0;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  AI.retryMs = 1500;
});

describe('honest grounding', () => {
  it('is grounded only when every cited id is real and was given', () => {
    expect(grounding('Yes [F-M-001].', 1)).toBe('grounded');
    expect(grounding('Yes [F-M-001] and [F-ZZZ-999].', 1, 1)).toBe('unsourced');
    // ids pass 999 once a system has that many facts
    expect(citeIds('See [F-M-3055] and F-M-001.', ['F-M-3055', 'F-M-001'])).toEqual(['F-M-3055', 'F-M-001']);
  });

  it('flags sentences with no citation and numbers in no supplied fact', () => {
    const c = answerChecks(
      '- The lobe collapses toward the hilum in most adults [F-M-001].\n- It happens in about 45% of all patients seen.\n- Short.',
      ['The right middle lobe collapses; 30% of cases.'],
    );
    expect(c.uncited).toBe(1);
    expect(c.numbers).toEqual(['45']);
  });
});

describe('effort and retries', () => {
  it('sets the reasoning effort per feature unless the server sets one', async () => {
    fetchMock.mockImplementation(async () => deltas('Fine [F-M-001].'));
    await run(
      callModel({
        kind: 'coach',
        userId: ids['tr-a'],
        session: 's',
        stream: true,
        messages: [{ role: 'user', content: 'x' }],
      }),
    );
    expect(body().reasoning_effort).toBe('low');
    await run(
      callModel({
        kind: 'tutor',
        userId: ids['tr-a'],
        session: 's',
        stream: true,
        messages: [{ role: 'user', content: 'y' }],
      }),
    );
    expect(body(1).reasoning_effort).toBe('high');
    vi.stubEnv('AI_REASONING', 'max');
    await run(
      callModel({
        kind: 'coach',
        userId: ids['tr-a'],
        session: 's',
        stream: true,
        messages: [{ role: 'user', content: 'z' }],
      }),
    );
    expect(body(2).reasoning_effort).toBe('max');
  });

  it('tries once more when the gateway is busy or down', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockImplementation(async () => deltas('Back.'));
    const { text } = await run(
      callModel({
        kind: 'tutor',
        userId: ids['tr-a'],
        session: 's',
        stream: true,
        messages: [{ role: 'user', content: 'q' }],
      }),
    );
    expect(text).toBe('Back.');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('a tutor that knows the learner', () => {
  it('tells the model about the student and sends only the relevant facts', async () => {
    const u = ids['tr-b'];
    db.prepare(
      "INSERT INTO goals (user_id, cards, mcqs, minutes, exam_date, updated_at) VALUES (?, 1, 1, 1, '2099-01-01', 0)",
    ).run(u);
    const { id } = createChat(u, 'Learner', null) as { id: number };
    fetchMock.mockImplementation(async () => deltas('Right middle lobe [F-M-001].'));
    await run(tutorReply(u, id, { text: 'What does right middle lobe collapse look like on the lateral view?' }));
    const msgs = body().messages;
    expect(msgs[0].content).toMatch(/About the student[^\n]*exam in \d+ days/);
    const sent = msgs.at(-1).content.match(/^\[F-[A-Z]+-\d{3,}[a-z]?\]/gm) ?? [];
    expect(sent.length).toBeGreaterThanOrEqual(3);
    expect(sent.length).toBeLessThanOrEqual(6);
    // A new question still carries what the last answer cited.
    await run(
      tutorReply(u, id, { text: 'Which signs separate a lower lobe collapse from an effusion on a frontal film?' }),
    );
    expect(body(1).messages.at(-1).content).toContain('[F-M-001]');
  });
});

describe('prompts sized to the notes', () => {
  it('feeds How it is examined the topic’s real past-paper stems', async () => {
    const t = topics.find((x) => mcqs.some((m) => mcqTopics.get(m.qid)?.includes(x.slug) && m.stem.length > 30))!;
    const q = mcqs.find((m) => mcqTopics.get(m.qid)?.includes(t.slug) && m.stem.length > 30)!;
    fetchMock.mockImplementation(async () => deltas('**MCQ angles:** x'));
    await run(topicAid(ids['tr-c'], t.slug, 'examined'));
    const prompt = body().messages.at(-1).content;
    expect(prompt).toContain(q.qid);
    expect(prompt).toContain(`These ${topicFacts(t).slice(0, 30).length} facts are all the notes have`);
  });
});

describe('TOACS coach', () => {
  it('marks a station with no facts against its caption', async () => {
    fetchMock.mockImplementation(async () => deltas('**Suggested grade:** Partly\n**You got:** the sign.'));
    const r = await run(
      coachAnswer(ids['tr-c'], { caption: 'Chest film: right middle lobe collapse', facts: [] }, 'RML collapse'),
    );
    expect(r.result.grade).toBe('partial');
    expect(body().messages.at(-1).content).toContain('Station caption: Chest film: right middle lobe collapse');
  });
});

describe('quality loop', () => {
  const f = facts.find((x) => x.topics.length)!;
  it('makes a shared answer again once the class marks it down twice, and asks why', async () => {
    fetchMock.mockImplementation(async () => deltas('**Memory hook:** Middle lobe hugs the heart [F-M-001].'));
    await run(explainFact(ids['tr-a'], f.id));
    expect(cachedHook(f.id)).toBe('Middle lobe hugs the heart');
    expect(setFeedback(ids['tr-a'], 'explain', f.id, -1, 'wrong')).toBeNull();
    expect(db.prepare('SELECT reason FROM ai_feedback WHERE user_id = ?').get(ids['tr-a'])).toEqual({
      reason: 'wrong',
    });
    expect(cachedHook(f.id)).not.toBeNull(); // one vote down is not enough
    setFeedback(ids['tr-b'], 'explain', f.id, -1, 'unclear');
    expect(cachedHook(f.id)).toBeNull(); // net -2: the next reader gets a new answer
    // Votes on the old answer do not count against the new one.
    fetchMock.mockImplementation(async () => deltas('**Memory hook:** A new hook [F-M-001].'));
    await run(explainFact(ids['tr-c'], f.id));
    expect(cachedHook(f.id)).toBe('A new hook');
    setFeedback(ids['tr-d'], 'explain', f.id, -1);
    expect(cachedHook(f.id)).not.toBeNull();
    expect(setFeedback(ids['tr-d'], 'explain', f.id, -1, 'x'.repeat(500))).toMatch(/reason/i);
  });
});

describe('save to my notes', () => {
  it('appends a tutor answer, labelled AI, to the topic or first cited fact', async () => {
    const u = ids['tr-c'];
    const t = topicBySlug.get('defecography')!;
    const tf = topicFacts(t)[0];
    const { id } = createChat(u, undefined, t.slug) as { id: number };
    fetchMock.mockImplementation(async () => deltas(`**Rectocele** first [${tf.id}].`));
    const { result } = await run(tutorReply(u, id, { text: 'What is assessed first?' }));
    expect(saveAnswerToNotes(u, result.id)).toEqual({
      type: 'topic',
      id: t.slug,
      href: `/study/${t.system}/${t.slug}`,
    });
    saveAnswerToNotes(u, result.id);
    const body = (
      db.prepare("SELECT body FROM notes WHERE user_id = ? AND item_type = 'topic'").get(u) as { body: string }
    ).body;
    expect(body).toMatch(/^AI tutor \(not verified\), \d{4}-\d{2}-\d{2}:\nRectocele first \[/);
    expect(body.match(/AI tutor \(not verified\)/g)).toHaveLength(2);
    expect(saveAnswerToNotes(ids['tr-d'], result.id)).toMatchObject({ error: expect.any(String) });
  });
});
