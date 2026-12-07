// Pre-generating shared AI answers (topic aids, fact explanations, mistake explanations), so students open them at
// once. An admin starts it with a limit; it runs one answer at a time (leaving the other slot for students), at
// night (1 to 6 am Pakistan time) unless started "now", skips what already exists (so it can resume), and uses no
// one's daily requests.
import { facts, mcqs, topics } from '../lib/data';
import { isContested } from '../lib/quiz';
import { hourOfDay } from '../lib/time';
import { AiError, isShared, prewarmOne, type SharedKind } from './ai';
import { topicFacts } from './analytics';
import { db } from './db';
import { log } from './log';

export const PREWARM_KINDS = ['aid', 'explain', 'mistake'] as const;
const AID_KINDS = ['recap', 'mnemonic', 'examined'] as const;

/** Every shared answer the class does not have yet, of the given kinds. */
export function prewarmTargets(kinds: readonly SharedKind[]): { kind: SharedKind; ref: string }[] {
  const all: { kind: SharedKind; ref: string }[] = [];
  if (kinds.includes('aid'))
    for (const t of topics)
      if (topicFacts.get(t.slug)?.length) for (const k of AID_KINDS) all.push({ kind: 'aid', ref: `${t.slug}:${k}` });
  if (kinds.includes('explain')) for (const f of facts) all.push({ kind: 'explain', ref: f.id });
  if (kinds.includes('mistake'))
    for (const m of mcqs)
      if (m.key && Object.hasOwn(m.options, m.key) && !isContested(m.verdict))
        for (const c of Object.keys(m.options)) if (c !== m.key) all.push({ kind: 'mistake', ref: `${m.qid}:${c}` });
  // A kind with no cache entries needs no prompt construction or per-answer cache lookup.
  const cachedKinds = new Set(
    (db.prepare('SELECT DISTINCT kind FROM ai_cache').all() as { kind: string }[]).map(({ kind }) => kind),
  );
  return all.filter((x) => !cachedKinds.has(x.kind) || !isShared(x.kind, x.ref));
}

const state = {
  running: false,
  kinds: [] as SharedKind[],
  total: 0,
  done: 0,
  failed: 0,
  waiting: false,
  stop: false,
  startedAt: 0,
  finishedAt: 0,
  error: '',
};
export const prewarmStatus = () => ({ ...state });
export const stopPrewarm = () => {
  state.stop = true;
};
const offPeak = () => {
  const h = hourOfDay();
  return h >= 1 && h < 6;
};

/** Runs the job to the end (callers that should not wait leave the promise). False if one is already running. */
export async function runPrewarm(uid: number, o: { kinds: SharedKind[]; limit: number; now?: boolean }) {
  if (state.running) return false;
  Object.assign(state, {
    running: true,
    kinds: o.kinds,
    total: 0,
    done: 0,
    failed: 0,
    waiting: false,
    stop: false,
    startedAt: Date.now(),
    finishedAt: 0,
    error: '',
  });
  try {
    const list = prewarmTargets(o.kinds).slice(0, Math.max(1, Math.min(2000, o.limit)));
    state.total = list.length;
    for (const t of list) {
      while (!o.now && !offPeak() && !state.stop) {
        state.waiting = true;
        await new Promise((r) => setTimeout(r, 60_000));
      }
      state.waiting = false;
      if (state.stop) break;
      try {
        if (isShared(t.kind, t.ref))
          state.done++; // a student opened it meanwhile
        else if (await prewarmOne(uid, t.kind, t.ref)) state.done++;
        else state.failed++;
      } catch (e) {
        state.failed++;
        if (e instanceof AiError && e.status === 503) {
          state.error = e.message;
          break;
        }
      }
    }
  } finally {
    state.running = false;
    state.waiting = false;
    state.finishedAt = Date.now();
    log('info', 'ai', { message: `pre-generation finished: ${state.done} made, ${state.failed} failed` });
  }
  return true;
}
