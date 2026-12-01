import { db, now } from './db';
import { cards, SYSTEMS, systemOrder, topics } from '../lib/data';
import { matcher } from '../lib/quiz';
import { plural } from '../lib/text';
import { dayKey, daysUntil } from '../lib/time';
import { factSystem, fixRechecks, getGoals, SHORT, weakOnly } from './analytics';
import { mine, pool } from './exams';
import { dueMistakes } from './mistakes';
import { recallDue } from './recall';
import { aiDue } from './ai-practice';
import { byConfidence, getProfile } from './profile';
import { srsQueue } from './progress';
import { backlog } from './learner';
import { classTraps } from './class';

// "What should I do today?": turns a time budget into an ordered list of steps that each open a ready session.
// The day's plan is kept (table plans) and each step ticks itself off from real work; sessions (quiz, TOACS) are
// created only when the student presses Start on a step.
export const BUDGETS = [15, 30, 60, 90] as const;
export const MINUTES = { min: 10, max: 240 } as const;
const RATE = { review: 7, fresh: 3, mcq: 1, mistake: 1.2 }; // items per minute until there is enough history
const clampMinutes = (m: number) => Math.max(MINUTES.min, Math.min(MINUTES.max, Math.round(m) || 30));

export type Start = { type: 'exam'; body: Record<string, unknown> } | { type: 'toacs'; fields: Record<string, string> };
export interface Step {
  id: string;
  kind: 'review' | 'mistakes' | 'new' | 'quiz' | 'read' | 'toacs';
  title: string;
  detail: string;
  minutes: number;
  href?: string;
  start?: Start;
  /** How many cards or questions the step asks for, and which questions when they are known. */
  n?: number;
  ids?: string[];
  /** Filled on read: how many are done since the plan was made, and whether the step is finished. */
  done?: number;
  complete?: boolean;
  /** Finished under an earlier plan today (the budget changed). */
  carried?: boolean;
}
export type Pace = ReturnType<typeof pace>;
export interface Plan {
  minutes: number;
  used: number;
  focus: { system: string; label: string; why: string } | null;
  examDays: number | null;
  steps: Step[];
  pace?: { cards: number; mcqs: number; personal: boolean };
  /** One sentence on what to do now and why. */
  coach?: string;
}

const median = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1];
const round1 = (n: number) => Math.round(n * 10) / 10;
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

/** Items per minute from this student's own last 300 cards and answers; the defaults until 30 of each. */
export function pace(uid: number) {
  const cardMs = (
    db.prepare('SELECT ms FROM srs_log WHERE user_id = ? AND ms > 0 ORDER BY reviewed_at DESC LIMIT 300').all(uid) as {
      ms: number;
    }[]
  ).map((r) => r.ms);
  const answerMs = (
    db
      .prepare(
        `SELECT ms, t FROM (
           SELECT ms, created_at t FROM mcq_attempts WHERE user_id = @uid AND ms > 0 AND source IN ('bank', 'recall', 'ai')
           UNION ALL SELECT a.ms, a.answered_at FROM exam_answers a JOIN exams e ON e.id = a.exam_id
             WHERE e.user_id = @uid AND a.ms > 0 AND e.mode != 'toacs')
         ORDER BY t DESC LIMIT 300`,
      )
      .all({ uid }) as { ms: number }[]
  ).map((r) => r.ms);
  const review = cardMs.length >= 30 ? round1(clamp(60_000 / median(cardMs), 3, 15)) : RATE.review;
  const mcq = answerMs.length >= 30 ? round1(clamp(60_000 / median(answerMs), 0.3, 3)) : RATE.mcq;
  return {
    review,
    fresh: cardMs.length >= 30 ? round1(clamp(review * (RATE.fresh / RATE.review), 1, 6)) : RATE.fresh,
    mcq,
    mistake: round1(mcq * (RATE.mistake / RATE.mcq)),
    personal: cardMs.length >= 30 || answerMs.length >= 30,
  };
}

