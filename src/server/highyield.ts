// The personal high-yield sheet: weak topics and the facts behind them, ranked from the caller's own evidence.
import { db } from './db';
import { DAY } from '../lib/time';
import { weakOnly } from './analytics';
import { factById, shortFile, topicBySlug, type Fact, type Label } from '../lib/data';
import { unitWord } from '../lib/sources';
import { plural } from '../lib/text';
import { recallOf } from './learner';
import { openMistakes } from './mistakes';
import { questionFacts } from './qlinks';

export interface SheetLine {
  text: string;
  label?: Label | null;
  ids: string[];
  hot: boolean;
}
export interface SheetTopic {
  slug: string;
  title: string;
  systemLabel: string;
  href: string;
  reason: string;
  oneLiner: string;
  sections: { heading: string; lines: SheetLine[] }[];
  hidden: number;
}
export interface SheetFact {
  fact: Fact;
  place: string;
  why: string;
  score: number;
}

const now = () => Date.now();

/**
 * Facts this person struggles with: lapses, recent Again ratings, weak marks and questions missed (the mistake bank),
 * weighted by how likely they are to be forgotten now, so a fact that is remembered well again leaves the sheet.
 */
export function troubleFacts(uid: number) {
  const ev = new Map<string, { lapses: number; again: number; marked: boolean; missed: number }>();
  const get = (id: string) => ev.get(id) ?? ev.set(id, { lapses: 0, again: 0, marked: false, missed: 0 }).get(id)!;
  const risk = new Map<string, number>();
  for (const r of db
    .prepare("SELECT fact_id id, card FROM srs_cards WHERE user_id = ? AND fact_id NOT LIKE 'U%'")
    .all(uid) as { id: string; card: string }[]) {
    const c = JSON.parse(r.card);
    const p = recallOf(c, now());
    if (p !== null) risk.set(r.id, 1 - p);
    if (c.lapses > 0) get(r.id).lapses = c.lapses;
  }
  for (const m of openMistakes(uid)) {
    const f = questionFacts(m.qid)[0];
    if (f) get(f.id).missed++;
  }
  for (const r of db
    .prepare(
      'SELECT fact_id id, COUNT(*) n FROM srs_log WHERE user_id = ? AND rating = 1 AND reviewed_at >= ? GROUP BY fact_id',
    )
    .all(uid, now() - 90 * DAY) as { id: string; n: number }[])
    get(r.id).again = r.n;
  for (const r of db
    .prepare("SELECT item_id id FROM marks WHERE user_id = ? AND kind = 'weak' AND item_type IN ('fact', 'card')")
    .all(uid) as { id: string }[])
    get(r.id).marked = true;
  const out = new Map<string, { score: number; why: string }>();
  for (const [id, e] of ev) {
    if (!factById.has(id)) continue;
    // Card evidence counts by today's risk of forgetting; with good recall again (90% or more) it no longer counts.
    const r = risk.get(id),
      cardScore = (2 * e.lapses + e.again) * (r === undefined ? 1 : r >= 0.1 ? r * 2 : 0);
    const score = cardScore + (e.marked ? 3 : 0) + 2 * e.missed;
    if (score <= 0) continue;
    const why = [
      cardScore > 0 && e.lapses && plural(e.lapses, 'lapse'),
      cardScore > 0 && e.again && plural(e.again, 'Again rating'),
      e.missed && `missed in a question${e.missed > 1 ? ` ${e.missed} times` : ''}`,
      e.marked && 'marked weak',
    ]
      .filter(Boolean)
      .join(', ');
    out.set(id, { score: Math.round(score * 10) / 10, why });
  }
  return out;
}

export type SheetMode = 'full' | 'page' | 'tonight';
const SIZES: Record<SheetMode, { topics: number; facts: number; keep: number }> = {
  full: { topics: 12, facts: 30, keep: 10 },
  page: { topics: 4, facts: 12, keep: 6 }, // fits one printed page
  tonight: { topics: 4, facts: 12, keep: 6 }, // the night before: worst first, one page
};

/** The sheet: weak topics (missed lines first, then the opening line of each section) and the most-missed facts,
 *  for one system or all, full or one page. */
export function highYield(uid: number, o: { system?: string; mode?: SheetMode } = {}) {
  const size = SIZES[o.mode ?? 'full'],
    KEEP = size.keep;
  const trouble = troubleFacts(uid);
  if (o.system) for (const id of [...trouble.keys()]) if (factById.get(id)?.system !== o.system) trouble.delete(id);
  const topics: SheetTopic[] = weakOnly(uid, o.system ? Infinity : size.topics)
    .filter((w) => !o.system || w.system === o.system)
    .slice(0, size.topics)
    .map((w) => {
      const t = topicBySlug.get(w.slug)!;
      const all = t.sections.flatMap((s, si) =>
        s.bullets.map((b, bi) => ({
          si,
          bi,
          heading: s.heading,
          line: { text: b.text, label: b.label, ids: b.ids, hot: b.ids.some((id) => trouble.has(id)) },
        })),
      );
      const keep = new Set(all.filter((x) => x.line.hot).map((x) => `${x.si}.${x.bi}`));
      for (const x of all) {
        if (keep.size >= KEEP) break;
        if (x.bi === 0) keep.add(`${x.si}.${x.bi}`);
      }
      for (const x of all) {
        if (keep.size >= KEEP) break;
        keep.add(`${x.si}.${x.bi}`);
      }
      const sections: SheetTopic['sections'] = [];
      for (const x of all) {
        if (!keep.has(`${x.si}.${x.bi}`)) continue;
        const last = sections.at(-1);
        if (last && last.heading === x.heading) last.lines.push(x.line);
        else sections.push({ heading: x.heading, lines: [x.line] });
      }
      return {
        slug: w.slug,
        title: w.title,
        systemLabel: w.systemLabel,
        href: w.href,
        reason: w.reason,
        oneLiner: t.oneLiner,
        sections,
        hidden: all.length - keep.size,
      };
    });
  const facts: SheetFact[] = [...trouble]
    .sort((a, b) => b[1].score - a[1].score || a[0].localeCompare(b[0]))
    .slice(0, size.facts)
    .map(([id, e]) => {
      const fact = factById.get(id)!;
      return {
        fact,
        place: `${shortFile(fact.file)}, ${unitWord(fact.file).toLowerCase()} ${fact.unit}`,
        why: e.why,
        score: e.score,
      };
    });
  return { topics, facts };
}
