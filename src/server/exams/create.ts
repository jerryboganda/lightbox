import { randomInt } from 'node:crypto';
import { db, now } from '../db';
import { mcqTopics, weakOnly } from '../analytics';
import { facts, images, shortFile, SYSTEMS, topicBySlug, type Fact } from '../../lib/data';
import { HISTORIES, matcher, PAPERS, STATUSES, type Filters, type PoolItem } from '../../lib/quiz';
import { TOACS_SECONDS, mcqByQid, mine, pool, type ExamRow, type Item, type Mode } from './pool';

// ---- creation -----------------------------------------------------------
export interface Build {
  mode: 'quiz' | 'exam';
  filters: Filters;
  count: number;
  shuffle: boolean;
  shuffleOptions: boolean;
  perQuestion: number;
  totalSeconds: number;
  title: string;
}

const strs = (v: unknown, allowed: string[]) =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && allowed.includes(x)))] : [];
const int = (v: unknown, lo: number, hi: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= lo && n <= hi ? n : null;
};

// Untrusted JSON from the builder -> a validated build, or an error message.
export function parseBuild(b: any): Build | string {
  if (!b || typeof b !== 'object') return 'Send a quiz configuration.';
  if (b.mode !== 'quiz' && b.mode !== 'exam') return 'Choose practice or exam mode.';
  const f = b.filters ?? {};
  const history = f.history === 'weak' || HISTORIES.some(([h]) => h === f.history) ? f.history : 'any';
  const count = int(b.count, 1, 200);
  if (count === null) return 'Choose between 1 and 200 questions.';
  let perQuestion = 0,
    totalSeconds = 0;
  if (b.mode === 'exam') {
    const per = int(b.perQuestion, 15, 600),
      total = int(b.totalMinutes, 1, 360);
    if (b.timing === 'total') {
      if (total === null) return 'Total time must be 1 to 360 minutes.';
      totalSeconds = total * 60;
    } else {
      if (per === null) return 'Time per question must be 15 to 600 seconds.';
      perQuestion = per;
    }
  }
  const title =
    typeof b.title === 'string'
      ? b.title
          .replace(/[\u0000-\u001f]/g, '')
          .trim()
          .slice(0, 80)
      : '';
  return {
    mode: b.mode,
    count,
    perQuestion,
    totalSeconds,
    title,
    shuffle: b.shuffle === true,
    shuffleOptions: b.shuffleOptions === true,
    filters: {
      papers: strs(f.papers, Object.keys(PAPERS)),
      systems: strs(f.systems, Object.keys(SYSTEMS)),
      topics: strs(f.topics, [...topicBySlug.keys()]),
      qids: strs(
        f.qids,
        pool.map((p) => p.qid),
      ).slice(0, 40),
      status: strs(
        f.status,
        STATUSES.map(([s]) => s),
      ) as Filters['status'],
      history,
    },
  };
}

