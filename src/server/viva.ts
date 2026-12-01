// Viva mode: one oral-exam question at a time from a topic's flashcards. The student answers in their own words,
// can ask the AI to mark it against the fact, and always gives the grade themselves. Missed facts become weak spots.
import { db, now } from './db';
import { cardByFact, factById, topicBySlug } from '../lib/data';
import { text } from '../lib/text';
import { topicFacts } from './analytics';
import {
  AiError,
  callModel,
  coachGrade,
  factLine,
  judge,
  RULES,
  type Chunk,
  type Cite,
  type CoachGrade,
  type Quota,
} from './ai';
import type { Checks, Grounded } from '../lib/grounding';

export const VIVA = { questions: 5, answer: 1500 };

export interface VivaQuestion {
  factId: string;
  question: string;
  answer: string;
}

/** Up to five questions from the topic's cards, in a new order each time. Null for an unknown topic. */
export function vivaQuestions(slug: string): VivaQuestion[] | null {
  if (!topicBySlug.has(slug)) return null;
  const ids = (topicFacts.get(slug) ?? []).filter((id) => cardByFact.has(id));
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids.slice(0, VIVA.questions).map((id) => {
    const c = cardByFact.get(id)!;
    return { factId: id, question: c.front, answer: c.back };
  });
}

/** Marks a spoken-style answer against the card and its fact, the way a viva examiner would. */
export async function* markViva(
  uid: number,
  factId: unknown,
  answer: unknown,
  signal?: AbortSignal,
): AsyncGenerator<
  Chunk,
  { cites: Cite[]; quota: Quota; grounded: Grounded; checks: Checks; grade: CoachGrade | null; cut?: boolean }
> {
  const f = typeof factId === 'string' ? factById.get(factId) : undefined,
    c = f && cardByFact.get(f.id);
  if (!f || !c) throw new AiError(404, 'Question not found.');
  const a = text(answer, VIVA.answer);
  if (!a || a.length < 2) throw new AiError(400, `Write your answer first (up to ${VIVA.answer} characters).`);
  const r = yield* callModel({
    kind: 'viva',
    userId: uid,
    session: `lightbox-u${uid}-viva`,
    stream: true,
    maxTokens: 1000,
    temperature: 0.1,
    signal,
    messages: [
      {
        role: 'system',
        content:
          RULES +
          '\nYou are an FCPS-II viva examiner. Judge the answer only against the card and fact given; be fair to wording that means the same thing.',
      },
      {
        role: 'user',
        content:
          `Question: ${c.front}\nExpected answer (card): ${c.back}\nFact:\n${factLine(f)}\n\nThe candidate said:\n"""${a}"""\n\n` +
          `Mark it in under 90 words, in exactly this shape:
**Mark:** Got it, Partly or Missed.
**Model answer:** one or two sentences, citing [${f.id}].
**Missing:** what they left out or got wrong, or "Nothing important."`,
      },
    ],
  });
  return {
    quota: r.quota,
    ...(r.cut && { cut: true }),
    ...judge(r.text, [f], r.event),
    grade: coachGrade(r.text, 'mark'),
  };
}

/** The facts the student missed become weak spots (for drills and the high-yield sheet). Returns how many were new. */
export function vivaFinish(uid: number, missed: unknown): number {
  if (!Array.isArray(missed)) return 0;
  const add = db.prepare(
    "INSERT OR IGNORE INTO marks (user_id, item_type, item_id, kind, created_at) VALUES (?, 'fact', ?, 'weak', ?)",
  );
  let n = 0;
  for (const id of missed.slice(0, VIVA.questions))
    if (typeof id === 'string' && factById.has(id)) n += add.run(uid, id, now()).changes;
  return n;
}