function pickFocus(uid: number, weak: ReturnType<typeof weakOnly>) {
  const p = getProfile(uid);
  const seen = new Map<string, { seen: number; strong: number }>();
  for (const r of db.prepare('SELECT fact_id, card FROM srs_cards WHERE user_id = ?').all(uid) as {
    fact_id: string;
    card: string;
  }[]) {
    const s = factSystem.get(r.fact_id);
    if (!s) continue;
    const m = seen.get(s) ?? { seen: 0, strong: 0 };
    m.seen++;
    const c = JSON.parse(r.card);
    if (c.state === 2 && c.scheduled_days >= 7) m.strong++;
    seen.set(s, m);
  }
  const total = new Map<string, number>();
  for (const c of cards) {
    const s = factSystem.get(c.factId);
    if (s) total.set(s, (total.get(s) ?? 0) + 1);
  }
  const weakIn = new Map<string, number>();
  for (const w of weak) weakIn.set(w.system, (weakIn.get(w.system) ?? 0) + w.score);
  const maxWeak = Math.max(1, ...weakIn.values());
  // Today's date nudges ties so equal systems rotate instead of the same one winning every day.
  const salt = [...dayKey(now())].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  const scored = systemOrder
    .filter((s) => total.get(s))
    .map((s, i) => {
      const n = total.get(s)!,
        m = seen.get(s) ?? { seen: 0, strong: 0 };
      const conf = p.confidence[s] ?? 3;
      const score =
        0.35 * ((5 - conf) / 4) +
        0.3 * (1 - m.strong / n) +
        0.1 * (1 - m.seen / n) +
        0.25 * ((weakIn.get(s) ?? 0) / maxWeak) +
        ((salt >> i) % 7) / 1000;
      const why =
        (weakIn.get(s) ?? 0) > 0
          ? 'your weak topics cluster here'
          : conf <= 2
            ? `you rated it ${conf}/5`
            : m.seen < n / 4
              ? `only ${m.seen} of ${n} cards started`
              : 'lowest mastery right now';
      return { s, score, why };
    })
    .sort((a, b) => b.score - a.score);
  const top = scored[0] ?? (byConfidence(p)[0] ? { s: byConfidence(p)[0], why: '' } : null);
  return top ? { system: top.s, label: SYSTEMS[top.s]?.label ?? top.s, why: top.why } : null;
}

