// One model of what a student knows, per topic. Every piece of evidence (card recall and ratings, question answers,
// TOACS grades, Fix-it checks, self-tests and weak marks) is an observation between 0 and 1 whose weight halves
// every HALF_LIFE days, so recent work counts more and old slips fade. The student's own rating of the system at
// setup is the starting point. Planner, reader, Analytics, the high-yield sheet, Fix-it and the tutor read from it.
import { default_w, forgetting_curve, State } from 'ts-fsrs';
import { db, now } from './db';
import { cardByFact, facts, images, mcqById, SYSTEMS, systemOrder, topicBySlug, topics } from '../lib/data';
import { plural } from '../lib/text';
import { DAY, dayKey, dayStart, daysUntil } from '../lib/time';
import { factTopics, getGoals, mcqTopics, topicFacts } from './analytics';
import { getProfile } from './profile';
import { pageKey } from '../lib/page-key';

export const HALF_LIFE = 30; // days
const PRIOR_WEIGHT = 2;
const WEAK_BELOW = 0.6;
const RATING_VALUE: Record<number, number> = { 1: 0, 2: 0.5, 3: 0.85, 4: 1 };

export interface TopicMastery {
  slug: string;
  mastery: number;
  /** Total weight of real evidence (the starting rating not included). */
  evidence: number;
  /** Weight of evidence that went badly: wrong answers, Again ratings, lapses, misses, weak marks. */
  against: number;
  lapses: number;
  again: number;
  wrong: number;
  marked: number;
  missed: number;
  /** Time of the latest passed Fix-it check; evidence from before it counts a quarter. */
  fixedAt: number | null;
}

const decay = (age: number) => Math.pow(0.5, Math.max(0, age) / (HALF_LIFE * DAY));
type FsrsJson = { state: number; stability: number; last_review?: string; lapses: number; scheduled_days: number };
export const recallOf = (c: FsrsJson, at: number) =>
  c.stability > 0 && c.last_review
    ? forgetting_curve(default_w, Math.max(0, (at - Date.parse(c.last_review)) / DAY), c.stability)
    : null;

/** Starting point for a topic: the student's 1-5 rating of its system, 3 when unrated. */
const prior = (conf: number | undefined) => 0.2 + 0.15 * ((conf ?? 3) - 1);

const stationTopics = (() => {
  let m: Map<string, string[]> | undefined;
  return (file: string) => {
    m ??= (() => {
      const byPage = new Map<string, Set<string>>();
      for (const f of facts)
        for (const s of factTopics.get(f.id) ?? [])
          (
            byPage.get(pageKey(f.file, f.unit)) ??
            byPage.set(pageKey(f.file, f.unit), new Set()).get(pageKey(f.file, f.unit))!
          ).add(s);
      return new Map(images.map((i) => [i.file, [...(byPage.get(pageKey(i.sourceFile, i.page)) ?? [])]]));
    })();
    return m.get(file) ?? [];
  };
})();

/**
 * Mastery for every topic, from all the student's evidence. With `until`, only evidence from before that moment
 * counts and the cards' current state is left out (it cannot be wound back): the model as it stood then.
 */
