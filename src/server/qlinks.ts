// Question-to-fact links: the one or two facts on a question's page that it is actually about, found by the words
// they share with the stem, the keyed option and the paper's answer line. With no clear match, the whole page.
// Weak topics, Fix-it, recall feedback and the AI all use these links instead of blaming every fact on the page.
import { facts, mcqById, mcqs, type Fact } from '../lib/data';
import { pageKey } from '../lib/page-key';
import { ABBR, spellVariants } from '../lib/synonyms';

const STOP = new Set(
  'the and for with from that this which what most common following true false best answer correct seen shows show diagnosis likely patient year years old male female case finding findings feature features sign type than into over under about when used more less least none all both each other also only very will been have has are was were not can may such its their there these those your option options stage grade'.split(
    ' ',
  ),
);

/** Content words of a text, with abbreviations spelled out and British/American spellings folded together. */
const words = (s: string) => {
  const out = new Set<string>();
  for (const w of s.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    for (const x of [w, ...(ABBR[w]?.flatMap((e) => e.split(' ')) ?? [])]) {
      if (x.length < 4 || STOP.has(x)) continue;
      // One form for both spellings, cut to 5 letters so plurals and small typos still meet.
      out.add([x, ...spellVariants(x)].sort()[0].slice(0, 5));
    }
  }
  return out;
};

const byPage = new Map<string, Fact[]>();
for (const f of facts) {
  const k = pageKey(f.file, f.unit);
  (byPage.get(k) ?? byPage.set(k, []).get(k)!).push(f);
}
export const factsForPage = (file: string, unit: number) => byPage.get(pageKey(file, unit)) ?? [];
const factWords = new Map(facts.map((f) => [f.id, words(f.fact)]));

function link(qid: string): Fact[] {
  const m = mcqById.get(qid);
  if (!m) return [];
  const page = factsForPage(m.file, m.unit);
  // The key and the answer line say what the question is about; the stem adds context.
  const strong = words(`${m.key ? (m.options[m.key] ?? '') : ''} ${m.keyEvidence.replace(/^Answer [A-Z]:/, '')}`);
  const stem = words(`${m.stem} ${Object.values(m.options).join(' ')}`);
  const score = (f: Fact) => {
    let s = 0;
    for (const w of factWords.get(f.id)!) s += strong.has(w) ? 2 : stem.has(w) ? 1 : 0;
    return s;
  };
  const ranked = page.map((f) => ({ f, s: score(f) })).sort((a, b) => b.s - a.s);
  const best = ranked[0]?.s ?? 0;
  if (best < 2) return page; // nothing stands out: the whole page
  return ranked
    .filter((r) => r.s >= best * 0.75)
    .slice(0, 2)
    .map((r) => r.f);
}

const cache = new Map<string, Fact[]>();
/** The facts a question is about, best first. Never empty for a question whose page has facts. */
export const questionFacts = (qid: string) => cache.get(qid) ?? cache.set(qid, link(qid)).get(qid)!;

/** Past-paper questions about a fact (from the links above), built on first use. */
let byFact: Map<string, string[]> | undefined;
export const questionsOn = (factId: string) => {
  byFact ??= (() => {
    const m = new Map<string, string[]>();
    for (const q of mcqs) for (const f of questionFacts(q.qid)) m.set(f.id, [...(m.get(f.id) ?? []), q.qid]);
    return m;
  })();
  return byFact.get(factId) ?? [];
};

/** Facts some past-paper question is about (built on first use): the high-yield ones. */
let asked: Set<string> | undefined;
export const askedFacts = () => (asked ??= new Set(mcqs.flatMap((m) => questionFacts(m.qid).map((f) => f.id))));