export function plan(uid: number, minutes: number): Plan {
  const m = clampMinutes(minutes);
  const RATE = pace(uid);
  const goals = getGoals(uid),
    examDays = daysUntil(goals.examDate);
  const weak = weakOnly(uid);
  const focus = pickFocus(uid, weak);
  const sys = focus?.system ?? null,
    short = sys ? (SHORT[sys] ?? focus!.label) : '';
  const q = srsQueue(uid, { system: sys });
  const steps: Step[] = [];
  let left = m;
  const take = (want: number) => {
    const t = Math.max(0, Math.min(left, want));
    left -= t;
    return t;
  };

  // 1. due reviews: the cheapest retention there is, but never more than ~45% of the session
  if (q.due.length) {
    const t = take(Math.min(Math.ceil(q.due.length / RATE.review), Math.ceil(m * 0.45)));
    const n = Math.min(q.due.length, Math.round(t * RATE.review));
    if (n)
      steps.push({
        id: 'review',
        kind: 'review',
        minutes: t,
        n,
        title: `Review ${n} due card${n === 1 ? '' : 's'}`,
        href: `/practice/cards?only=due&limit=${n}`,
        detail:
          q.due.length > n
            ? `${q.due.length - n} more stay due; at your pace the backlog clears in about ${plural(backlog(uid, m * 0.45, RATE.review).days, 'day')}. Most at risk first.`
            : 'Clears every card due now, most at risk first.',
      });
  }
  // 2. mistakes coming back on schedule
  const mist = dueMistakes(uid);
  if (mist.length && left > 0) {
    const n = Math.min(mist.length, m >= 60 ? 8 : 5);
    const t = take(Math.ceil(n / RATE.mistake));
    if (t)
      steps.push({
        id: 'mistakes',
        kind: 'mistakes',
        minutes: t,
        n,
        ids: mist.slice(0, n).map((x) => x.qid),
        title: `Retry ${n} past mistake${n === 1 ? '' : 's'}`,
        href: '/practice/mcq?set=mistakes',
        detail: 'Questions you missed, back on a 1-3-7-21 day schedule. Get them right to clear them.',
      });
  }
  // 2b. recall questions missed before, back on the same schedule
  const rdue = recallDue(uid);
  if (rdue.length && left > 0) {
    const n = Math.min(rdue.length, m >= 60 ? 8 : 5);
    const t = take(Math.ceil(n / RATE.mistake));
    if (t)
      steps.push({
        id: 'recall',
        kind: 'mistakes',
        minutes: t,
        n,
        ids: rdue.slice(0, n),
        title: `Recall ${n} question${n === 1 ? '' : 's'} you missed`,
        href: '/practice/recall?set=due',
        detail: 'Past-paper questions without options: answer, reveal the paper, grade yourself.',
      });
  }
  // 2c. approved AI questions missed before
  const adue = aiDue(uid);
  if (adue.length && left > 0) {
    const n = Math.min(adue.length, 5);
    const t = take(Math.ceil(n / RATE.mistake));
    if (t)
      steps.push({
        id: 'ai',
        kind: 'mistakes',
        minutes: t,
        n,
        ids: adue.slice(0, n).map((id) => `AI-${id}`),
        title: `Retry ${n} AI question${n === 1 ? '' : 's'} you missed`,
        href: '/practice/ai',
        detail: 'Admin-approved AI questions, back on the 1-3-7-21 day schedule.',
      });
  }
  // 3. new cards, from the focus system first
  const close = examDays !== null && examDays >= 0 && examDays <= 14; // last fortnight: consolidate, learn little new
  const taper = examDays !== null && examDays >= 0 && examDays <= 3; // last three days: light review only
  if (q.fresh.length && left > 0 && !close) {
    const t = take(Math.ceil(Math.min(q.fresh.length, (m >= 60 ? 0.25 : 0.3) * m * RATE.fresh) / RATE.fresh));
    const n = Math.min(q.fresh.length, Math.round(t * RATE.fresh));
    if (n)
      steps.push({
        id: 'new',
        kind: 'new',
        minutes: t,
        n,
        title: `Learn ${n} new ${short} card${n === 1 ? '' : 's'}`.replace('  ', ' '),
        href: `/practice/cards?only=new&limit=${n}${sys ? `&sys=${sys}` : ''}`,
        detail: focus ? `Focus: ${focus.label}, because ${focus.why}.` : 'Next cards in the deck.',
      });
  }
  // 4. a short quiz: unanswered questions in the focus system, else anything keyed in it, else anything keyed
  if (left >= 4) {
    const my = mine(uid);
    const tries = [
      { systems: sys ? [sys] : [], history: 'unanswered' as const, label: `${short} questions you have not tried` },
      { systems: sys ? [sys] : [], history: 'any' as const, label: `${short} questions` },
      { systems: [], history: 'unanswered' as const, label: 'questions you have not tried' },
      { systems: [], history: 'any' as const, label: 'mixed questions' },
    ];
    const want = Math.max(5, Math.min(taper ? 10 : 40, Math.round((close ? 0.6 : 0.4) * m * RATE.mcq)));
    for (const tr of tries) {
      const filters = { papers: [], systems: tr.systems, status: ['keyed' as const], history: tr.history };
      const n = Math.min(want, pool.filter(matcher(filters, my)).length);
      if (n < 3) continue;
      const t = take(Math.ceil(n / RATE.mcq));
      steps.push({
        id: 'quiz',
        kind: 'quiz',
        minutes: t,
        n,
        title: `Answer ${n} ${tr.label}`.replace('  ', ' '),
        detail: 'Keyed questions with instant feedback and the reason behind each key.',
        start: {
          type: 'exam',
          body: {
            mode: 'quiz',
            filters,
            count: n,
            shuffle: true,
            shuffleOptions: false,
            title: `Today's plan · ${n} questions`,
          },
        },
      });
      break;
    }
  }
  // 4b. class traps: questions the class misses most that this student has not answered or last got wrong
  const traps = left >= 4 && !taper ? classTraps(uid) : [];
  if (traps.length) {
    const n = traps.length,
      t = take(Math.ceil(n / RATE.mcq));
    steps.push({
      id: 'traps',
      kind: 'quiz',
      minutes: t,
      n,
      ids: traps.map((x) => x.qid),
      title: `Class traps: ${n} questions the class misses most`,
      detail: `Missed by ${traps[0].pct}% of the class at worst. Know them before the exam does.`,
      start: {
        type: 'exam',
        body: {
          mode: 'quiz',
          filters: { papers: [], systems: [], status: [], history: 'any', qids: traps.map((x) => x.qid) },
          count: n,
          shuffle: true,
          shuffleOptions: false,
          title: `Class traps · ${n} questions`,
        },
      },
    });
  }
  // 5. one topic: Fix-it on the weakest, else a run of short notes not opened yet in the focus system
  if (left >= 4) {
    const visited = new Set(
      (db.prepare("SELECT ref FROM visits WHERE user_id = ? AND kind = 'topic'").all(uid) as { ref: string }[]).map(
        (r) => r.ref,
      ),
    );
    const w = weak[0];
    const unread = topics.filter((t) => t.system === sys && !visited.has(`/study/${t.system}/${t.slug}`));
    const recheck = fixRechecks(uid)[0];
    const pick = recheck
      ? {
          href: `/fix/${recheck.slug}`,
          title: `Re-check: ${recheck.title}`,
          detail: 'You fixed this topic a few days ago. A short check confirms it stuck.',
        }
      : w
        ? {
            href: `/fix/${w.slug}`,
            title: `Fix: ${w.title}`,
            detail: `Weak spot: ${w.reason}. Key points, 10 cards, then 3 questions.`,
          }
        : null;
    const want = m >= 60 ? 10 : 6;
    if (pick) steps.push({ id: 'read', kind: 'read', minutes: take(want), n: 1, ...pick });
    else if (unread.length) {
      // As many short notes as fit the reading time, each sized by its length (about 150 words a minute).
      const run: { href: string; title: string; mins: number }[] = [];
      let mins = 0;
      for (const t of unread) {
        const words = t.sections.reduce((n, s) => n + s.bullets.reduce((k, b) => k + b.text.split(/s+/).length, 0), 0);
        const need = Math.max(1, Math.round(words / 150));
        if (run.length && mins + need > want) break;
        run.push({ href: `/study/${t.system}/${t.slug}`, title: t.title, mins: need });
        mins += need;
        if (run.length >= 5) break;
      }
      steps.push({
        id: 'read',
        kind: 'read',
        minutes: take(Math.min(want, mins)),
        n: run.length,
        ids: run.map((r) => r.href),
        href: run[0].href,
        title: run.length > 1 ? `Read ${run.length} short ${short} notes`.replace('  ', ' ') : `Read: ${run[0].title}`,
        detail:
          run.length > 1
            ? `Not opened yet: ${run.map((r) => r.title).join(', ')}.`
            : 'Not opened yet. Try the quick check at the end.',
      });
    }
  }
  // 6. image stations for longer sessions or when the exam is near
  if (!taper && left >= 8 && (m >= 60 || (examDays !== null && examDays >= 0 && examDays <= 30))) {
    const n = Math.max(5, Math.min(20, Math.round(left * 0.8)));
    const t = take(Math.ceil(n * 1.2));
    steps.push({
      id: 'toacs',
      kind: 'toacs',
      minutes: t,
      n,
      title: `${n} TOACS image stations`,
      detail: '60 seconds each, then self-grade against the caption.',
      start: { type: 'toacs', fields: { count: String(n), seconds: '60', group: '' } },
    });
  }
  return {
    minutes: m,
    used: m - left,
    focus,
    examDays,
    steps,
    pace: { cards: RATE.review, mcqs: RATE.mcq, personal: RATE.personal },
  };
}

