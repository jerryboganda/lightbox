import { db } from '../db';
import { factById, facts, isEditionClash, mcqById, type Fact } from '../../lib/data';
import { isContested } from '../../lib/quiz';
import { type Checks, type Grounded } from '../../lib/grounding';
import { factsForPage } from '../qlinks';
import { RULES, factLine, judge, outcome, pastStems, questionsOnFact, retrieve } from './grounding';
import { AiError, cacheKey, callModel, type Chunk, type Cite, type Msg, type Quota } from './core';

// ---- explain this fact ----
const factOrder = new Map(facts.map((f, i) => [f, i]));
const factsByTopic = new Map<string, Fact[]>();
for (const f of facts)
  for (const topic of new Set(f.topics)) {
    const group = factsByTopic.get(topic) ?? [];
    if (!factsByTopic.has(topic)) factsByTopic.set(topic, group);
    group.push(f);
  }

export function explainPrompt(f: Fact) {
  const limit = 10;
  const related = f.topics.flatMap((topic) => factsByTopic.get(topic)?.slice(0, limit + 1) ?? []);
  related.sort((a, b) => factOrder.get(a)! - factOrder.get(b)!);
  const near = [...related, ...factsForPage(f.file, f.unit).filter((x) => x.file === f.file)];
  const rel = [...new Set(near)].filter((x) => x !== f).slice(0, limit);
  const asked = pastStems(questionsOnFact(f.id));
  const messages: Msg[] = [
    { role: 'system', content: RULES },
    {
      role: 'user',
      content:
        `Fact to explain:\n${factLine(f)}\n\nOther Lightbox facts from the same topic or page:\n${rel.map(factLine).join('\n') || '(none)'}\n\n` +
        (asked ? `Past-paper questions on this fact:\n${asked}\n\n` : '') +
        `Explain fact [${f.id}] to a candidate revising for the exam, in under 160 words, in exactly this shape:
**Why it matters:** one or two sentences.
**How it is examined:** one or two sentences on how MCQs or TOACS stations test it${asked ? ', using the past-paper questions above' : ''}.
**Memory hook:** one short mnemonic or picture to remember it.
**Related:** up to three ids of the other facts above worth revising with it, each in square brackets, or "none".`,
    },
  ];
  return { messages, provided: [f, ...rel] };
}

export async function* explainFact(
  uid: number,
  factId: string,
  fresh = false,
  signal?: AbortSignal,
): AsyncGenerator<
  Chunk,
  { cites: Cite[]; cached: boolean; quota: Quota; grounded: Grounded; checks: Checks; cut?: boolean }
> {
  const f = factById.get(factId);
  if (!f) throw new AiError(404, 'Fact not found.');
  const { messages, provided } = explainPrompt(f);
  // Thinking tokens share max_tokens on the Go gateway, so the ceilings leave room for the reasoning pass.
  const r = yield* callModel({
    kind: 'explain',
    userId: uid,
    session: `lightbox-u${uid}-explain`,
    messages,
    stream: true,
    maxTokens: 1400,
    temperature: 0.2,
    fresh,
    signal,
  });
  return { cached: r.cached, ...outcome(r), ...judge(r.text, provided, r.event) };
}

/** The memory hook from the shared explanation of a fact, if someone already made it; never makes a request. */
export function cachedHook(factId: string): string | null {
  const f = factById.get(factId);
  if (!f) return null;
  const hit = db
    .prepare('SELECT body FROM ai_cache WHERE key = ?')
    .get(cacheKey('explain', explainPrompt(f).messages)) as { body: string } | undefined;
  const line = hit?.body.match(/\*\*Memory hook:\*\*\s*([^\n]+)/)?.[1];
  return line
    ? line
        .replace(ID_CITE, '')
        .replace(/\*\*/g, '')
        .replace(/\s+([.,;])/g, '$1')
        .trim()
        .replace(/[.\s]+$/, '')
    : null;
}
const ID_CITE = /\s*\[F-[A-Z]+-\d{3,}[a-z]?(?:\s*,\s*F-[A-Z]+-\d{3,}[a-z]?)*\]/g;

// ---- dispute summaries: only the item's recorded fields ----
const lines = (rows: [string, string | undefined][]) =>
  rows
    .filter(([, v]) => v && v.trim())
    .map(([k, v]) => `${k}: ${v!.trim()}`)
    .join('\n');
export function disputeRecord(type: unknown, id: unknown): string | null {
  if (typeof id !== 'string') return null;
  if (type === 'mcq') {
    const m = mcqById.get(id);
    if (!m || !isContested(m.verdict)) return null;
    return lines([
      ['Question', m.stem],
      [
        'Options',
        Object.entries(m.options)
          .map(([k, v]) => `${k}) ${v}`)
          .join('; '),
      ],
      ['Answer key in the paper', m.key],
      ['Key evidence', m.keyEvidence],
      ['Lightbox blind answer', m.myAnswer && `${m.myAnswer}${m.confidence ? ` (${m.confidence} confidence)` : ''}`],
      ['Reason for the blind answer', m.reason],
      ['Verdict', m.verdict],
      ['Evidence', m.evidence],
      ['Reviewer note', m.note],
    ]);
  }
  if (type === 'fact') {
    const f = factById.get(id);
    if (!f || !(f.status === 'disputed' || f.paperDiffers || isEditionClash(f))) return null;
    return lines([
      ['Fact', f.fact],
      ['Status', f.status],
      ['Source text', f.sourceText],
      ['Reviewer note', f.note],
      ['The paper printed', f.paperDiffers],
      ['Edition', f.edition],
    ]);
  }
  return null;
}
const DISPUTE = `You summarise a disputed exam item for FCPS-II radiology candidates.
Use ONLY the record you are given. Do not add outside knowledge, numbers, guidelines or references that are not in it.
In under 150 words, in exactly this shape:
**Side 1:** one position and what in the record supports it.
**Side 2:** the other position and what in the record supports it.
**Why it is unresolved:** one or two sentences.
**For the exam:** only what the record itself advises; if it advises nothing, write "The record gives no advice."
Plain text only, no headings or links.`;

