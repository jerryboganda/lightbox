// Finding a saved highlight's words in the page text again, also after a content update has changed the note.
// Three tries, each looser: the exact words (the best-matching occurrence by context), the same words with spacing,
// case and quote marks ignored, then the closest run of words when most of them are still there.
export interface Anchor {
  quote: string;
  prefix: string;
  suffix: string;
}
/** Where the words are now. `exact` is false when the saved quote no longer matches and is worth re-saving. */
export interface Found {
  start: number;
  end: number;
  exact: boolean;
}

const MIN_WORDS = 4; // fewer words than this are too easy to match by accident
const KEEP = 0.75; // share of the quote's words that must still be there, in order

function exactly(text: string, h: Anchor) {
  let best = -1,
    score = -1;
  for (let i = text.indexOf(h.quote); i >= 0; i = text.indexOf(h.quote, i + 1)) {
    let sc = 0;
    for (let k = 1; k <= h.prefix.length && text[i - k] === h.prefix[h.prefix.length - k]; k++) sc++;
    for (let k = 0, e = i + h.quote.length; k < h.suffix.length && text[e + k] === h.suffix[k]; k++) sc++;
    if (sc > score) {
      score = sc;
      best = i;
    }
  }
  return best;
}

const QUOTES = /['"‘’“”`]/;
/** Lower case, one space for any run of whitespace, quote marks dropped; `map` points back into the original. */
function squash(s: string) {
  let out = '';
  const map: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (QUOTES.test(c)) continue;
    if (/\s/.test(c)) {
      if (out && out[out.length - 1] !== ' ') {
        out += ' ';
        map.push(i);
      }
      continue;
    }
    out += c.toLowerCase().replace(/[–—]/, '-');
    map.push(i);
  }
  return { out, map };
}

const WORD = /[\p{L}\p{N}]+/gu;
const wordsOf = (s: string) =>
  [...s.matchAll(WORD)].map((m) => ({ w: m[0].toLowerCase(), s: m.index!, e: m.index! + m[0].length }));

/** Length of the longest common subsequence of two word lists. */
function lcs(a: string[], b: string[]) {
  let prev = new Array(b.length + 1).fill(0);
  for (const x of a) {
    const cur = [0];
    for (let j = 0; j < b.length; j++) cur.push(x === b[j] ? prev[j] + 1 : Math.max(prev[j + 1], cur[j]));
    prev = cur;
  }
  return prev[b.length];
}

function closest(text: string, quote: string): Found | null {
  const q = wordsOf(quote).map((x) => x.w);
  if (q.length < MIN_WORDS) return null;
  const t = wordsOf(text);
  const want = new Map<string, number>();
  for (const w of q) want.set(w, (want.get(w) ?? 0) + 1);
  // Slide a window as long as the quote and count shared words; refine the best window with an in-order match.
  const have = new Map<string, number>();
  let shared = 0,
    best = -1,
    bestShared = 0;
  const add = (w: string, d: number) => {
    const before = Math.min(have.get(w) ?? 0, want.get(w) ?? 0);
    have.set(w, (have.get(w) ?? 0) + d);
    shared += Math.min(have.get(w)!, want.get(w) ?? 0) - before;
  };
  for (let i = 0; i < t.length; i++) {
    add(t[i].w, 1);
    if (i >= q.length) add(t[i - q.length].w, -1);
    const start = Math.max(0, i - q.length + 1);
    if (shared > bestShared) {
      bestShared = shared;
      best = start;
    }
  }
  if (best < 0 || bestShared < q.length * KEEP) return null;
  // Let the run grow or shrink by two words at either end, then trim it to start and end on shared words.
  let pick: { a: number; b: number; score: number } | null = null;
  for (let a = Math.max(0, best - 2); a <= best + 2 && a < t.length; a++)
    for (let b = Math.min(t.length, best + q.length + 2); b >= a + MIN_WORDS && b >= best + q.length - 2; b--) {
      const run = t.slice(a, b).map((x) => x.w);
      const score = lcs(q, run) - Math.abs(run.length - q.length) * 0.01;
      if (!pick || score > pick.score) pick = { a, b, score };
    }
  if (!pick || pick.score < q.length * KEEP) return null;
  let { a, b } = pick;
  while (a < b - 1 && !want.has(t[a].w)) a++;
  while (b > a + 1 && !want.has(t[b - 1].w)) b--;
  return { start: t[a].s, end: t[b - 1].e, exact: false };
}

export function locate(text: string, h: Anchor): Found | null {
  if (h.quote.trim().length < 2) return null;
  const i = exactly(text, h);
  if (i >= 0) return { start: i, end: i + h.quote.length, exact: true };
  const nt = squash(text),
    nq = squash(h.quote).out.trim();
  const j = nq ? nt.out.indexOf(nq) : -1;
  if (j >= 0) return { start: nt.map[j], end: nt.map[j + nq.length - 1] + 1, exact: false };
  return closest(text, h.quote);
}