export function topicMastery(uid: number, t = now(), o: { until?: number } = {}): Map<string, TopicMastery> {
  const cut = o.until ?? Number.MAX_SAFE_INTEGER;
  const conf = getProfile(uid).confidence;
  const acc = new Map<
    string,
    { sum: number; w: number; against: number } & Omit<
      TopicMastery,
      'slug' | 'mastery' | 'evidence' | 'against' | 'fixedAt'
    >
  >();
  const fixed = new Map(
    (
      db
        .prepare(
          `SELECT json_extract(config, '$.fix') slug, MAX(finished_at) at FROM exams WHERE user_id = ? AND mode = 'quiz'
           AND finished_at IS NOT NULL AND total > 0 AND score * 3 >= total * 2 AND json_extract(config, '$.fix') IS NOT NULL
           AND COALESCE(json_extract(config, '$.own'), 1) > 0 AND finished_at < ? GROUP BY slug`,
        )
        .all(uid, cut) as { slug: string; at: number }[]
    ).map((r) => [r.slug, r.at]),
  );
  const add = (
    slugs: Iterable<string> | undefined,
    value: number,
    weight: number,
    at: number,
    kind?: 'lapses' | 'again' | 'wrong' | 'marked' | 'missed',
  ) => {
    for (const s of slugs ?? []) {
      let a = acc.get(s);
      if (!a) acc.set(s, (a = { sum: 0, w: 0, against: 0, lapses: 0, again: 0, wrong: 0, marked: 0, missed: 0 }));
      const w = weight * decay(t - at) * ((fixed.get(s) ?? -1) > at ? 0.25 : 1);
      a.sum += w * value;
      a.w += w;
      if (value < 0.5) a.against += w;
      if (kind) a[kind]++;
    }
  };

  // Cards: today's predicted recall of each reviewed card, plus each rating as it happened.
  for (const r of (o.until ? [] : db.prepare('SELECT fact_id, card FROM srs_cards WHERE user_id = ?').all(uid)) as {
    fact_id: string;
    card: string;
  }[]) {
    const c = JSON.parse(r.card) as FsrsJson;
    if (c.state === State.New) continue;
    const p = recallOf(c, t);
    const last = c.last_review ? Date.parse(c.last_review) : t;
    if (p !== null) add(factTopics.get(r.fact_id), p, 1, last, c.state === State.Relearning ? 'lapses' : undefined);
  }
  for (const r of db
    .prepare(
      'SELECT fact_id, rating, reviewed_at t FROM srs_log WHERE user_id = ? AND reviewed_at >= ? AND reviewed_at < ?',
    )
    .all(uid, t - 8 * HALF_LIFE * DAY, cut) as { fact_id: string; rating: number; t: number }[])
    add(factTopics.get(r.fact_id), RATING_VALUE[r.rating] ?? 0.5, 0.5, r.t, r.rating === 1 ? 'again' : undefined);

  // Questions: bank, recall, AI practice, quizzes and exams (TOACS separately).
  for (const a of db
    .prepare(
      `SELECT qid, correct, created_at t FROM mcq_attempts WHERE user_id = @uid AND correct IS NOT NULL AND source IN ('bank', 'recall', 'ai') AND created_at >= @since AND created_at < @cut
       UNION ALL SELECT a.item_id, a.correct, a.answered_at FROM exam_answers a JOIN exams e ON e.id = a.exam_id
         WHERE e.user_id = @uid AND e.mode != 'toacs' AND a.correct IS NOT NULL AND a.answered_at >= @since AND a.answered_at < @cut`,
    )
    .all({ uid, since: t - 8 * HALF_LIFE * DAY, cut }) as { qid: string; correct: number; t: number }[]) {
    if (!mcqById.has(a.qid)) continue;
    add(mcqTopics.get(a.qid), a.correct ? 1 : 0, 1, a.t, a.correct ? undefined : 'wrong');
  }
  for (const a of db
    .prepare(
      `SELECT a.item_id file, a.choice, a.answered_at t FROM exam_answers a JOIN exams e ON e.id = a.exam_id
       WHERE e.user_id = ? AND e.mode = 'toacs' AND a.choice IN ('got', 'partial', 'missed') AND a.answered_at < ?`,
    )
    .all(uid, cut) as { file: string; choice: string; t: number }[])
    add(
      stationTopics(a.file),
      a.choice === 'got' ? 1 : a.choice === 'partial' ? 0.5 : 0,
      1,
      a.t,
      a.choice === 'missed' ? 'missed' : undefined,
    );

  // Fix-it checks, self-tests and weak marks.
  for (const [slug, at] of fixed) add([slug], 1, 3, at);
  for (const s of db.prepare('SELECT fact_id, knew, at FROM self_tests WHERE user_id = ? AND at < ?').all(uid, cut) as {
    fact_id: string;
    knew: number;
    at: number;
  }[])
    add(factTopics.get(s.fact_id), s.knew ? 1 : 0, 0.7, s.at, s.knew ? undefined : 'missed');
  for (const m of db
    .prepare(
      "SELECT item_type, item_id, created_at t FROM marks WHERE user_id = ? AND kind = 'weak' AND created_at < ?",
    )
    .all(uid, cut) as { item_type: string; item_id: string; t: number }[])
    add(
      m.item_type === 'topic'
        ? topicFacts.has(m.item_id)
          ? [m.item_id]
          : []
        : m.item_type === 'mcq'
          ? mcqTopics.get(m.item_id)
          : factTopics.get(m.item_id),
      0,
      1.5,
      m.t,
      'marked',
    );

  const out = new Map<string, TopicMastery>();
  for (const tp of topics) {
    const a = acc.get(tp.slug),
      p = prior(conf[tp.system]);
    const sum = (a?.sum ?? 0) + p * PRIOR_WEIGHT,
      w = (a?.w ?? 0) + PRIOR_WEIGHT;
    out.set(tp.slug, {
      slug: tp.slug,
      mastery: Math.round((sum / w) * 1000) / 1000,
      evidence: Math.round((a?.w ?? 0) * 100) / 100,
      against: Math.round((a?.against ?? 0) * 100) / 100,
      lapses: a?.lapses ?? 0,
      again: a?.again ?? 0,
      wrong: a?.wrong ?? 0,
      marked: a?.marked ?? 0,
      missed: a?.missed ?? 0,
      fixedAt: fixed.get(tp.slug) ?? null,
    });
  }
  return out;
}