function shuffled<T>(a: T[]) {
  const r = [...a];
  for (let i = r.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
}

export const insert = (
  userId: number,
  mode: Mode,
  title: string,
  config: object,
  items: Item[],
  timeLimit: number | null,
) =>
  Number(
    db
      .prepare(
        'INSERT INTO exams (user_id, mode, title, config, items, time_limit, started_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(userId, mode, title, JSON.stringify({ ...config, pos: 0 }), JSON.stringify(items), timeLimit, now())
      .lastInsertRowid,
  );

export function createExam(userId: number, b: Build): number | string {
  const list = pool.filter(matcher(b.filters, mine(userId)));
  if (!list.length) return 'No questions match these filters.';
  const picked = (b.shuffle ? shuffled(list) : list).slice(0, b.count);
  // A timed exam always scores something.
  const scorable = (p: PoolItem) => p.keyed && !p.disputed;
  if (b.mode === 'exam' && !picked.some(scorable)) {
    const keyed = list.find(scorable);
    if (!keyed)
      return 'None of these questions has an answer key, so an exam could not be scored. Practise them instead.';
    picked[picked.length - 1] = keyed;
  }
  const items: Item[] = picked.map((p) => {
    const letters = Object.keys(mcqByQid.get(p.qid)!.options);
    return b.shuffleOptions ? { q: p.qid, o: shuffled(letters).join('') } : { q: p.qid };
  });
  const n = items.length,
    seconds = b.perQuestion * n || b.totalSeconds;
  const title =
    b.title ||
    (b.mode === 'exam'
      ? `Timed exam · ${n} question${n === 1 ? '' : 's'}`
      : `Custom quiz · ${n} question${n === 1 ? '' : 's'}`);
  return insert(
    userId,
    b.mode,
    title,
    { filters: b.filters, shuffle: b.shuffle, shuffleOptions: b.shuffleOptions, perQuestion: b.perQuestion || null },
    items,
    b.mode === 'exam' ? seconds : null,
  );
}

/**
 * "Smart 10": the scorable questions that most need practice, in order: mistakes due again, questions on weak
 * topics not yet got right, questions never tried, then the ones answered right longest ago.
 */
export function smartPick(userId: number, count = 10): string[] {
  const keyed = pool.filter((p) => p.keyed);
  const due = new Set(
    (
      db
        .prepare('SELECT qid FROM mistakes WHERE user_id = ? AND cleared_at IS NULL AND due <= ? ORDER BY due')
        .all(userId, now()) as { qid: string }[]
    ).map((r) => r.qid),
  );
  const last = new Map(
    (
      db
        .prepare('SELECT qid, MAX(created_at) at, correct FROM mcq_attempts WHERE user_id = ? GROUP BY qid')
        .all(userId) as { qid: string; at: number; correct: number | null }[]
    ).map((r) => [r.qid, r]),
  );
  const weak = new Set(weakOnly(userId, 5).map((w) => w.slug));
  const rank = (p: PoolItem) => {
    const a = last.get(p.qid);
    if (due.has(p.qid)) return 0;
    if (a?.correct !== 1 && p.topics.some((t) => weak.has(t))) return 1;
    if (!a) return 2;
    return 3;
  };
  return shuffled(keyed)
    .map((p) => ({ p, r: rank(p), at: last.get(p.qid)?.at ?? 0 }))
    .sort((a, b) => a.r - b.r || (a.r === 3 ? a.at - b.at : 0))
    .slice(0, count)
    .map((x) => x.p.qid);
}

/** A practice quiz of the Smart picks. */
export function createSmart(userId: number, count = 10): number | string {
  const picked = smartPick(userId, Math.max(1, Math.min(40, count)));
  if (!picked.length) return 'No questions to practise yet.';
  return insert(
    userId,
    'quiz',
    `Smart ${picked.length}`,
    { smart: true, shuffle: false, shuffleOptions: false, perQuestion: null },
    picked.map((q) => ({ q })),
    null,
  );
}

/** Questions for one topic: keyed MCQs from the topic's own paper pages first, then the rest of its system. */
export function topicQuestions(slug: string) {
  const t = topicBySlug.get(slug);
  if (!t) return [];
  const own = pool.filter((p) => p.keyed && mcqTopics.get(p.qid)?.includes(slug));
  const ids = new Set(own.map((p) => p.qid));
  return [...own, ...pool.filter((p) => p.keyed && p.system === t.system && !ids.has(p.qid))];
}

export const FIX_COUNT = 3;

/** Fix-it check: a short untimed quiz on a topic, preferring questions the student hasn't yet got right. */
export function createTopicQuiz(
  userId: number,
  slug: string,
  count = FIX_COUNT,
  before: number | null = null,
): number | string {
  const t = topicBySlug.get(slug);
  if (!t) return 'Unknown topic.';
  const m = mine(userId),
    right = new Set(m.answered.filter((q) => !m.wrong.includes(q)));
  const qs = topicQuestions(slug);
  if (!qs.length) return 'No keyed questions cover this topic yet.';
  // The topic's own questions first (ones not yet got right before others), then its system's.
  const ownQ = (p: PoolItem) => !!mcqTopics.get(p.qid)?.includes(slug);
  const order = (l: PoolItem[]) => [
    ...shuffled(l.filter((p) => !right.has(p.qid))),
    ...shuffled(l.filter((p) => right.has(p.qid))),
  ];
  const picked = [...order(qs.filter(ownQ)), ...order(qs.filter((p) => !ownQ(p)))].slice(0, count);
  return insert(
    userId,
    'quiz',
    `Fix-it check · ${t.title}`,
    // own: how many of the topic's own questions were asked; a check with none cannot clear the topic.
    { fix: slug, before, own: picked.filter(ownQ).length, shuffle: true, shuffleOptions: false, perQuestion: null },
    picked.map((p) => ({ q: p.qid })),
    null,
  );
}

/** "Quiz me" from a tutor answer: keyed questions on the topics of the facts it cited, unanswered ones first. */
export function createFactsQuiz(userId: number, factIds: string[], count = 5): number | string {
  const fs = factIds
    .slice(0, 20)
    .map((id) => facts.find((f) => f.id === id))
    .filter((f): f is Fact => !!f);
  const slugs = [...new Set(fs.flatMap((f) => f.topics))].filter((s) => topicBySlug.has(s));
  if (!slugs.length) return 'These facts are not filed under a topic yet.';
  const seen = new Set<string>(),
    qs: PoolItem[] = [];
  // Questions from the cited topics' own pages come before same-system ones.
  const lists = slugs.map(topicQuestions);
  for (const own of [true, false])
    for (const l of lists)
      for (const p of l) {
        if (seen.has(p.qid) || (own && !slugs.some((s) => mcqTopics.get(p.qid)?.includes(s)))) continue;
        seen.add(p.qid);
        qs.push(p);
      }
  if (!qs.length) return 'No keyed questions cover these facts yet.';
  const m = mine(userId),
    done = new Set(m.answered);
  const picked = [
    ...shuffled(qs.filter((p) => !done.has(p.qid)).slice(0, count * 4)),
    ...shuffled(qs.filter((p) => done.has(p.qid))),
  ].slice(0, count);
  const name = topicBySlug.get(slugs[0])!.title + (slugs.length > 1 ? ` +${slugs.length - 1}` : '');
  return insert(
    userId,
    'quiz',
    `Tutor quiz · ${name}`,
    { shuffle: true, shuffleOptions: false, perQuestion: null },
    picked.map((p) => ({ q: p.qid })),
    null,
  );
}

/** The latest Fix-it check on a topic. */
export const lastFix = (userId: number, slug: string) =>
  db
    .prepare(
      `SELECT * FROM exams WHERE user_id = ? AND mode = 'quiz' AND json_extract(config, '$.fix') = ? ORDER BY id DESC LIMIT 1`,
    )
    .get(userId, slug) as ExamRow | undefined;

export const toacsGroup = (sourceFile: string) =>
  shortFile(sourceFile).replace(/^WhatsApp Image .*/, 'WhatsApp images');
export const toacsGroups = () =>
  [...new Set(images.map((i) => toacsGroup(i.sourceFile)))].map((g) => ({
    group: g,
    n: images.filter((i) => toacsGroup(i.sourceFile) === g).length,
  }));

export function createToacs(
  userId: number,
  count: number,
  seconds: number,
  group: string,
  files?: string[],
  title?: string,
): number | string {
  if (!TOACS_SECONDS.includes(seconds)) return 'Choose 30, 60, 90 or 120 seconds per station.';
  let list = files
    ? images.filter((i) => files.includes(i.file)).sort((a, b) => files.indexOf(a.file) - files.indexOf(b.file))
    : images.filter((i) => !group || toacsGroup(i.sourceFile) === group);
  if (!list.length) return 'No images in that source.';
  if (!files) {
    // Missed stations due again first, then ones never graded, then the ones graded longest ago.
    const due = new Set(
      (
        db
          .prepare(
            "SELECT qid FROM mistakes WHERE user_id = ? AND cleared_at IS NULL AND due <= ? AND qid LIKE 'TOACS:%'",
          )
          .all(userId, now()) as { qid: string }[]
      ).map((r) => r.qid.slice(6)),
    );
    const seen = new Map(
      (
        db
          .prepare(
            `SELECT a.item_id file, MAX(a.answered_at) at FROM exam_answers a JOIN exams e ON e.id = a.exam_id
             WHERE e.user_id = ? AND e.mode = 'toacs' AND a.choice IS NOT NULL GROUP BY a.item_id`,
          )
          .all(userId) as { file: string; at: number }[]
      ).map((r) => [r.file, r.at]),
    );
    const rank = (f: string) => (due.has(f) ? 0 : seen.has(f) ? 2 : 1);
    list = shuffled(list)
      .sort((a, b) => rank(a.file) - rank(b.file) || (seen.get(a.file) ?? 0) - (seen.get(b.file) ?? 0))
      .slice(0, Math.max(5, Math.min(30, count)));
  }
  return insert(
    userId,
    'toacs',
    title || `TOACS · ${list.length} stations`,
    { seconds, group },
    list.map((i) => ({ q: i.file })),
    null,
  );
}
