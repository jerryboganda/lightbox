import MiniSearch from 'minisearch';
import {
  factById,
  facts,
  isEditionClash,
  mcqById,
  mcqs,
  SYSTEMS,
  topicBySlug,
  type Fact,
  type Topic,
} from '../../lib/data';
import { questionFacts } from '../qlinks';
import { answerChecks, grounding, type Checks } from '../../lib/grounding';
import { expandQuery } from '../../lib/synonyms';
import { AI, markEvent, type CallResult, type Cite } from './core';

// ---- grounding ----
export const STOP = new Set(
  'a an and are as at be by can do does for from has have how i in is it its me of on or the their there these this to was what when where which who why will with you your about explain tell give list'.split(
    ' ',
  ),
);
let index: MiniSearch | undefined;
const searchIndex = () =>
  (index ??= (() => {
    // The note a fact sits under (section heading and bullet wording) often names it the way a student would ask.
    const notes = new Map<string, string[]>();
    for (const t of topicBySlug.values())
      for (const s of t.sections)
        for (const b of s.bullets)
          for (const id of b.ids) {
            const n = notes.get(id) ?? [];
            if (n.length < 4) n.push(`${s.heading} ${b.text}`);
            notes.set(id, n);
          }
    const ms = new MiniSearch({
      fields: ['fact', 'topics', 'kind', 'system', 'notes'],
      processTerm: (t) => {
        const w = t.toLowerCase();
        return STOP.has(w) ? null : w;
      },
      searchOptions: {
        boost: { fact: 2, topics: 1.5, notes: 1 },
        prefix: (t) => t.length > 3,
        fuzzy: (t) => (t.length > 4 ? 0.2 : false),
      },
    });
    ms.addAll(
      facts.map((f) => ({
        id: f.id,
        fact: f.fact,
        topics: f.topics.map((s) => topicBySlug.get(s)?.title ?? '').join(' '),
        kind: f.kind,
        system: SYSTEMS[f.system]?.label ?? '',
        notes: (notes.get(f.id) ?? []).join(' '),
      })),
    );
    return ms;
  })());
/** Top-k facts for a question; abbreviations and British/American spellings are expanded first. */
export const retrieve = (q: string, k = AI.k): Fact[] =>
  searchIndex()
    .search(expandQuery(q.slice(0, 600)))
    .slice(0, k)
    .map((r) => factById.get(String(r.id))!)
    .filter(Boolean);

/** The facts that really bear on a question: those scoring within reach of the best match, at least `min` and
 *  at most `max`, instead of a fixed ten. */
export const retrieveRelevant = (q: string, min = 3, max = 6): Fact[] => {
  const hits = searchIndex().search(expandQuery(q.slice(0, 600)));
  const best = hits[0]?.score ?? 0;
  return hits
    .filter((h, i) => i < min || h.score >= best * 0.4)
    .slice(0, max)
    .map((r) => factById.get(String(r.id))!)
    .filter(Boolean);
};

export const topicFacts = (t: Topic) =>
  [...new Set(t.sections.flatMap((s) => s.bullets.flatMap((b) => b.ids)))]
    .map((id) => factById.get(id)!)
    .filter(Boolean);
const STATUS: Record<string, string> = {
  cited: 'verified, cited',
  agreed: 'verified',
  unchecked: 'UNCHECKED, not verified',
  disputed: 'DISPUTED, sources disagree',
};
export const factLine = (f: Fact) =>
  `[${f.id}] (${STATUS[f.label] ?? f.label}${isEditionClash(f) ? '; edition clash' : ''}; ${SYSTEMS[f.system]?.label ?? f.system}) ${f.fact}` +
  (f.paperDiffers ? `\n  The paper printed: ${f.paperDiffers}` : '') +
  (f.edition ? `\n  Edition: ${f.edition}` : '');

export const ID_RE = /\bF-[A-Z]+-\d{3,}[a-z]?\b/g;
/** Fact ids cited in an answer, keeping only real ids that were given to the model. */
export const citeIds = (answer: string, provided: Iterable<string>) => {
  const ok = new Set(provided);
  return [...new Set(answer.match(ID_RE) ?? [])].filter((id) => ok.has(id) && factById.has(id));
};
export const citeInfo = (ids: string[]): Cite[] =>
  ids.flatMap((id) => {
    const f = factById.get(id);
    return f ? [{ id, fact: f.fact, label: f.label }] : [];
  });

/** How an answer stands on the facts it was given: what it cited, whether every cited id was real and given, and
 *  what a reader should double-check (sentences without a citation, numbers in none of the facts). */
export function judge(answer: string, provided: Fact[], event = 0) {
  const ok = provided.map((f) => f.id);
  const ids = citeIds(answer, ok),
    invalid = new Set(answer.match(ID_RE) ?? []).size - ids.length;
  const cites = citeInfo(ids);
  return {
    cites,
    grounded: event ? markEvent(event, answer, cites.length, invalid) : grounding(answer, cites.length, invalid),
    checks: answerChecks(
      answer,
      provided.map((f) => f.fact),
    ) as Checks,
  };
}

export const RULES = `You are Lightbox Tutor, an exam tutor for FCPS-II radiology candidates in Pakistan.
Use ONLY the Lightbox facts provided. Each fact starts with its id in square brackets, then its status.
- Cite the ids you rely on in square brackets right after the sentence, like [F-M-014]. Cite only ids from the provided facts.
- If the facts do not answer the question, say "Not covered in Lightbox notes yet." and suggest what to look up (a textbook chapter or guideline) instead of answering from memory.
- Never invent numbers, statistics, doses, criteria or references.
- When you use a fact marked UNCHECKED or DISPUTED, say so.
- Say only what the facts support. When they are few, a short answer is right; do not pad it.
- Be concise and exam-focused. Plain text only: short paragraphs, "- " bullet lists and **bold** for key terms. No headings, links or HTML, and no table unless the student asks for one (then a Markdown table with | pipes).`;

/** Past-paper questions linked to each fact (src/server/qlinks.ts via the topic map), built on first use. */
let factQs: Map<string, string[]> | undefined;
export const pastStems = (qids: string[]) =>
  qids
    .map((q) => mcqById.get(q))
    .filter((m): m is NonNullable<typeof m> => !!m && m.stem.length > 20)
    .slice(0, 4)
    .map((m) => `- ${m.qid}: ${m.stem.replace(/\s+/g, ' ').slice(0, 220)}`)
    .join('\n');
export const questionsOnFact = (id: string) => {
  factQs ??= (() => {
    const m = new Map<string, string[]>();
    for (const q of mcqs) for (const f of questionFacts(q.qid)) m.set(f.id, [...(m.get(f.id) ?? []), q.qid]);
    return m;
  })();
  return factQs.get(id) ?? [];
};

/** What every answer reports about its request. */
export const outcome = (r: CallResult) => ({ quota: r.quota, ...(r.cut && { cut: true }) });
