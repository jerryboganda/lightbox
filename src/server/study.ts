import {
  cardByFact,
  factById,
  facts,
  mcqs,
  topicBySlug,
  topics,
  type Bullet,
  type Fact,
  type Topic,
} from '../lib/data';
import { askedFacts } from './qlinks';
import { pageKey } from '../lib/page-key';

export const MAX_COMPARE = 4;
const byTitle = new Map(topics.map((t) => [t.title.toLowerCase(), t]));
const topicsBySystem = new Map<string, Topic[]>();
for (const topic of topics) {
  (topicsBySystem.get(topic.system) ?? topicsBySystem.set(topic.system, []).get(topic.system)!).push(topic);
}

/** ?t=slug1,slug2 (+ optional ?add=slug-or-exact-title from the no-JS picker) -> known topics, deduped, at most 4. */
export function parseCompare(t: string | null, add?: string | null): Topic[] {
  const want = (t ?? '')
    .slice(0, 600)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const extra = (add ?? '').trim().slice(0, 200);
  if (extra) want.push(topicBySlug.has(extra) ? extra : (byTitle.get(extra.toLowerCase())?.slug ?? ''));
  return [...new Set(want)]
    .map((s) => topicBySlug.get(s))
    .filter((x): x is Topic => !!x)
    .slice(0, MAX_COMPARE);
}

// Section order for the comparison: key points first, open questions last; ties keep first appearance.
const rank = (h: string) =>
  h.startsWith('Key points')
    ? 0
    : h === 'Differentials'
      ? 1
      : h === 'Numbers'
        ? 2
        : h === 'MCQ traps'
          ? 3
          : h.startsWith('Unconfirmed')
            ? 5
            : 4;

export function alignSections(ts: Topic[]) {
  const heads: string[] = [];
  for (const t of ts) for (const s of t.sections) if (!heads.includes(s.heading)) heads.push(s.heading);
  return heads
    .sort((a, b) => rank(a) - rank(b))
    .map((heading) => ({
      heading,
      cells: ts.map((t) => t.sections.filter((s) => s.heading === heading).flatMap((s) => s.bullets)),
    }));
}

const factIds = (t: Topic) => [...new Set(t.sections.flatMap((s) => s.bullets.flatMap((b) => b.ids)))];
const pagesOf = (t: Topic) =>
  new Set(
    factIds(t)
      .map((id) => factById.get(id))
      .filter((f): f is Fact => !!f)
      .map((f) => `${f.file}|${f.unit}`),
  );
const words = (t: Topic) => new Set(`${t.title} ${t.oneLiner}`.toLowerCase().match(/[a-z]{4,}/g) ?? []);

/** Topics in the same system worth comparing: shared source pages count double, then shared title words, then title order. */
export function compareWith(t: Topic, n = 3) {
  const p = pagesOf(t),
    w = words(t);
  return (topicsBySystem.get(t.system) ?? [])
    .filter((x) => x.slug !== t.slug)
    .map((x) => ({
      x,
      s: 2 * [...pagesOf(x)].filter((k) => p.has(k)).length + [...words(x)].filter((k) => w.has(k)).length,
    }))
    .sort((a, b) => b.s - a.s || a.x.title.localeCompare(b.x.title))
    .slice(0, n)
    .map((r) => r.x);
}

export const mcqsOnPage = (file: string, unit: number) =>
  mcqs.filter((m) => pageKey(m.file, m.unit) === pageKey(file, unit));

/** Everything the fact page shows around one fact. */
export function factContext(f: Fact) {
  const i = facts.indexOf(f);
  const samePage = facts.filter((x) => x !== f && x.file === f.file && x.unit === f.unit);
  return {
    prev: facts[i - 1] as Fact | undefined,
    next: facts[i + 1] as Fact | undefined,
    topics: f.topics.map((s) => topicBySlug.get(s)).filter((x): x is Topic => !!x),
    samePage,
    sameTopic: facts
      .filter((x) => x !== f && !samePage.includes(x) && x.topics.some((s) => f.topics.includes(s)))
      .slice(0, 6),
    mcqs: mcqsOnPage(f.file, f.unit),
    card: cardByFact.get(f.id),
  };
}

export const differentials = facts.filter((f) => f.kind === 'differential');

/** Ready-made comparisons for an empty picker: notes with a Differentials section, each with its closest sibling, one per system first. */
export function starterPairs(n = 6) {
  const seen = new Set<string>();
  const first: Topic[] = [],
    rest: Topic[] = [];
  for (const topic of topics) {
    if (topicsBySystem.get(topic.system)!.length < 2 || !topic.sections.some((s) => s.heading === 'Differentials'))
      continue;
    (seen.has(topic.system) ? rest : first).push(topic);
    seen.add(topic.system);
  }
  return [...first, ...rest].slice(0, n).map((topic) => [topic, compareWith(topic, 1)[0]] as const);
}

// ---- contrasting look-alike notes ----------------------------------------------------------------------------------
const STOP = new Set(
  'and the with from that this have into more less than also most usually often seen common commonly about may can are was were which when where their there these those other such only both each been being does not its'.split(
    ' ',
  ),
);
const termsOf = (s: string) => new Set((s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !STOP.has(w)));
const overlap = (a: Set<string>, b: Set<string>) => {
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n / (a.size + b.size - n || 1);
};
const SHARED = 0.5; // this alike, a line says the same thing in both notes

const WEIGHT: Record<string, number> = { 'Key points': 3, Differentials: 3, Numbers: 2, 'MCQ traps': 2 };

/**
 * For two to four notes: the lines that say the same in another note (`shared`), and for each note up to four lines
 * that tell it apart, from its key points, differentials, numbers and traps first, past-paper facts first.
 */
export function contrast(ts: Topic[]) {
  const shared = new Set<Bullet>();
  if (ts.length < 2) return { shared, apart: [] as { topic: Topic; lines: Bullet[] }[] };
  const asked = askedFacts();
  const lines = ts.map((t) =>
    t.sections
      .filter((s) => !s.heading.startsWith('Unconfirmed'))
      .flatMap((s) => s.bullets.map((b) => ({ b, heading: s.heading, terms: termsOf(b.text) }))),
  );
  const apart = ts.map((topic, i) => {
    const others = lines.filter((_, j) => j !== i).flat();
    const scored = lines[i].map((x) => ({ ...x, near: Math.max(0, ...others.map((o) => overlap(x.terms, o.terms))) }));
    for (const x of scored) if (x.near >= SHARED) shared.add(x.b);
    const weight = (x: (typeof scored)[number]) =>
      (WEIGHT[x.heading.replace(/ \(.*$/, '')] ?? 1) + (x.b.ids.some((id) => asked.has(id)) ? 2 : 0);
    return {
      topic,
      lines: scored
        .filter((x) => x.near < SHARED && x.terms.size >= 3)
        .sort((a, b) => weight(b) - weight(a) || a.near - b.near)
        .slice(0, 4)
        .map((x) => x.b),
    };
  });
  return { shared, apart };
}