const count = (sql: string, ...args: unknown[]) => (db.prepare(sql).get(...args) as { n: number }).n;
const inList = (ids: string[]) => ids.map(() => '?').join(',') || "''";

/** How much of a step is done since `since`, from the cards, answers and visits themselves. */
function progressOf(uid: number, s: Step, since: number): number {
  const ids = s.ids ?? [];
  switch (s.id) {
    case 'review':
      return count(
        `SELECT COUNT(DISTINCT fact_id) n FROM srs_log WHERE user_id = ? AND reviewed_at >= ? AND prev IS NOT NULL
           AND fact_id NOT IN (SELECT fact_id FROM srs_log WHERE user_id = ? AND reviewed_at >= ? AND prev IS NULL)`,
        uid,
        since,
        uid,
        since,
      );
    case 'new':
      return count(
        'SELECT COUNT(DISTINCT fact_id) n FROM srs_log WHERE user_id = ? AND reviewed_at >= ? AND prev IS NULL',
        uid,
        since,
      );
    case 'mistakes':
    case 'recall':
    case 'ai':
      return count(
        `SELECT COUNT(DISTINCT qid) n FROM mcq_attempts WHERE user_id = ? AND created_at >= ? AND qid IN (${inList(ids)})`,
        uid,
        since,
        ...ids,
      );
    case 'traps':
      return count(
        `SELECT COUNT(*) n FROM exam_answers a JOIN exams e ON e.id = a.exam_id
         WHERE e.user_id = ? AND e.started_at >= ? AND a.answered_at IS NOT NULL AND e.mode = 'quiz' AND e.title LIKE 'Class traps%'`,
        uid,
        since,
      );
    case 'quiz':
    case 'toacs':
      return count(
        `SELECT COUNT(*) n FROM exam_answers a JOIN exams e ON e.id = a.exam_id
         WHERE e.user_id = ? AND e.started_at >= ? AND a.answered_at IS NOT NULL AND ${
           s.id === 'quiz' ? "e.mode = 'quiz' AND e.title LIKE 'Today''s plan%'" : "e.mode = 'toacs'"
         }`,
        uid,
        since,
      );
    case 'read': {
      if (s.ids?.length)
        return count(
          `SELECT COUNT(*) n FROM visits WHERE user_id = ? AND at >= ? AND kind = 'topic' AND ref IN (${inList(s.ids)})`,
          uid,
          since,
          ...s.ids,
        );
      const fix = s.href?.match(/^\/fix\/([\w-]+)$/)?.[1];
      return fix
        ? count(
            "SELECT COUNT(*) n FROM exams WHERE user_id = ? AND started_at >= ? AND json_extract(config, '$.fix') = ?",
            uid,
            since,
            fix,
          ) > 0
          ? 1
          : 0
        : count('SELECT COUNT(*) n FROM visits WHERE user_id = ? AND at >= ? AND ref = ?', uid, since, s.href ?? '') > 0
          ? 1
          : 0;
    }
  }
  return 0;
}