/** Topics the model says are weak: low mastery backed by real evidence against them, worst first. */
export function weakFromModel(uid: number, limit = 8) {
  const m = topicMastery(uid);
  return [...m.values()]
    .filter((x) => x.against >= 0.5 && x.mastery < WEAK_BELOW)
    .map((x) => {
      const t = topicBySlug.get(x.slug)!;
      const reason = [
        x.lapses && plural(x.lapses, 'lapsed card'),
        x.again && plural(x.again, 'Again rating'),
        x.wrong && plural(x.wrong, 'wrong MCQ'),
        x.missed && `${x.missed} missed`,
        x.marked && (x.marked === 1 ? 'marked weak' : `${x.marked} weak marks`),
      ]
        .filter(Boolean)
        .join(', ');
      const drill = (topicFacts.get(x.slug) ?? []).find((id) => cardByFact.has(id)) ?? null;
      return {
        slug: x.slug,
        title: t.title,
        system: t.system,
        systemLabel: SYSTEMS[t.system]?.label ?? t.system,
        href: `/study/${t.system}/${x.slug}`,
        mastery: x.mastery,
        // Higher is weaker; kept for callers that rank by it.
        score: Math.round((1 - x.mastery) * x.against * 100) / 10,
        reason: reason || 'recent evidence is against it',
        drill,
      };
    })
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
    .slice(0, limit);
}

/** "Knew it" or "Didn't" on a revealed point or Quick check card. False for an unknown fact. */
export function recordSelfTest(uid: number, factId: unknown, knew: unknown) {
  if (typeof factId !== 'string' || !factTopics.has(factId) || typeof knew !== 'boolean') return false;
  db.prepare('INSERT INTO self_tests (user_id, fact_id, knew, at) VALUES (?, ?, ?, ?)').run(
    uid,
    factId,
    knew ? 1 : 0,
    now(),
  );
  return true;
}

/** How long the due backlog takes at the student's pace with this many minutes a day. */
export function backlog(uid: number, minutes: number, perMinute = 7) {
  const due = (
    db.prepare('SELECT COUNT(*) n FROM srs_cards WHERE user_id = ? AND due <= ?').get(uid, now()) as {
      n: number;
    }
  ).n;
  const perDay = Math.max(1, Math.round(minutes * perMinute));
  return { due, perDay, days: Math.max(due ? 1 : 0, Math.ceil(due / perDay)) };
}

export type Phase = 'build' | 'consolidate' | 'taper';
/**
 * The run-up to the exam: build (learn new cards), consolidate (the last 14 days: reviews, mistakes, questions) and
 * taper (the last 3: light review only), with this week's new-card target per system so the deck is learned before
 * consolidation starts. Null without an exam date.
 */
export function roadmap(uid: number, t = now()) {
  const g = getGoals(uid),
    days = daysUntil(g.examDate);
  if (days === null || days < 0) return null;
  const phase: Phase = days <= 3 ? 'taper' : days <= 14 ? 'consolidate' : 'build';
  const started = new Set(
    (
      db.prepare("SELECT fact_id FROM srs_cards WHERE user_id = ? AND fact_id NOT LIKE 'U%'").all(uid) as {
        fact_id: string;
      }[]
    ).map((r) => r.fact_id),
  );
  const left = new Map<string, number>();
  for (const f of facts)
    if (cardByFact.has(f.id) && !started.has(f.id)) left.set(f.system, (left.get(f.system) ?? 0) + 1);
  const weeks = Math.max(1, Math.ceil((days - 14) / 7));
  const weekly =
    phase === 'build'
      ? systemOrder
          .filter((s) => left.get(s))
          .map((s) => ({
            key: s,
            label: SYSTEMS[s]?.label ?? s,
            left: left.get(s)!,
            target: Math.min(left.get(s)!, Math.ceil(left.get(s)! / weeks)),
          }))
      : [];
  const at = (d: number) => dayKey(t + d * DAY);
  return {
    phase,
    days,
    phases: [
      { key: 'build' as const, label: 'Build', from: at(0), to: at(Math.max(0, days - 15)), on: phase === 'build' },
      {
        key: 'consolidate' as const,
        label: 'Consolidate',
        from: at(Math.max(0, days - 14)),
        to: at(Math.max(0, days - 4)),
        on: phase === 'consolidate',
      },
      { key: 'taper' as const, label: 'Taper', from: at(Math.max(0, days - 3)), to: at(days), on: phase === 'taper' },
    ],
    weekly,
    newThisWeek: weekly.reduce((n, w) => n + w.target, 0),
  };
}

