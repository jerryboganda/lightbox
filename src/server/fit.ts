// Flashcard timing fitted to each student: how long a card lasts after its first rating (FSRS's initial stability,
// w[0..3] for Again, Hard, Good and Easy). The rest of the FSRS parameters keep their defaults, which need far more
// reviews than one student makes to move. Each first rating's stability is the one that best explains whether the
// next review on a later day was remembered, pulled toward the default until there is plenty of evidence.
import { default_w, forgetting_curve, Rating } from 'ts-fsrs';
import { db, now } from './db';
import { getProfile, setPrefs } from './profile';
import { DAY, dayKey } from '../lib/time';

const MIN_REVIEWS = 30; // first reviews with a later follow-up before anything is fitted
const PRIOR = 10; // the default counts as this many reviews' worth of evidence
const REFIT = 7 * DAY;
const LO = 0.05,
  HI = 60; // days: a first rating never promises more than two months

/** Negative log-likelihood of the outcomes if the stability were `s` days. */
function loss(s: number, xs: { t: number; ok: boolean }[]) {
  let l = 0;
  for (const { t, ok } of xs) {
    const r = Math.min(1 - 1e-6, Math.max(1e-6, forgetting_curve(default_w, t, s)));
    l -= ok ? Math.log(r) : Math.log(1 - r);
  }
  return l;
}

/** The stability (days) that best explains the outcomes: golden-section search on log S. */
function best(xs: { t: number; ok: boolean }[]) {
  let a = Math.log(LO),
    b = Math.log(HI);
  const g = (Math.sqrt(5) - 1) / 2;
  let c = b - g * (b - a),
    d = a + g * (b - a);
  for (let i = 0; i < 60; i++) {
    if (loss(Math.exp(c), xs) < loss(Math.exp(d), xs)) b = d;
    else a = c;
    c = b - g * (b - a);
    d = a + g * (b - a);
  }
  return Math.exp((a + b) / 2);
}

/** Each card's first rating, and whether it was remembered at the next review on a later day (and how many days on). */
function firstReviews(uid: number) {
  const rows = db
    .prepare('SELECT fact_id, rating, reviewed_at FROM srs_log WHERE user_id = ? ORDER BY fact_id, reviewed_at, id')
    .all(uid) as { fact_id: string; rating: number; reviewed_at: number }[];
  const out: { first: number; t: number; ok: boolean }[] = [];
  for (let i = 0; i < rows.length;) {
    let j = i + 1;
    while (j < rows.length && rows[j].fact_id === rows[i].fact_id) j++;
    const first = rows[i],
      next = rows.slice(i + 1, j).find((r) => dayKey(r.reviewed_at) !== dayKey(first.reviewed_at));
    if (next)
      out.push({
        first: first.rating,
        t: (next.reviewed_at - first.reviewed_at) / DAY,
        ok: next.rating > Rating.Again,
      });
    i = j;
  }
  return out;
}

/** Fits w[0..3] from the student's reviews and saves it; null (and nothing saved) without enough reviews. */
export function fitMemory(uid: number) {
  const xs = firstReviews(uid);
  if (xs.length < MIN_REVIEWS) return null;
  const w = [Rating.Again, Rating.Hard, Rating.Good, Rating.Easy].map((r, i) => {
    const mine = xs.filter((x) => x.first === r);
    if (!mine.length) return default_w[i];
    const s = Math.log(best(mine)),
      d = Math.log(default_w[i]);
    return Math.round(Math.exp((mine.length * s + PRIOR * d) / (mine.length + PRIOR)) * 1000) / 1000;
  });
  for (let i = 1; i < 4; i++) w[i] = Math.max(w[i], w[i - 1]); // Again ≤ Hard ≤ Good ≤ Easy
  setPrefs(uid, { fsrs: { w, n: xs.length, at: now() } });
  return w;
}

/** The student's fitted w[0..3], refitted at most weekly; the defaults until there are enough reviews. */
export function memoryOf(uid: number): number[] {
  const f = getProfile(uid).prefs.fsrs;
  if (!f || now() - f.at > REFIT) return fitMemory(uid) ?? f?.w ?? default_w.slice(0, 4);
  return f.w;
}

/** Full FSRS parameters with the student's fitted first four. */
export const paramsWith = (w4: number[]) => [...w4, ...default_w.slice(4)];