export async function* summariseDispute(
  uid: number,
  type: unknown,
  id: unknown,
  signal?: AbortSignal,
): AsyncGenerator<Chunk, { cached: boolean; quota: Quota; cut?: boolean }> {
  const record = disputeRecord(type, id);
  if (!record) throw new AiError(404, 'That item has no recorded dispute.');
  const r = yield* callModel({
    kind: 'dispute',
    userId: uid,
    session: `lightbox-u${uid}-dispute`,
    stream: true,
    maxTokens: 1200,
    temperature: 0.1,
    signal,
    messages: [
      { role: 'system', content: DISPUTE },
      { role: 'user', content: `Record:\n${record}` },
    ],
  });
  return { cached: r.cached, ...outcome(r) };
}

// ---- explain my mistake: why the key is right and why the chosen option tempts ----
/** Facts from the paper page the question was printed on. */
export const mcqPageFacts = (m: { file: string; unit: number }) => factsForPage(m.file, m.unit);

const VERDICT_MEANING: Record<string, string> = {
  'KEY CORRECT': 'the printed key was checked against the sources',
  DISPUTED: 'the sources do not settle the printed key',
  'KEY WRONG': 'the sources contradict the printed key',
};

export function mistakePrompt(qid: string, choice: string) {
  const m = mcqById.get(qid);
  if (!m || !m.key || !Object.hasOwn(m.options, m.key)) throw new AiError(404, 'That question has no answer key.');
  if (!Object.hasOwn(m.options, choice) || choice === m.key)
    throw new AiError(400, 'Pick the option you chose, not the key.');
  // The page's facts, then facts about the chosen option (to explain the trap) and about the key.
  const near = [
    ...new Set([
      ...mcqPageFacts(m).slice(0, 10),
      ...retrieve(m.options[choice], 3),
      ...retrieve(`${m.stem} ${m.options[m.key]}`, 6),
    ]),
  ].slice(0, 16);
  const option = (l: string) => (Object.hasOwn(m.options, l) ? `${l}) ${m.options[l]}` : l);
  const record = lines([
    ['Question', m.stem],
    [
      'Options',
      Object.entries(m.options)
        .map(([k, v]) => `${k}) ${v}`)
        .join('; '),
    ],
    ['Printed answer key', option(m.key)],
    ['Answer line in the source', m.keyEvidence],
    ['Student chose', option(choice)],
    ['Review verdict', m.verdict && `${m.verdict} (${VERDICT_MEANING[m.verdict] ?? 'see the note'})`],
    [
      m.notBlind ? `Lightbox's own answer (not blind: ${m.notBlindReason})` : 'Answered without seeing the key',
      m.myAnswer && `${option(m.myAnswer)}${m.confidence ? ` (${m.confidence} confidence)` : ''}. ${m.reason}`,
    ],
    ['Evidence', m.evidence],
    ['Reviewer note', m.note],
  ]);
  const ask = isContested(m.verdict)
    ? `The printed key is ${m.verdict === 'KEY WRONG' ? 'overruled' : 'disputed'}, so do not call it right just because it is printed. A candidate chose ${choice}. In under 170 words, in exactly this shape:
**Printed key:** one sentence on what ${m.key} claims and what supports it.
**What the evidence supports:** one or two sentences on the best-supported answer, using the verdict, evidence, note and facts; say plainly if more than one option is defensible or the question is defective, and where ${choice} stands.
**What to write in the exam:** one line: the letter to choose and why.
Use only the record and the facts, citing facts. If they do not settle a part, say so instead of guessing.`
    : `A candidate chose ${choice} but the key is ${m.key}. In under 150 words, in exactly this shape:
**Why ${m.key} is right:** one or two sentences, citing facts.
**Why ${choice} is tempting:** one sentence on the trap, then why it does not fit this stem.
**Remember:** one short line or mnemonic that separates the two.
Use only the record and the facts. If they do not explain it, say "Not covered in Lightbox notes yet." for that part instead of guessing.`;
  const messages: Msg[] = [
    { role: 'system', content: RULES },
    {
      role: 'user',
      content: `${record}\n\nLightbox facts that may help:\n${near.map(factLine).join('\n') || '(none)'}\n\n${ask}`,
    },
  ];
  return { messages, provided: near };
}

export async function* explainMistake(
  uid: number,
  qid: string,
  choice: string,
  fresh = false,
  signal?: AbortSignal,
): AsyncGenerator<
  Chunk,
  { cites: Cite[]; cached: boolean; quota: Quota; grounded: Grounded; checks: Checks; cut?: boolean }
> {
  const { messages, provided } = mistakePrompt(qid, choice);
  const r = yield* callModel({
    kind: 'mistake',
    userId: uid,
    session: `lightbox-u${uid}-mistake`,
    messages,
    stream: true,
    maxTokens: 1600,
    temperature: 0.2,
    fresh,
    signal,
  });
  return { cached: r.cached, ...outcome(r), ...judge(r.text, provided, r.event) };
}