const BINS = [0, 0.2, 0.4, 0.6, 0.8, 1.0001];
/**
 * Admin check: does the model predict what students answer next better than plain accuracy does? For each past-paper
 * answer in the last `days` days (the most recent `maxDays` student-days of them), the model as it stood at the start
 * of that day predicts the chance of a right answer from the question's topics; plain accuracy is the share of the
 * student's earlier answers on those topics they got right (their overall share without any, then one half). The class
 * average is the floor to beat. Lower Brier scores are better; the bins show how well the model's chances hold up.
 */
export function modelCheck(o: { days?: number; maxDays?: number } = {}) {
  const t = now(),
    since = t - (o.days ?? 60) * DAY,
    maxDays = o.maxDays ?? 150;
  const rows = (
    db
      .prepare(
        "SELECT user_id uid, qid, correct, created_at t FROM mcq_attempts WHERE correct IS NOT NULL AND source IN ('bank', 'quiz', 'exam') ORDER BY created_at, id",
      )
      .all() as { uid: number; qid: string; correct: number; t: number }[]
  ).filter((r) => mcqTopics.get(r.qid)?.length);
  // Plain accuracy from everything before each answer.
  const seen = new Map<string, [number, number]>();
  const plain = rows.map((r) => {
    const slugs = mcqTopics.get(r.qid)!;
    let right = 0,
      n = 0;
    for (const s of slugs) {
      const [a, b] = seen.get(`${r.uid}|${s}`) ?? [0, 0];
      right += a;
      n += b;
    }
    const [ar, an] = seen.get(`${r.uid}|*`) ?? [0, 0];
    for (const k of [...slugs.map((s) => `${r.uid}|${s}`), `${r.uid}|*`]) {
      const v = seen.get(k) ?? [0, 0];
      seen.set(k, [v[0] + r.correct, v[1] + 1]);
    }
    return n ? right / n : an ? ar / an : 0.5;
  });
  // The model as of the start of each student-day, most recent days first.
  const days = new Map<string, number[]>();
  rows.forEach((r, i) => {
    if (r.t < since) return;
    const k = `${r.uid}|${dayStart(r.t)}`;
    (days.get(k) ?? days.set(k, []).get(k)!).push(i);
  });
  const picked = [...days].sort((a, b) => Number(b[0].split('|')[1]) - Number(a[0].split('|')[1])).slice(0, maxDays);
  const scored: { i: number; model: number }[] = [];
  for (const [k, idx] of picked) {
    const [uid, d] = k.split('|').map(Number);
    const m = topicMastery(uid, d, { until: d });
    for (const i of idx) {
      const slugs = mcqTopics.get(rows[i].qid)!;
      scored.push({ i, model: slugs.reduce((a, s) => a + (m.get(s)?.mastery ?? 0.5), 0) / slugs.length });
    }
  }
  const n = scored.length,
    base = n ? scored.reduce((a, x) => a + rows[x.i].correct, 0) / n : 0;
  const brier = (p: (x: (typeof scored)[number]) => number) =>
    n ? Math.round((scored.reduce((a, x) => a + (p(x) - rows[x.i].correct) ** 2, 0) / n) * 1000) / 1000 : 0;
  return {
    answers: n,
    students: new Set(scored.map((x) => rows[x.i].uid)).size,
    brier: { model: brier((x) => x.model), plain: brier((x) => plain[x.i]), base: brier(() => base) },
    bins: BINS.slice(0, -1).map((from, b) => {
      const inBin = scored.filter((x) => x.model >= from && x.model < BINS[b + 1]);
      const avg = (f: (x: (typeof scored)[number]) => number) =>
        inBin.length ? Math.round((inBin.reduce((a, x) => a + f(x), 0) / inBin.length) * 100) / 100 : null;
      return {
        from,
        to: Math.min(1, BINS[b + 1]),
        n: inBin.length,
        predicted: avg((x) => x.model),
        observed: avg((x) => rows[x.i].correct),
      };
    }),
  };
}