const WHY: Record<string, string> = {
  review: 'your due cards: they keep what you already know',
  mistakes: 'the questions you missed before, due again today',
  recall: 'the recall questions you missed, due again today',
  ai: 'the AI questions you missed, due again today',
  new: 'new cards',
  quiz: 'a short quiz with the reason behind each key',
  traps: 'the questions the class misses most',
  read: 'one topic',
  toacs: 'image stations, 60 seconds each',
};

function coachLine(p: Plan) {
  if (!p.steps.length) return 'Nothing is due. A timed exam or the TOACS stations keep you sharp.';
  const left = p.steps.filter((s) => !s.complete);
  if (!left.length) return 'Today’s plan is done. Anything more is a bonus.';
  const next = left[0],
    begun = left.length < p.steps.length;
  const lead = p.examDays !== null && p.examDays >= 0 && p.examDays <= 60 ? `${p.examDays} days to the exam. ` : '';
  const what = next.id === 'new' && p.focus ? `new ${p.focus.label} cards, because ${p.focus.why}` : WHY[next.id];
  const mins = left.reduce((n, s) => n + s.minutes, 0);
  return `${lead}${begun ? 'Next' : 'Start with'} ${what}. About ${mins} min left today.`;
}

function withProgress(uid: number, p: Plan, since: number): Plan {
  const steps = p.steps.map((s) => {
    const done = s.carried ? (s.n ?? 1) : Math.min(s.n ?? 1, progressOf(uid, s, since));
    // A reading run opens the first of its notes not read yet.
    const href =
      s.id === 'read' && s.ids?.length && done < s.ids.length
        ? (s.ids.find(
            (r) =>
              !db
                .prepare("SELECT 1 FROM visits WHERE user_id = ? AND kind = 'topic' AND ref = ? AND at >= ?")
                .get(uid, r, since),
          ) ?? s.href)
        : s.href;
    return { ...s, href, done, complete: !!s.carried || done >= (s.n ?? 1) };
  });
  const out = { ...p, steps };
  return { ...out, coach: coachLine(out) };
}

/**
 * Today's plan for this student. Kept for the day so the steps stay put; a different budget (or rebuild) makes a
 * new one, and steps already finished today stay finished. The default budget is the one from setup.
 */
export function todayPlan(uid: number, minutes?: number, rebuild = false): Plan {
  const day = dayKey(now());
  const row = db.prepare('SELECT minutes, steps, created_at FROM plans WHERE user_id = ? AND day = ?').get(uid, day) as
    { minutes: number; steps: string; created_at: number } | undefined;
  const want = minutes === undefined || !Number.isFinite(minutes) ? null : clampMinutes(minutes);
  if (row && !rebuild && (want === null || want === row.minutes))
    return withProgress(uid, JSON.parse(row.steps) as Plan, row.created_at);
  const old = row ? withProgress(uid, JSON.parse(row.steps) as Plan, row.created_at) : null;
  const p = plan(uid, want ?? row?.minutes ?? getProfile(uid).minutes);
  for (const s of p.steps) if (old?.steps.find((o) => o.id === s.id)?.complete) s.carried = true;
  const t = now();
  db.prepare(
    `INSERT INTO plans (user_id, day, minutes, steps, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id, day) DO UPDATE SET minutes = excluded.minutes, steps = excluded.steps, created_at = excluded.created_at`,
  ).run(uid, day, p.minutes, JSON.stringify(p), t);
  return withProgress(uid, p, t);
}
