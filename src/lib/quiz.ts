// Shared by the quiz builder island and src/server/exams.ts: pure, no data imports.
import { TIME_ZONE } from './time';
export type PoolItem = {
  qid: string;
  paper: string;
  system: string;
  /** The topics the question is about. */
  topics: string[];
  keyed: boolean;
  disputed: boolean;
  notBlind: boolean;
};
export type Status = 'keyed' | 'disputed' | 'nokey' | 'notblind';
export type History = 'any' | 'unanswered' | 'wrong' | 'marked' | 'weak'; // weak = wrong or marked (preset only)
export interface Filters {
  papers: string[];
  systems: string[];
  /** Topic slugs; empty means any. */
  topics?: string[];
  /** Exact questions (class traps); empty means any. */
  qids?: string[];
  status: Status[];
  history: History;
}
export interface Mine {
  answered: string[];
  wrong: string[];
  marked: string[];
}

export const STATUSES: [Status, string][] = [
  ['keyed', 'Has a key'],
  ['disputed', 'Disputed'],
  ['nokey', 'No key'],
  ['notblind', 'Not blind'],
];
export const HISTORIES: [History, string][] = [
  ['any', 'Any'],
  ['unanswered', 'Unanswered'],
  ['wrong', 'Got wrong'],
  ['marked', 'Bookmarked or weak'],
];
export const PAPERS: Record<string, string> = { FEB2025: 'IMM Feb 2025', AUG2025: 'IMM Aug 2025' };
export const VERDICT: Record<string, [string, string]> = {
  'KEY CORRECT': ['s-cited', 'Key checked'],
  DISPUTED: ['s-disputed', 'Disputed key'],
  'NO KEY': ['s-neutral', 'No key in source'],
  'KEY WRONG': ['s-disputed', 'Key overruled'],
};
// Badge only when it says something the key line does not: unkeyed items have no "checked key".
export const verdictBadge = (verdict: string, key: string) =>
  (verdict === 'KEY CORRECT' && !key) || verdict === 'NO KEY' ? null : (VERDICT[verdict] ?? null);
/** The printed key and the evidence part ways, so no option is simply "right". */
export const isContested = (verdict: string) => verdict === 'DISPUTED' || verdict === 'KEY WRONG';
/** The question player only shows questions with options. */
export const isPlayable = (m: { options: Record<string, string> }) => Object.keys(m.options).length >= 2;

const STATUS_TEST: Record<Status, (p: PoolItem) => boolean> = {
  keyed: (p) => p.keyed,
  disputed: (p) => p.disputed,
  nokey: (p) => !p.keyed,
  notblind: (p) => p.notBlind,
};

/** The one-click "Full paper" set. A paper with no answer key cannot be scored, so it is practice only. */
export function paperPreset(pool: PoolItem[], paper: string, label: string) {
  const items = pool.filter((p) => p.paper === paper),
    n = items.length,
    timed = items.some((p) => p.keyed);
  const filters: Partial<Filters> = { papers: [paper] };
  return {
    n,
    timed,
    meta: timed ? `${n} questions · ${n} min` : `${n} questions · no answer key, practice only`,
    body: timed
      ? { mode: 'exam' as const, filters, count: n, perQuestion: 60, title: `Full paper · ${label}` }
      : { mode: 'quiz' as const, filters, count: n, title: `Full paper, practice · ${label}` },
  };
}
/** Right answers a Fix-it check of `n` keyed questions needs: two in three, rounded up. */
export const fixPass = (n: number) => Math.ceil((2 * n) / 3);

// Empty lists mean "any". Status chips are a union; history narrows.
export function matcher(f: Filters, mine: Mine) {
  const answered = new Set(mine.answered),
    wrong = new Set(mine.wrong),
    marked = new Set(mine.marked);
  return (p: PoolItem) =>
    (!f.papers.length || f.papers.includes(p.paper)) &&
    (!f.systems.length || f.systems.includes(p.system)) &&
    (!f.topics?.length || f.topics.some((t) => p.topics.includes(t))) &&
    (!f.qids?.length || f.qids.includes(p.qid)) &&
    (!f.status.length || f.status.some((s) => STATUS_TEST[s](p))) &&
    (f.history === 'any' ||
      (f.history === 'unanswered' && !answered.has(p.qid)) ||
      (f.history === 'wrong' && wrong.has(p.qid)) ||
      (f.history === 'marked' && marked.has(p.qid)) ||
      (f.history === 'weak' && (wrong.has(p.qid) || marked.has(p.qid))));
}

export const clock = (s: number) => {
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60),
    sec = s % 60;
  return (h ? `${h}:${String(m).padStart(2, '0')}` : String(m)) + ':' + String(sec).padStart(2, '0');
};

const DATE = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});
export const when = (t: number) => DATE.format(t);
export const dur = (ms: number) => (ms < 59_500 ? `${Math.round(ms / 1000)} s` : clock(ms / 1000));

/** What a question shows once it is answered: the key and why. It stays on the server until then. */
export interface Reveal {
  key: string;
  keyEvidence: string;
  myAnswer: string;
  confidence: string;
  reason: string;
  verdict: string;
  evidence: string;
  note: string;
}
type FullMcq = Reveal & {
  qid: string;
  paper: string;
  file: string;
  unit: number;
  stem: string;
  options: Record<string, string>;
  notBlind: boolean;
  notBlindReason: string;
};
export const revealOf = (m: Reveal): Reveal => ({
  key: m.key,
  keyEvidence: m.keyEvidence,
  myAnswer: m.myAnswer,
  confidence: m.confidence,
  reason: m.reason,
  verdict: m.verdict,
  evidence: m.evidence,
  note: m.note,
});
/** A question as the browser gets it before it is answered: no key, no explanation. */
export const publicMcq = (m: FullMcq) => ({
  qid: m.qid,
  paper: m.paper,
  file: m.file,
  unit: m.unit,
  stem: m.stem,
  options: m.options,
  verdict: m.verdict,
  keyed: !!m.key,
  notBlind: m.notBlind,
  notBlindReason: m.notBlindReason,
});
export type PublicMcq = ReturnType<typeof publicMcq>;
