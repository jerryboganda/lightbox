import { db } from '../db';
import { text } from '../../lib/text';
import { factById, mcqs, topicBySlug, type Fact } from '../../lib/data';
import { type Checks, type Grounded } from '../../lib/grounding';
import { mcqTopics } from '../analytics';
import { AiError, cacheKey, callModel, type Chunk, type Cite, type Msg, type Quota } from './core';
import { RULES, factLine, judge, outcome, pastStems, topicFacts } from './grounding';

// ---- topic aids: a recap, memory hooks and exam angles per topic, made once and shared with the class ----
export type AidKind = 'recap' | 'mnemonic' | 'examined';
export const AIDS: Record<AidKind, { label: string; ask: string }> = {
  recap: {
    label: '60-second recap',
    ask: `A 60-second recap of this topic for last-minute revision, under 170 words:
- 5 to 7 "- " bullets with the most examinable points, each citing ids in square brackets.
Then **One-liner:** a single sentence that sums the topic up.`,
  },
  mnemonic: {
    label: 'Memory hooks',
    ask: `Up to 4 memory hooks for the facts in this topic that are hardest to remember, under 150 words.
Each as a "- " bullet: **the hook** (a mnemonic, picture or contrast), then what it encodes, citing ids in square brackets.
Only encode facts given above; do not invent a mnemonic for anything they do not say.`,
  },
  examined: {
    label: 'How it is examined',
    ask: `How this topic is likely to be examined in FCPS-II, under 180 words, in exactly this shape:
**MCQ angles:** 2 to 4 "- " bullets on what a stem would test and the trap in it, citing ids.
**TOACS:** 1 to 3 "- " bullets on what an image station would show and the answer expected, citing ids.
**Common traps:** 1 or 2 "- " bullets.
Do not claim any past paper that is not listed above, or how often anything was asked.`,
  },
};
export const isAidKind = (k: unknown): k is AidKind => typeof k === 'string' && Object.hasOwn(AIDS, k);

export function aidPrompt(slug: string, kind: AidKind) {
  const t = topicBySlug.get(slug);
  if (!t) throw new AiError(404, 'Topic not found.');
  const fs = topicFacts(t).slice(0, 30);
  if (!fs.length) throw new AiError(400, 'This topic has no facts yet.');
  const asked =
    kind === 'examined' ? pastStems(mcqs.filter((m) => mcqTopics.get(m.qid)?.includes(slug)).map((m) => m.qid)) : '';
  const messages: Msg[] = [
    { role: 'system', content: RULES },
    {
      role: 'user',
      content:
        `Lightbox topic: ${t.title}${t.oneLiner ? ` (${t.oneLiner})` : ''}\nIts facts:\n${fs.map(factLine).join('\n')}\n\n` +
        `These ${fs.length} facts are all the notes have on this topic: use only them, and keep the aid short when they are few.\n` +
        (asked
          ? `Past-paper questions on this topic (real; base the MCQ angles on them and name them by id):\n${asked}\n`
          : '') +
        `\n${AIDS[kind].ask}`,
    },
  ];
  return { messages, provided: fs };
}

/** An aid someone already made, read without a request so the reader can show it straight away. */
export function cachedAid(
  slug: string,
  kind: AidKind,
): { text: string; cites: Cite[]; grounded: Grounded; checks: Checks } | null {
  try {
    const p = aidPrompt(slug, kind);
    const hit = db.prepare('SELECT body FROM ai_cache WHERE key = ?').get(cacheKey('aid', p.messages)) as
      { body: string } | undefined;
    return hit ? { text: hit.body, ...judge(hit.body, p.provided) } : null;
  } catch {
    return null;
  }
}

export async function* topicAid(
  uid: number,
  slug: string,
  kind: AidKind,
  fresh = false,
  signal?: AbortSignal,
): AsyncGenerator<
  Chunk,
  { cites: Cite[]; cached: boolean; quota: Quota; grounded: Grounded; checks: Checks; cut?: boolean }
> {
  const p = aidPrompt(slug, kind);
  const r = yield* callModel({
    kind: 'aid',
    userId: uid,
    session: `lightbox-u${uid}-aid`,
    messages: p.messages,
    stream: true,
    maxTokens: 1600,
    temperature: 0.3,
    fresh,
    signal,
  });
  return { cached: r.cached, ...outcome(r), ...judge(r.text, p.provided, r.event) };
}

// ---- TOACS coach: compares a student's private answer with the station's facts and suggests a grade ----
export type CoachGrade = 'got' | 'partial' | 'missed';
export const COACH_TEXT = 1500;
const GRADE_WORD = /\b(not (?:got|yet)|got it|got|partly|partial(?:ly)?|missed)\b/i;
/** The first grade word on the "Suggested grade:" line, so "Got it, nothing important missed" reads as Got it. */
export const coachGrade = (answer: string, label = 'suggested grade'): CoachGrade | null => {
  const line = answer.match(new RegExp(`${label}:?\\**\\s*:?\\s*([^\\n]*)`, 'i'))?.[1] ?? '';
  const word = line.match(GRADE_WORD)?.[1].toLowerCase();
  if (!word) return null;
  return word.startsWith('part') ? 'partial' : word === 'missed' || word.startsWith('not') ? 'missed' : 'got';
};

export async function* coachAnswer(
  uid: number,
  station: { caption: string; facts: { id: string }[] },
  answer: unknown,
  signal?: AbortSignal,
): AsyncGenerator<
  Chunk,
  { cites: Cite[]; quota: Quota; grounded: Grounded; checks: Checks; grade: CoachGrade | null; cut?: boolean }
> {
  const a = text(answer, COACH_TEXT);
  if (!a || a.length < 3) throw new AiError(400, `Write your answer first (up to ${COACH_TEXT} characters).`);
  const fs = station.facts
    .map((f) => factById.get(f.id))
    .filter((f): f is Fact => !!f)
    .slice(0, 12);
  if (!fs.length && !station.caption.trim())
    throw new AiError(400, 'This station has nothing to check your answer against.');
  // Stations without Lightbox facts are marked against the caption alone.
  const basis = fs.length
    ? `Facts for this image:\n${fs.map(factLine).join('\n')}`
    : 'There are no Lightbox facts for this image yet: mark against the caption alone and cite nothing.';
  const messages: Msg[] = [
    {
      role: 'system',
      content:
        RULES +
        `\nYou are marking a TOACS image station. Judge the answer only against the ${fs.length ? 'facts given' : 'station caption'}; be fair to wording that means the same thing.`,
    },
    {
      role: 'user',
      content:
        `Station caption: ${station.caption}\n${basis}\n\nThe candidate wrote:\n"""${a}"""\n\n` +
        `Mark it in under 140 words, in exactly this shape:
**Suggested grade:** Got it, Partly or Missed.
**You got:** what they said that matches the facts, citing ids, or "Nothing yet."
**You missed:** the key points from the facts they left out or got wrong, citing ids, or "Nothing important."
**Tip:** one short line on how to answer this kind of station.`,
    },
  ];
  const r = yield* callModel({
    kind: 'coach',
    userId: uid,
    session: `lightbox-u${uid}-coach`,
    messages,
    stream: true,
    maxTokens: 1400,
    temperature: 0.1,
    signal,
  });
  return { ...outcome(r), ...judge(r.text, fs, r.event), grade: coachGrade(r.text) };
}
