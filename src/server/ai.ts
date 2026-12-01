import { createHash, randomUUID } from 'node:crypto';
import MiniSearch from 'minisearch';
import { audit, db, now } from './db';
import { errorText, log } from './log';
import { notify } from './notify';
import { dayKey, DAY, daysUntil } from '../lib/time';
import { text } from '../lib/text';
import {
  factById,
  facts,
  isEditionClash,
  mcqById,
  mcqs,
  SYSTEMS,
  topicBySlug,
  type Fact,
  type Topic,
} from '../lib/data';
import { pageKey } from '../lib/page-key';
import { isContested } from '../lib/quiz';
import { questionFacts } from './qlinks';
import { answerChecks, grounding, type Checks, type Grounded } from '../lib/grounding';
import { expandQuery } from '../lib/synonyms';
import { getGoals, mcqTopics, weakOnly } from './analytics';
import { getProfile } from './profile';
import { dueMistakes } from './mistakes';
import { LIMITS } from './personal';

// AI gateway (OpenCode Go, OpenAI-compatible): grounding on Lightbox facts, per-user daily caps, a global concurrency limit and a shared cache.
export type Kind = 'explain' | 'dispute' | 'tutor' | 'generate' | 'mistake' | 'aid' | 'coach' | 'viva';
export interface Msg {
  role: 'system' | 'user' | 'assistant';
  content: string;
}
export interface Quota {
  used: number;
  cap: number;
}
export interface Cite {
  id: string;
  fact: string;
  label: string;
}
/** Why a request was refused: the daily limit, a busy server, or the member's own answer still running. */
export type AiCode = 'cap' | 'busy' | 'self';
export class AiError extends Error {
  constructor(
    public status: number,
    message: string,
    public quota?: Quota,
    public code?: AiCode,
  ) {
    super(message);
  }
}
/** What a caller sees besides answer text: its place in the queue, or that it joined someone else's request. */
export type Status = { queue: number } | { shared: true };
export type Chunk = string | Status;

/** Tuning knobs; tests shrink the waits. */
export const AI = { concurrent: 2, queueMs: 20_000, queueMax: 8, idleMs: 45_000, history: 12, k: 10, retryMs: 1500 };
/** Thinking effort per feature: quick marking needs little, a tutor answer more, writing exam questions the most. */
const EFFORT: Record<Kind, string> = {
  coach: 'low',
  viva: 'low',
  explain: 'medium',
  dispute: 'medium',
  mistake: 'medium',
  aid: 'medium',
  tutor: 'high',
  generate: 'max',
};
/** Bumped when a feature's prompt changes, so answers made with the old prompt are not served as current. */
const PROMPT_V: Record<Kind, number> = {
  explain: 2,
  dispute: 1,
  mistake: 2,
  aid: 2,
  tutor: 2,
  coach: 2,
  generate: 1,
  viva: 1,
};
export const MSG = {
  off: 'AI is not configured on this server.',
  unavailable: 'AI unavailable.',
  busy: 'AI is busy, try again shortly.',
  silent: 'AI did not answer.',
};
const GO = 'https://opencode.ai/zen/go/v1';
const ZEN = 'https://opencode.ai/zen/v1/chat/completions';
const CACHED = new Set<Kind>(['explain', 'dispute', 'mistake', 'aid']);

// Read per call so a deploy (or a test) can change them without a restart. The key never leaves this module.
const env = () => {
  const cap = Number.parseInt(process.env.AI_DAILY_CAP ?? '', 10);
  return {
    key: (process.env.OPENCODE_API_KEY ?? '').trim(),
    url: `${(process.env.AI_BASE_URL || GO).replace(/\/+$/, '')}/chat/completions`, // AI_BASE_URL: tests only
    model: process.env.AI_MODEL?.trim() || 'deepseek-v4.1-flash',
    // Thinking effort sent as reasoning_effort (Go gateway counts thinking tokens inside max_tokens). Unset: each
    // feature's own (EFFORT); a value applies to every feature; '' omits the hint.
    reasoning: process.env.AI_REASONING?.trim(),
    fallback: process.env.AI_FALLBACK === 'zen' ? process.env.AI_FALLBACK_MODEL?.trim() || '' : '',
    // Providers without token streaming (e.g. UBAG's OpenAI-compatible facade) can disable
    // streaming without changing per-feature `stream` flags.
    stream: (process.env.AI_STREAM ?? 'true').toLowerCase().match(/^1|true|yes|on$/) !== null,
    cap: Number.isFinite(cap) && cap >= 0 ? cap : 30,
  };
};
export const aiEnabled = () => !!env().key;

// ---- quota ----
export function quota(uid: number): Quota {
  const r = db
    .prepare(
      'SELECT u.role, COALESCE(a.n, 0) n FROM users u LEFT JOIN ai_usage a ON a.user_id = u.id AND a.day = ? WHERE u.id = ?',
    )
    .get(dayKey(now()), uid) as { role: string; n: number } | undefined;
  return { used: r?.n ?? 0, cap: env().cap * (r?.role === 'admin' ? 3 : 1) };
}
const charge = (uid: number, day: string, n: number, tokens = 0) =>
  db
    .prepare(
      'INSERT INTO ai_usage (user_id, day, n, tokens) VALUES (?, ?, MAX(0, ?), ?) ON CONFLICT (user_id, day) DO UPDATE SET n = MAX(0, n + ?), tokens = tokens + excluded.tokens',
    )
    .run(uid, day, n, tokens, n);

/** Throws unless AI is configured and the caller has requests left today. */
export function assertReady(uid: number) {
  if (!env().key) throw new AiError(503, MSG.off);
  const q = quota(uid);
  if (q.used >= q.cap)
    throw new AiError(
      429,
      `You have used all ${q.cap} of today's AI requests. They reset at midnight, Pakistan time.`,
      q,
      'cap',
    );
  return q;
}

// ---- concurrency: two requests in flight for the whole server, one per user; others wait in line ----
// ponytail: in-process limiter, like the login throttle; move to SQLite if the app ever runs several replicas.
let inFlight = 0;
const queue: Slot[] = [];
const busyUsers = new Set<number>();

/** A place at the gateway: granted at once or queued. `release` hands it on, however the request ends. */
class Slot {
  granted = false;
  private released = false;
  private wake = () => {};
  constructor() {
    if (inFlight < AI.concurrent) {
      inFlight++;
      this.granted = true;
    } else if (queue.length >= AI.queueMax) throw new AiError(429, MSG.busy, undefined, 'busy');
    else queue.push(this);
  }
  /** 1 when next in line. */
  get position() {
    return queue.indexOf(this) + 1;
  }
  /** Resolves when the slot is granted, the line moves, the caller leaves or `ms` pass. */
  changed(ms: number, signal?: AbortSignal) {
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(t);
        signal?.removeEventListener('abort', done);
        this.wake = () => {};
        resolve();
      };
      const t = setTimeout(done, Math.max(0, ms));
      this.wake = done;
      signal?.addEventListener('abort', done, { once: true });
    });
  }
  release() {
    if (this.released) return;
    this.released = true;
    if (!this.granted) {
      const i = queue.indexOf(this);
      if (i >= 0) queue.splice(i, 1);
    } else {
      const next = queue.shift();
      if (next) {
        next.granted = true;
        next.wake();
      } else inFlight--;
    }
    for (const waiting of queue) waiting.wake();
  }
}

/** Waits for the slot, reporting the place in line; gives up as busy after AI.queueMs. */
async function* queued(slot: Slot, signal?: AbortSignal): AsyncGenerator<Status, void> {
  const until = Date.now() + AI.queueMs;
  let shown = 0;
  while (!slot.granted) {
    signal?.throwIfAborted();
    if (Date.now() >= until) throw new AiError(429, MSG.busy, undefined, 'busy');
    if (slot.position !== shown) {
      shown = slot.position;
      yield { queue: shown };
      continue;
    }
    await slot.changed(until - Date.now(), signal);
  }
}

// One upstream request per shared answer: whoever opens it second waits for the first instead of paying again.
type Shared = { text: string; cut: boolean } | null;
const running = new Map<string, Promise<Shared>>();
function orAbort<T>(p: Promise<T>, signal?: AbortSignal) {
  if (!signal) return p;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

const statusError = (s: number) =>
  s === 429
    ? new AiError(429, MSG.busy, undefined, 'busy')
    : s >= 500
      ? new AiError(502, MSG.silent)
      : new AiError(502, MSG.unavailable);
/** Finish reasons that mean the model said all it meant to; anything else is a cut-off answer. */
const COMPLETE = new Set(['stop', 'end_turn', 'eos']);
export const toAiError = (e: unknown) => (e instanceof AiError ? e : new AiError(504, MSG.silent));

/** The `data:` payloads of a server-sent event stream, whatever the chunking. */
export async function* sseData(body: ReadableStream<Uint8Array>) {
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buf += dec.decode(chunk, { stream: true });
    const lines = buf.split(/\r?\n/);
    buf = lines.pop()!;
    for (const l of lines) if (l.startsWith('data:')) yield l.slice(5).trim();
  }
  if (buf.startsWith('data:')) yield buf.slice(5).trim();
}

export interface CallOpts {
  kind: Kind;
  userId: number;
  session: string;
  messages: Msg[];
  stream?: boolean;
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  fresh?: boolean;
  /** An admin's pre-generation job: no daily cap and no request counted, and it never blocks the admin's own asks. */
  job?: boolean;
}
export interface CallResult {
  text: string;
  cached: boolean;
  /** The model ran out of room or the stream broke off; such answers are never shared. */
  cut?: boolean;
  tokens: number;
  quota: Quota;
  event: number;
}

const cacheKey = (kind: Kind, messages: Msg[]) =>
  createHash('sha256')
    .update(`${kind}|v${PROMPT_V[kind]}|${env().model}|${JSON.stringify(messages)}`)
    .digest('hex');

// ---- telemetry: one row per answered, cached or failed request, for the admin "AI quality" panel. Never breaks a request. ----
const EVENT_DAYS = 90;
function logEvent(uid: number, kind: Kind, e: { cached?: boolean; ok?: boolean; tokens?: number; ms?: number }) {
  try {
    if (Math.random() < 0.02) db.prepare('DELETE FROM ai_events WHERE created_at < ?').run(now() - EVENT_DAYS * DAY);
    return Number(
      db
        .prepare(
          'INSERT INTO ai_events (user_id, kind, cached, ok, tokens, ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(uid, kind, e.cached ? 1 : 0, e.ok === false ? 0 : 1, e.tokens ?? 0, Math.round(e.ms ?? 0), now())
        .lastInsertRowid,
    );
  } catch {
    return 0;
  }
}
/** Records how well an answer stood on the facts and returns that grounding. */
export function markEvent(event: number, answer: string, cites: number, invalid = 0): Grounded {
  const g = grounding(answer, cites, invalid);
  try {
    if (event) db.prepare('UPDATE ai_events SET cites = ?, grounded = ? WHERE id = ?').run(cites, g, event);
  } catch {}
  return g;
}

/** Yields the answer as it arrives (whole when not streaming or cached), plus queue status while waiting, and returns
 *  the full result. Explain, dispute, mistake and topic-aid answers are cached for everyone; `fresh` regenerates.
 *  A request that never produced a word is not counted. */
export async function* callModel(o: CallOpts): AsyncGenerator<Chunk, CallResult> {
  const c = env();
  if (!c.key) throw new AiError(503, MSG.off);
  const ck = CACHED.has(o.kind) ? cacheKey(o.kind, o.messages) : null;
  const ready = (text: string, cut = false): CallResult => ({
    text,
    cached: true,
    ...(cut && { cut }),
    tokens: 0,
    quota: quota(o.userId),
    event: logEvent(o.userId, o.kind, { cached: true }),
  });
  while (ck && !o.fresh) {
    const hit = db.prepare('SELECT body FROM ai_cache WHERE key = ?').get(ck) as { body: string } | undefined;
    if (hit) {
      db.prepare('UPDATE ai_cache SET hits = hits + 1 WHERE key = ?').run(ck);
      yield hit.body;
      return ready(hit.body);
    }
    const other = running.get(ck);
    if (!other) break;
    yield { shared: true };
    const got = await orAbort(other, o.signal);
    if (got) {
      yield got.text;
      return ready(got.text, got.cut);
    }
    // The first request failed or was closed: look again, and ask ourselves if nobody else is.
  }
  const t0 = Date.now();
  if (o.job) {
    if (!c.key) throw new AiError(503, MSG.off);
  } else assertReady(o.userId);
  if (!o.job && busyUsers.has(o.userId))
    throw new AiError(429, 'Wait for your current AI answer to finish.', undefined, 'self');
  const slot = new Slot();
  if (!o.job) busyUsers.add(o.userId);
  const lead = ck !== null && !running.has(ck);
  let settle: (v: Shared) => void = () => {};
  if (lead) running.set(ck, new Promise<Shared>((r) => (settle = r)));
  const day = dayKey(now());
  let out = '',
    tokens = 0,
    charged = false,
    finish: string | null = null,
    ended = false,
    timer: ReturnType<typeof setTimeout> | undefined;
  let idle = new AbortController();
  // No idle abort when streaming is disabled: UBAG-style providers can hold the socket
  // silently (20-40 s) before the first byte, so a 45 s timer would abort a live request.
  const wantStream = c.stream && !!o.stream;
  const bump = wantStream
    ? () => {
        clearTimeout(timer);
        timer = setTimeout(() => idle.abort(), AI.idleMs);
      }
    : () => {};
  try {
    yield* queued(slot, o.signal);
    o.signal?.throwIfAborted(); // the student left while queued: nothing is sent, so nothing is counted
    if (!o.job) {
      charge(o.userId, day, 1);
      charged = true;
    }
    let res: Response | undefined,
      model = c.model,
      err = new AiError(504, MSG.silent),
      limited = false;
    const effort = c.reasoning === undefined ? EFFORT[o.kind] : c.reasoning;
    // Go once more after a short pause when it is busy or down, then fall back to paid Zen only when Go itself
    // failed (5xx or no answer), never on auth or rate limits.
    const tries: [string, string, number][] = [
      [c.url, c.model, 0],
      [c.url, c.model, AI.retryMs],
      ...(c.fallback ? ([[ZEN, c.fallback, 0]] as [string, string, number][]) : []),
    ];
    for (const [url, m, wait] of tries) {
      if (url === ZEN && limited) break;
      if (wait) await new Promise((r) => setTimeout(r, wait));
      o.signal?.throwIfAborted();
      idle = new AbortController();
      bump();
      try {
        const r = await fetch(url, {
          method: 'POST',
          signal: o.signal ? AbortSignal.any([o.signal, idle.signal]) : idle.signal,
          headers: {
            authorization: `Bearer ${c.key}`,
            'content-type': 'application/json',
            'x-opencode-session': o.session,
            'user-agent': 'lightbox-tutor/1.0',
          },
          body: JSON.stringify({
            model: m,
            messages: o.messages,
            stream: c.stream && !!o.stream,
            max_tokens: o.maxTokens ?? 800,
            temperature: o.temperature ?? 0.3,
            response_format: o.kind === 'generate' ? { type: 'json_object' } : undefined,
            ubag_nonce: randomUUID(),
            ...(effort ? { reasoning_effort: effort } : {}),
          }),
        });
        if (r.ok) {
          res = r;
          model = m;
          break;
        }
        r.body?.cancel().catch(() => {});
        err = statusError(r.status);
        limited = r.status === 429;
        if (r.status < 500 && !limited) break;
      } catch (e) {
        if (o.signal?.aborted) throw e;
        err = new AiError(504, MSG.silent);
      }
    }
    if (!res) throw err;
    if (wantStream && res.body) {
      for await (const data of sseData(res.body)) {
        bump();
        if (data === '[DONE]') {
          ended = true;
          break;
        }
        let j: any;
        try {
          j = JSON.parse(data);
        } catch {
          continue;
        }
        if (j.error) throw new AiError(502, MSG.silent);
        if (j.usage?.total_tokens) tokens = j.usage.total_tokens;
        finish = j.choices?.[0]?.finish_reason ?? finish;
        const d = j.choices?.[0]?.delta?.content;
        if (typeof d === 'string' && d) {
          out += d;
          yield d;
        }
      }
    } else {
      const j = (await res.json().catch(() => null)) as any;
      const t = j?.choices?.[0]?.message?.content;
      out = typeof t === 'string' ? t : '';
      tokens = j?.usage?.total_tokens ?? 0;
      finish = j?.choices?.[0]?.finish_reason ?? null;
      ended = true;
      if (out) yield out;
    }
    if (!out.trim()) throw new AiError(502, MSG.silent);
    const cut = finish ? !COMPLETE.has(finish) : !ended;
    if (ck && !cut)
      db.prepare(
        'INSERT OR REPLACE INTO ai_cache (key, kind, model, body, created_at, hits) VALUES (?, ?, ?, ?, ?, 0)',
      ).run(ck, o.kind, model, out, now());
    settle({ text: out, cut });
    return {
      text: out,
      cached: false,
      ...(cut && { cut }),
      tokens,
      quota: quota(o.userId),
      event: logEvent(o.userId, o.kind, { tokens, ms: Date.now() - t0 }),
    };
  } catch (e) {
    if (slot.granted && !o.signal?.aborted) logEvent(o.userId, o.kind, { ok: false, ms: Date.now() - t0 });
    throw o.signal?.aborted ? e : toAiError(e);
  } finally {
    // Closed, failed or stopped before the first word: the request is not counted.
    if (charged && !out) charge(o.userId, day, -1);
    clearTimeout(timer);
    slot.release();
    if (!o.job) busyUsers.delete(o.userId);
    if (lead) {
      running.delete(ck);
      settle(null);
    }
    if (tokens) charge(o.userId, day, 0, tokens);
  }
}

// ---- HTTP helpers ----
export const aiFail = (e: unknown) => {
  if (!(e instanceof AiError) && !(e instanceof Error && e.name === 'AbortError'))
    log('error', 'ai', { message: errorText(e) });
  const x = toAiError(e);
  return Response.json({ error: x.message, quota: x.quota, code: x.code }, { status: x.status });
};
/** An AbortController that follows the client's request. */
export const follow = (signal: AbortSignal) => {
  const ac = new AbortController();
  signal.addEventListener('abort', () => ac.abort(), { once: true });
  return ac;
};

/** Streams a generator as server-sent events: {d} per answer chunk, {queue} or {shared} while waiting, then
 *  {done, ...result} or {error, code}. Errors before the first chunk (no key, cap, busy) become a JSON response. */
export async function sse(
  gen: AsyncGenerator<Chunk, object>,
  ac: AbortController,
  extra: object = {},
): Promise<Response> {
  // Fail fast for auth/cap busy cases so callers still receive a proper status code.
  const first = gen.next();
  const raced = await Promise.race([
    first.then((x) => ({ kind: 'value' as const, v: x })).catch((e) => ({ kind: 'error' as const, e })),
    new Promise<{ kind: 'pending' }>((res) => setTimeout(() => res({ kind: 'pending' }), 5)),
  ]);
  if (raced.kind === 'error') return aiFail(raced.e);
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream({
      async start(c) {
        const send = (o: object) => c.enqueue(enc.encode(`data: ${JSON.stringify(o)}\n\n`));
        // A comment line keeps proxies from idle-closing while a slow provider (UBAG browser jobs: 20-90 s)
        // runs before its first byte, without looking like part of the answer.
        const timer = setInterval(() => {
          try {
            c.enqueue(enc.encode(': ping\n\n'));
          } catch {}
        }, 8000);
        let r: IteratorResult<Chunk, object> = (raced as any).v;
        try {
          // If the generator had not returned yet, await it now.
          if (raced.kind === 'pending') r = await first;
          while (!r.done) {
            send(typeof r.value === 'string' ? { d: r.value } : r.value);
            r = await gen.next();
          }
          send({ done: true, ...r.value, ...extra });
        } catch (e) {
          if (!ac.signal.aborted)
            try {
              const x = toAiError(e);
              send({ error: x.message, code: x.code });
            } catch {}
        } finally {
          clearInterval(timer);
          await gen.return(undefined as never).catch(() => {});
          try {
            c.close();
          } catch {}
        }
      },
      cancel() {
        ac.abort();
      },
    }),
    {
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        'x-accel-buffering': 'no',
      },
    },
  );
}

// ---- grounding ----
const STOP = new Set(
  'a an and are as at be by can do does for from has have how i in is it its me of on or the their there these this to was what when where which who why will with you your about explain tell give list'.split(
    ' ',
  ),
);
let index: MiniSearch | undefined;
const searchIndex = () =>
  (index ??= (() => {
    // The note a fact sits under (section heading and bullet wording) often names it the way a student would ask.
    const notes = new Map<string, string[]>();
    for (const t of topicBySlug.values())
      for (const s of t.sections)
        for (const b of s.bullets)
          for (const id of b.ids) {
            const n = notes.get(id) ?? [];
            if (n.length < 4) n.push(`${s.heading} ${b.text}`);
            notes.set(id, n);
          }
    const ms = new MiniSearch({
      fields: ['fact', 'topics', 'kind', 'system', 'notes'],
      processTerm: (t) => {
        const w = t.toLowerCase();
        return STOP.has(w) ? null : w;
      },
      searchOptions: {
        boost: { fact: 2, topics: 1.5, notes: 1 },
        prefix: (t) => t.length > 3,
        fuzzy: (t) => (t.length > 4 ? 0.2 : false),
      },
    });
    ms.addAll(
      facts.map((f) => ({
        id: f.id,
        fact: f.fact,
        topics: f.topics.map((s) => topicBySlug.get(s)?.title ?? '').join(' '),
        kind: f.kind,
        system: SYSTEMS[f.system]?.label ?? '',
        notes: (notes.get(f.id) ?? []).join(' '),
      })),
    );
    return ms;
  })());
/** Top-k facts for a question; abbreviations and British/American spellings are expanded first. */
export const retrieve = (q: string, k = AI.k): Fact[] =>
  searchIndex()
    .search(expandQuery(q.slice(0, 600)))
    .slice(0, k)
    .map((r) => factById.get(String(r.id))!)
    .filter(Boolean);

/** The facts that really bear on a question: those scoring within reach of the best match, at least `min` and
 *  at most `max`, instead of a fixed ten. */
export const retrieveRelevant = (q: string, min = 3, max = 6): Fact[] => {
  const hits = searchIndex().search(expandQuery(q.slice(0, 600)));
  const best = hits[0]?.score ?? 0;
  return hits
    .filter((h, i) => i < min || h.score >= best * 0.4)
    .slice(0, max)
    .map((r) => factById.get(String(r.id))!)
    .filter(Boolean);
};

export const topicFacts = (t: Topic) =>
  [...new Set(t.sections.flatMap((s) => s.bullets.flatMap((b) => b.ids)))]
    .map((id) => factById.get(id)!)
    .filter(Boolean);
const STATUS: Record<string, string> = {
  cited: 'verified, cited',
  agreed: 'verified',
  unchecked: 'UNCHECKED, not verified',
  disputed: 'DISPUTED, sources disagree',
};
export const factLine = (f: Fact) =>
  `[${f.id}] (${STATUS[f.label] ?? f.label}${isEditionClash(f) ? '; edition clash' : ''}; ${SYSTEMS[f.system]?.label ?? f.system}) ${f.fact}` +
  (f.paperDiffers ? `\n  The paper printed: ${f.paperDiffers}` : '') +
  (f.edition ? `\n  Edition: ${f.edition}` : '');

const ID_RE = /\bF-[A-Z]+-\d{3}[a-z]?\b/g;
/** Fact ids cited in an answer, keeping only real ids that were given to the model. */
export const citeIds = (answer: string, provided: Iterable<string>) => {
  const ok = new Set(provided);
  return [...new Set(answer.match(ID_RE) ?? [])].filter((id) => ok.has(id) && factById.has(id));
};
export const citeInfo = (ids: string[]): Cite[] =>
  ids.flatMap((id) => {
    const f = factById.get(id);
    return f ? [{ id, fact: f.fact, label: f.label }] : [];
  });

/** How an answer stands on the facts it was given: what it cited, whether every cited id was real and given, and
 *  what a reader should double-check (sentences without a citation, numbers in none of the facts). */
export function judge(answer: string, provided: Fact[], event = 0) {
  const ok = provided.map((f) => f.id);
  const ids = citeIds(answer, ok),
    invalid = new Set(answer.match(ID_RE) ?? []).size - ids.length;
  const cites = citeInfo(ids);
  return {
    cites,
    grounded: event ? markEvent(event, answer, cites.length, invalid) : grounding(answer, cites.length, invalid),
    checks: answerChecks(
      answer,
      provided.map((f) => f.fact),
    ) as Checks,
  };
}

export const RULES = `You are Lightbox Tutor, an exam tutor for FCPS-II radiology candidates in Pakistan.
Use ONLY the Lightbox facts provided. Each fact starts with its id in square brackets, then its status.
- Cite the ids you rely on in square brackets right after the sentence, like [F-M-014]. Cite only ids from the provided facts.
- If the facts do not answer the question, say "Not covered in Lightbox notes yet." and suggest what to look up (a textbook chapter or guideline) instead of answering from memory.
- Never invent numbers, statistics, doses, criteria or references.
- When you use a fact marked UNCHECKED or DISPUTED, say so.
- Say only what the facts support. When they are few, a short answer is right; do not pad it.
- Be concise and exam-focused. Plain text only: short paragraphs, "- " bullet lists and **bold** for key terms. No headings, links or HTML, and no table unless the student asks for one (then a Markdown table with | pipes).`;

/** Past-paper questions linked to each fact (src/server/qlinks.ts via the topic map), built on first use. */
let factQs: Map<string, string[]> | undefined;
const pastStems = (qids: string[]) =>
  qids
    .map((q) => mcqById.get(q))
    .filter((m): m is NonNullable<typeof m> => !!m && m.stem.length > 20)
    .slice(0, 4)
    .map((m) => `- ${m.qid}: ${m.stem.replace(/\s+/g, ' ').slice(0, 220)}`)
    .join('\n');
const questionsOnFact = (id: string) => {
  factQs ??= (() => {
    const m = new Map<string, string[]>();
    for (const q of mcqs) for (const f of questionFacts(q.qid)) m.set(f.id, [...(m.get(f.id) ?? []), q.qid]);
    return m;
  })();
  return factQs.get(id) ?? [];
};

/** What every answer reports about its request. */
const outcome = (r: CallResult) => ({ quota: r.quota, ...(r.cut && { cut: true }) });

// ---- explain this fact ----
function explainPrompt(f: Fact) {
  const near = [
    ...facts.filter((x) => x !== f && x.topics.some((s) => f.topics.includes(s))),
    ...facts.filter((x) => x !== f && x.file === f.file && x.unit === f.unit),
  ];
  const rel = [...new Set(near)].slice(0, 10);
  const asked = pastStems(questionsOnFact(f.id));
  const messages: Msg[] = [
    { role: 'system', content: RULES },
    {
      role: 'user',
      content:
        `Fact to explain:\n${factLine(f)}\n\nOther Lightbox facts from the same topic or page:\n${rel.map(factLine).join('\n') || '(none)'}\n\n` +
        (asked ? `Past-paper questions on this fact:\n${asked}\n\n` : '') +
        `Explain fact [${f.id}] to a candidate revising for the exam, in under 160 words, in exactly this shape:
**Why it matters:** one or two sentences.
**How it is examined:** one or two sentences on how MCQs or TOACS stations test it${asked ? ', using the past-paper questions above' : ''}.
**Memory hook:** one short mnemonic or picture to remember it.
**Related:** up to three ids of the other facts above worth revising with it, each in square brackets, or "none".`,
    },
  ];
  return { messages, provided: [f, ...rel] };
}

export async function* explainFact(
  uid: number,
  factId: string,
  fresh = false,
  signal?: AbortSignal,
): AsyncGenerator<
  Chunk,
  { cites: Cite[]; cached: boolean; quota: Quota; grounded: Grounded; checks: Checks; cut?: boolean }
> {
  const f = factById.get(factId);
  if (!f) throw new AiError(404, 'Fact not found.');
  const { messages, provided } = explainPrompt(f);
  // Thinking tokens share max_tokens on the Go gateway, so the ceilings leave room for the reasoning pass.
  const r = yield* callModel({
    kind: 'explain',
    userId: uid,
    session: `lightbox-u${uid}-explain`,
    messages,
    stream: true,
    maxTokens: 1400,
    temperature: 0.2,
    fresh,
    signal,
  });
  return { cached: r.cached, ...outcome(r), ...judge(r.text, provided, r.event) };
}

/** The memory hook from the shared explanation of a fact, if someone already made it; never makes a request. */
export function cachedHook(factId: string): string | null {
  const f = factById.get(factId);
  if (!f) return null;
  const hit = db
    .prepare('SELECT body FROM ai_cache WHERE key = ?')
    .get(cacheKey('explain', explainPrompt(f).messages)) as { body: string } | undefined;
  const line = hit?.body.match(/\*\*Memory hook:\*\*\s*([^\n]+)/)?.[1];
  return line
    ? line
        .replace(ID_CITE, '')
        .replace(/\*\*/g, '')
        .replace(/\s+([.,;])/g, '$1')
        .trim()
        .replace(/[.\s]+$/, '')
    : null;
}
const ID_CITE = /\s*\[F-[A-Z]+-\d{3}[a-z]?(?:\s*,\s*F-[A-Z]+-\d{3}[a-z]?)*\]/g;

// ---- dispute summaries: only the item's recorded fields ----
const lines = (rows: [string, string | undefined][]) =>
  rows
    .filter(([, v]) => v && v.trim())
    .map(([k, v]) => `${k}: ${v!.trim()}`)
    .join('\n');
export function disputeRecord(type: unknown, id: unknown): string | null {
  if (typeof id !== 'string') return null;
  if (type === 'mcq') {
    const m = mcqById.get(id);
    if (!m || !isContested(m.verdict)) return null;
    return lines([
      ['Question', m.stem],
      [
        'Options',
        Object.entries(m.options)
          .map(([k, v]) => `${k}) ${v}`)
          .join('; '),
      ],
      ['Answer key in the paper', m.key],
      ['Key evidence', m.keyEvidence],
      ['Lightbox blind answer', m.myAnswer && `${m.myAnswer}${m.confidence ? ` (${m.confidence} confidence)` : ''}`],
      ['Reason for the blind answer', m.reason],
      ['Verdict', m.verdict],
      ['Evidence', m.evidence],
      ['Reviewer note', m.note],
    ]);
  }
  if (type === 'fact') {
    const f = factById.get(id);
    if (!f || !(f.status === 'disputed' || f.paperDiffers || isEditionClash(f))) return null;
    return lines([
      ['Fact', f.fact],
      ['Status', f.status],
      ['Source text', f.sourceText],
      ['Reviewer note', f.note],
      ['The paper printed', f.paperDiffers],
      ['Edition', f.edition],
    ]);
  }
  return null;
}
const DISPUTE = `You summarise a disputed exam item for FCPS-II radiology candidates.
Use ONLY the record you are given. Do not add outside knowledge, numbers, guidelines or references that are not in it.
In under 150 words, in exactly this shape:
**Side 1:** one position and what in the record supports it.
**Side 2:** the other position and what in the record supports it.
**Why it is unresolved:** one or two sentences.
**For the exam:** only what the record itself advises; if it advises nothing, write "The record gives no advice."
Plain text only, no headings or links.`;

export async function* summariseDispute(
  uid: number,
  type: unknown,
  id: unknown,
  signal?: AbortSignal,
): AsyncGenerator<Chunk, { cached: boolean; quota: Quota; cut?: boolean }> {
  const record = disputeRecord(type, id);
  if (!record) throw new AiError(404, 'That item has no recorded dispute.');
  const r = yield* callModel({
    kind: 'dispute',
    userId: uid,
    session: `lightbox-u${uid}-dispute`,
    stream: true,
    maxTokens: 1200,
    temperature: 0.1,
    signal,
    messages: [
      { role: 'system', content: DISPUTE },
      { role: 'user', content: `Record:\n${record}` },
    ],
  });
  return { cached: r.cached, ...outcome(r) };
}

// ---- explain my mistake: why the key is right and why the chosen option tempts ----
/** Facts from the paper page the question was printed on. */
export const mcqPageFacts = (m: { file: string; unit: number }) =>
  facts.filter((f) => pageKey(f.file, f.unit) === pageKey(m.file, m.unit));

const VERDICT_MEANING: Record<string, string> = {
  'KEY CORRECT': 'the printed key was checked against the sources',
  DISPUTED: 'the sources do not settle the printed key',
  'KEY WRONG': 'the sources contradict the printed key',
};

function mistakePrompt(qid: string, choice: string) {
  const m = mcqById.get(qid);
  if (!m || !m.key || !Object.hasOwn(m.options, m.key)) throw new AiError(404, 'That question has no answer key.');
  if (!Object.hasOwn(m.options, choice) || choice === m.key)
    throw new AiError(400, 'Pick the option you chose, not the key.');
  // The page's facts, then facts about the chosen option (to explain the trap) and about the key.
  const near = [
    ...new Set([
      ...mcqPageFacts(m).slice(0, 10),
      ...retrieve(m.options[choice], 3),
      ...retrieve(`${m.stem} ${m.options[m.key]}`, 6),
    ]),
  ].slice(0, 16);
  const option = (l: string) => (Object.hasOwn(m.options, l) ? `${l}) ${m.options[l]}` : l);
  const record = lines([
    ['Question', m.stem],
    [
      'Options',
      Object.entries(m.options)
        .map(([k, v]) => `${k}) ${v}`)
        .join('; '),
    ],
    ['Printed answer key', option(m.key)],
    ['Answer line in the source', m.keyEvidence],
    ['Student chose', option(choice)],
    ['Review verdict', m.verdict && `${m.verdict} (${VERDICT_MEANING[m.verdict] ?? 'see the note'})`],
    [
      m.notBlind ? `Lightbox's own answer (not blind: ${m.notBlindReason})` : 'Answered without seeing the key',
      m.myAnswer && `${option(m.myAnswer)}${m.confidence ? ` (${m.confidence} confidence)` : ''}. ${m.reason}`,
    ],
    ['Evidence', m.evidence],
    ['Reviewer note', m.note],
  ]);
  const ask = isContested(m.verdict)
    ? `The printed key is ${m.verdict === 'KEY WRONG' ? 'overruled' : 'disputed'}, so do not call it right just because it is printed. A candidate chose ${choice}. In under 170 words, in exactly this shape:
**Printed key:** one sentence on what ${m.key} claims and what supports it.
**What the evidence supports:** one or two sentences on the best-supported answer, using the verdict, evidence, note and facts; say plainly if more than one option is defensible or the question is defective, and where ${choice} stands.
**What to write in the exam:** one line: the letter to choose and why.
Use only the record and the facts, citing facts. If they do not settle a part, say so instead of guessing.`
    : `A candidate chose ${choice} but the key is ${m.key}. In under 150 words, in exactly this shape:
**Why ${m.key} is right:** one or two sentences, citing facts.
**Why ${choice} is tempting:** one sentence on the trap, then why it does not fit this stem.
**Remember:** one short line or mnemonic that separates the two.
Use only the record and the facts. If they do not explain it, say "Not covered in Lightbox notes yet." for that part instead of guessing.`;
  const messages: Msg[] = [
    { role: 'system', content: RULES },
    {
      role: 'user',
      content: `${record}\n\nLightbox facts that may help:\n${near.map(factLine).join('\n') || '(none)'}\n\n${ask}`,
    },
  ];
  return { messages, provided: near };
}

export async function* explainMistake(
  uid: number,
  qid: string,
  choice: string,
  fresh = false,
  signal?: AbortSignal,
): AsyncGenerator<
  Chunk,
  { cites: Cite[]; cached: boolean; quota: Quota; grounded: Grounded; checks: Checks; cut?: boolean }
> {
  const { messages, provided } = mistakePrompt(qid, choice);
  const r = yield* callModel({
    kind: 'mistake',
    userId: uid,
    session: `lightbox-u${uid}-mistake`,
    messages,
    stream: true,
    maxTokens: 1600,
    temperature: 0.2,
    fresh,
    signal,
  });
  return { cached: r.cached, ...outcome(r), ...judge(r.text, provided, r.event) };
}

// ---- tutor chats ----
export const CHAT = { title: 80, text: 2000, chats: 200, messages: 200 };
export interface Chat {
  id: number;
  title: string;
  context: string | null;
  createdAt: number;
  updatedAt: number;
}
export interface ChatMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  cites: Cite[];
  at: number;
  grounded?: Grounded;
  vote?: -1 | 1;
}
const CHAT_COLS = 'id, title, context, created_at createdAt, updated_at updatedAt';
export const listChats = (uid: number) =>
  db
    .prepare(
      `SELECT ${CHAT_COLS} FROM ai_chats WHERE user_id = ? ORDER BY updated_at DESC, id DESC LIMIT ${CHAT.chats}`,
    )
    .all(uid) as Chat[];
export const getChat = (uid: number, id: number) =>
  db.prepare(`SELECT ${CHAT_COLS} FROM ai_chats WHERE id = ? AND user_id = ?`).get(id, uid) as Chat | undefined;
export const chatTopic = (c: Pick<Chat, 'context'>) =>
  c.context?.startsWith('topic:') ? topicBySlug.get(c.context.slice(6)) : undefined;

export function createChat(uid: number, title: unknown, topic: unknown) {
  const t =
    topic === undefined || topic === null || topic === ''
      ? null
      : typeof topic === 'string'
        ? topicBySlug.get(topic)
        : undefined;
  if (t === undefined) return { error: 'Unknown topic.' } as const;
  const name =
    title === undefined || title === ''
      ? (t?.title ?? 'New chat')
      : text(typeof title === 'string' ? title.trim().slice(0, CHAT.title) : title, CHAT.title);
  if (!name) return { error: 'Chat titles can be up to 80 characters.' } as const;
  if ((db.prepare('SELECT COUNT(*) n FROM ai_chats WHERE user_id = ?').get(uid) as { n: number }).n >= CHAT.chats)
    return { error: 'You have 200 chats. Delete some old ones first.' } as const;
  const ts = now();
  return {
    id: Number(
      db
        .prepare('INSERT INTO ai_chats (user_id, title, context, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(uid, name, t ? `topic:${t.slug}` : null, ts, ts).lastInsertRowid,
    ),
  } as const;
}
export function renameChat(uid: number, id: number, title: unknown) {
  const name = text(title, CHAT.title);
  return (
    !!name && db.prepare('UPDATE ai_chats SET title = ? WHERE id = ? AND user_id = ?').run(name, id, uid).changes > 0
  );
}
export const deleteChat = (uid: number, id: number) =>
  db.prepare('DELETE FROM ai_chats WHERE id = ? AND user_id = ?').run(id, uid).changes > 0;
const parseIds = (s: string) => {
  try {
    const a = JSON.parse(s);
    return Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};
export function chatMessages(uid: number, id: number): ChatMessage[] | null {
  if (!getChat(uid, id)) return null;
  return (
    db
      .prepare(
        `SELECT m.id, m.role, m.content, m.cites, m.created_at at, f.vote FROM ai_messages m
      LEFT JOIN ai_feedback f ON f.user_id = ? AND f.kind = 'tutor' AND f.ref = CAST(m.id AS TEXT)
      WHERE m.chat_id = ? ORDER BY m.id`,
      )
      .all(uid, id) as {
      id: number;
      role: 'user' | 'assistant';
      content: string;
      cites: string;
      at: number;
      vote: -1 | 1 | null;
    }[]
  ).map(({ vote, ...m }) => {
    const ids = parseIds(m.cites);
    if (m.role !== 'assistant') return { ...m, cites: citeInfo(ids) };
    const j = judge(m.content, ids.map((id) => factById.get(id)!).filter(Boolean));
    return { ...m, ...j, ...(vote ? { vote } : {}) };
  });
}

/** A few lines about the student for the tutor's prompt, from data already on the server (no extra request). */
function learnerCard(uid: number) {
  const g = getGoals(uid),
    days = daysUntil(g.examDate);
  const weak = weakOnly(uid)
    .slice(0, 4)
    .map((w) => w.title);
  const forgets = [
    ...new Set(
      (
        db
          .prepare(
            "SELECT fact_id FROM srs_cards WHERE user_id = ? AND json_extract(card, '$.lapses') >= 4 ORDER BY json_extract(card, '$.lapses') DESC LIMIT 6",
          )
          .all(uid) as { fact_id: string }[]
      ).flatMap((r) => (factById.get(r.fact_id)?.topics ?? []).map((s) => topicBySlug.get(s)?.title ?? '')),
    ),
  ]
    .filter(Boolean)
    .slice(0, 3);
  const due = (
    db.prepare('SELECT COUNT(*) n FROM srs_cards WHERE user_id = ? AND due <= ?').get(uid, now()) as {
      n: number;
    }
  ).n;
  const parts = [
    days !== null && days >= 0 ? `exam in ${days} days` : 'no exam date set',
    `studies about ${getProfile(uid).minutes} minutes a day`,
    weak.length ? `weak topics: ${weak.join('; ')}` : '',
    forgets.length ? `keeps forgetting cards on ${forgets.join('; ')}` : '',
    `${due} cards and ${dueMistakes(uid).length} past mistakes due`,
  ].filter(Boolean);
  return `\nAbout the student (pitch the answer to them; do not repeat this back): ${parts.join('; ')}.`;
}

// A short question, or one that starts like a follow-up, keeps the facts the last answer cited in view.
const FOLLOW_UP =
  /^(and|but|so|then|also|why|how|what about|what if|what else|and if|is it|is that|does it|does that|it|this|that|they|these|those|more|explain|elaborate|example|give|tell me more)\b/i;

/** Streams the tutor's answer to a new question, or answers the last question again (`retry`). Saves both turns; a stopped answer keeps what was shown. */
export async function* tutorReply(
  uid: number,
  chatId: number,
  input: { text?: unknown; retry?: unknown },
  signal?: AbortSignal,
): AsyncGenerator<
  Chunk,
  { id: number; cites: Cite[]; quota: Quota; grounded: Grounded; checks: Checks; cut?: boolean }
> {
  const chat = getChat(uid, chatId);
  if (!chat) throw new AiError(404, 'Chat not found.');
  // The question is saved before any AI check, so { retry: true } can always answer it later (after a cap, outage or stop).
  const last = db.prepare('SELECT id, role FROM ai_messages WHERE chat_id = ? ORDER BY id DESC LIMIT 1').get(chatId) as
    { id: number; role: string } | undefined;
  let stale = 0; // a retried answer is replaced only once a new one is saved, so a cap or outage cannot lose it
  if (input.retry === true) {
    if (!last) throw new AiError(400, 'There is nothing to answer yet.');
    if (last.role === 'assistant') stale = last.id;
  } else {
    const q = text(input.text, CHAT.text);
    if (!q) throw new AiError(400, `Write a question of up to ${CHAT.text} characters.`);
    if (
      (db.prepare('SELECT COUNT(*) n FROM ai_messages WHERE chat_id = ?').get(chatId) as { n: number }).n >=
      CHAT.messages
    )
      throw new AiError(400, 'This chat is full. Start a new one.');
    db.prepare("INSERT INTO ai_messages (chat_id, role, content, created_at) VALUES (?, 'user', ?, ?)").run(
      chatId,
      q,
      now(),
    );
  }
  const turns = (
    db
      .prepare('SELECT role, content FROM ai_messages WHERE chat_id = ? AND id != ? ORDER BY id DESC LIMIT ?')
      .all(chatId, stale, AI.history + 1) as Msg[]
  ).reverse();
  const question = turns.pop();
  if (question?.role !== 'user') throw new AiError(400, 'There is nothing to answer yet.');
  const topic = chatTopic(chat);
  const prev = [...turns].reverse().find((m) => m.role === 'user')?.content ?? '';
  // Fact ids named in the question (the "Ask AI" button on a highlight adds them) are pinned first, with their source page.
  const pinned = [...new Set(question.content.match(ID_RE) ?? [])]
    .map((id) => factById.get(id))
    .filter((f): f is Fact => !!f)
    .slice(0, 3);
  const pool = new Map<string, Fact>();
  for (const f of pinned) pool.set(f.id, f);
  for (const f of pinned)
    for (const x of facts) if (x.file === f.file && x.unit === f.unit && pool.size < 8) pool.set(x.id, x);
  const ask = question.content.trim();
  // What the last answer cited stays in view: a few facts always, more for a short or follow-up question.
  const before = db
    .prepare(
      "SELECT cites FROM ai_messages WHERE chat_id = ? AND role = 'assistant' AND id != ? ORDER BY id DESC LIMIT 1",
    )
    .get(chatId, stale) as { cites: string | null } | undefined;
  for (const id of parseIds(before?.cites ?? '[]').slice(0, ask.length < 60 || FOLLOW_UP.test(ask) ? 6 : 3)) {
    const f = factById.get(id);
    if (f && pool.size < 12) pool.set(f.id, f);
  }
  for (const f of topic ? topicFacts(topic).slice(0, 10) : []) if (pool.size < 18) pool.set(f.id, f);
  // The question and the one before it, searched together; only the facts that really match go in.
  for (const f of retrieveRelevant(`${question.content} ${prev}`)) if (pool.size < 22) pool.set(f.id, f);
  const line = (f: Fact) =>
    factLine(f) +
    (pinned.includes(f)
      ? `\n  Source: ${f.file} p${f.unit}${f.sources.length ? `; ${f.sources.join('; ')}` : ''}`
      : '');
  const messages: Msg[] = [
    {
      role: 'system',
      content:
        RULES +
        learnerCard(uid) +
        (topic ? `\nThis chat is about the Lightbox topic "${topic.title}".` : '') +
        (pinned.length
          ? `\nThe student selected ${pinned.map((f) => `[${f.id}]`).join(', ')} in their notes: answer about that passage first and use the other facts only as support.`
          : ''),
    },
    ...turns,
    {
      role: 'user',
      content: `Lightbox facts for this question:\n${[...pool.values()].map(line).join('\n') || '(none found)'}\n\nQuestion: ${question.content}`,
    },
  ];
  const save = (body: string) => {
    const ids = citeIds(body, pool.keys());
    if (stale) db.prepare('DELETE FROM ai_messages WHERE id = ?').run(stale);
    db.prepare('UPDATE ai_chats SET updated_at = ? WHERE id = ?').run(now(), chatId);
    return {
      id: Number(
        db
          .prepare(
            "INSERT INTO ai_messages (chat_id, role, content, cites, created_at) VALUES (?, 'assistant', ?, ?, ?)",
          )
          .run(chatId, body, JSON.stringify(ids), now()).lastInsertRowid,
      ),
      cites: citeInfo(ids),
    };
  };
  const it = callModel({
    kind: 'tutor',
    userId: uid,
    session: `lightbox-u${uid}-c${chatId}`,
    messages,
    stream: true,
    maxTokens: 2600,
    temperature: 0.3,
    signal,
  });
  let answer = '',
    saved = false;
  try {
    let r = await it.next();
    while (!r.done) {
      if (typeof r.value === 'string') answer += r.value;
      yield r.value;
      r = await it.next();
    }
    saved = true;
    // A cut-off answer is saved like a stopped one, so it reads as incomplete after a reload too.
    const s = save(r.value.cut ? `${answer.trimEnd()} …` : answer);
    return { ...outcome(r.value), ...judge(answer, [...pool.values()], r.value.event), ...s };
  } finally {
    await it.return(undefined as never); // frees the gateway slot if the student pressed stop
    if (!saved && answer.trim()) save(`${answer.trimEnd()} …`);
  }
}

/**
 * "Save to my notes": appends a tutor answer, labelled as unverified AI, to the member's note on the chat's topic, or
 * on the first fact it cited. Returns where it went, or an error.
 */
export function saveAnswerToNotes(
  uid: number,
  messageId: number,
): { type: 'topic' | 'fact'; id: string; href: string } | { error: string } {
  const m = db
    .prepare(
      "SELECT m.content, m.cites, c.context FROM ai_messages m JOIN ai_chats c ON c.id = m.chat_id WHERE m.id = ? AND m.role = 'assistant' AND c.user_id = ?",
    )
    .get(messageId, uid) as { content: string; cites: string | null; context: string | null } | undefined;
  if (!m) return { error: 'Answer not found.' };
  const topic = m.context?.startsWith('topic:') ? topicBySlug.get(m.context.slice(6)) : undefined;
  const fact = topic
    ? undefined
    : parseIds(m.cites ?? '[]')
        .map((id) => factById.get(id))
        .find(Boolean);
  const target = topic
    ? { type: 'topic' as const, id: topic.slug, href: `/study/${topic.system}/${topic.slug}` }
    : fact
      ? { type: 'fact' as const, id: fact.id, href: `/facts/${fact.id}` }
      : null;
  if (!target) return { error: 'This answer is not about a topic or a cited fact, so copy it instead.' };
  const old = (
    db
      .prepare('SELECT body FROM notes WHERE user_id = ? AND item_type = ? AND item_id = ?')
      .get(uid, target.type, target.id) as { body: string } | undefined
  )?.body;
  const add = `AI tutor (not verified), ${dayKey(now())}:\n${m.content.replace(/\*\*/g, '').trim()}`;
  const body = old ? `${old.trimEnd()}\n\n${add}` : add;
  if (body.length > LIMITS.note)
    return { error: `Your note there is full (${LIMITS.note} characters). Make room first.` };
  const t = now();
  db.prepare(
    `INSERT INTO notes (user_id, item_type, item_id, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, item_type, item_id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at`,
  ).run(uid, target.type, target.id, body, t, t);
  return target;
}

// ---- topic aids: a recap, memory hooks and exam angles per topic, made once and shared with the class ----
export type AidKind = 'recap' | 'mnemonic' | 'examined';
export const AIDS: Record<AidKind, { label: string; ask: string }> = {
  recap: {
    label: '60-second recap',
    ask: `A 60-second recap of this topic for last-minute revision, under 170 words:
- 5 to 7 "- " bullets with the most examinable points, each citing ids in square brackets.
Then **One-liner:** a single sentence that sums the topic up.`,
  },
  mnemonic: {
    label: 'Memory hooks',
    ask: `Up to 4 memory hooks for the facts in this topic that are hardest to remember, under 150 words.
Each as a "- " bullet: **the hook** (a mnemonic, picture or contrast), then what it encodes, citing ids in square brackets.
Only encode facts given above; do not invent a mnemonic for anything they do not say.`,
  },
  examined: {
    label: 'How it is examined',
    ask: `How this topic is likely to be examined in FCPS-II, under 180 words, in exactly this shape:
**MCQ angles:** 2 to 4 "- " bullets on what a stem would test and the trap in it, citing ids.
**TOACS:** 1 to 3 "- " bullets on what an image station would show and the answer expected, citing ids.
**Common traps:** 1 or 2 "- " bullets.
Do not claim any past paper that is not listed above, or how often anything was asked.`,
  },
};
export const isAidKind = (k: unknown): k is AidKind => typeof k === 'string' && Object.hasOwn(AIDS, k);

function aidPrompt(slug: string, kind: AidKind) {
  const t = topicBySlug.get(slug);
  if (!t) throw new AiError(404, 'Topic not found.');
  const fs = topicFacts(t).slice(0, 30);
  if (!fs.length) throw new AiError(400, 'This topic has no facts yet.');
  const asked =
    kind === 'examined' ? pastStems(mcqs.filter((m) => mcqTopics.get(m.qid)?.includes(slug)).map((m) => m.qid)) : '';
  const messages: Msg[] = [
    { role: 'system', content: RULES },
    {
      role: 'user',
      content:
        `Lightbox topic: ${t.title}${t.oneLiner ? ` (${t.oneLiner})` : ''}\nIts facts:\n${fs.map(factLine).join('\n')}\n\n` +
        `These ${fs.length} facts are all the notes have on this topic: use only them, and keep the aid short when they are few.\n` +
        (asked
          ? `Past-paper questions on this topic (real; base the MCQ angles on them and name them by id):\n${asked}\n`
          : '') +
        `\n${AIDS[kind].ask}`,
    },
  ];
  return { messages, provided: fs };
}

/** An aid someone already made, read without a request so the reader can show it straight away. */
export function cachedAid(
  slug: string,
  kind: AidKind,
): { text: string; cites: Cite[]; grounded: Grounded; checks: Checks } | null {
  try {
    const p = aidPrompt(slug, kind);
    const hit = db.prepare('SELECT body FROM ai_cache WHERE key = ?').get(cacheKey('aid', p.messages)) as
      { body: string } | undefined;
    return hit ? { text: hit.body, ...judge(hit.body, p.provided) } : null;
  } catch {
    return null;
  }
}

export async function* topicAid(
  uid: number,
  slug: string,
  kind: AidKind,
  fresh = false,
  signal?: AbortSignal,
): AsyncGenerator<
  Chunk,
  { cites: Cite[]; cached: boolean; quota: Quota; grounded: Grounded; checks: Checks; cut?: boolean }
> {
  const p = aidPrompt(slug, kind);
  const r = yield* callModel({
    kind: 'aid',
    userId: uid,
    session: `lightbox-u${uid}-aid`,
    messages: p.messages,
    stream: true,
    maxTokens: 1600,
    temperature: 0.3,
    fresh,
    signal,
  });
  return { cached: r.cached, ...outcome(r), ...judge(r.text, p.provided, r.event) };
}

// ---- TOACS coach: compares a student's private answer with the station's facts and suggests a grade ----
export type CoachGrade = 'got' | 'partial' | 'missed';
export const COACH_TEXT = 1500;
const GRADE_WORD = /\b(not (?:got|yet)|got it|got|partly|partial(?:ly)?|missed)\b/i;
/** The first grade word on the "Suggested grade:" line, so "Got it, nothing important missed" reads as Got it. */
export const coachGrade = (answer: string, label = 'suggested grade'): CoachGrade | null => {
  const line = answer.match(new RegExp(`${label}:?\\**\\s*:?\\s*([^\\n]*)`, 'i'))?.[1] ?? '';
  const word = line.match(GRADE_WORD)?.[1].toLowerCase();
  if (!word) return null;
  return word.startsWith('part') ? 'partial' : word === 'missed' || word.startsWith('not') ? 'missed' : 'got';
};

export async function* coachAnswer(
  uid: number,
  station: { caption: string; facts: { id: string }[] },
  answer: unknown,
  signal?: AbortSignal,
): AsyncGenerator<
  Chunk,
  { cites: Cite[]; quota: Quota; grounded: Grounded; checks: Checks; grade: CoachGrade | null; cut?: boolean }
> {
  const a = text(answer, COACH_TEXT);
  if (!a || a.length < 3) throw new AiError(400, `Write your answer first (up to ${COACH_TEXT} characters).`);
  const fs = station.facts
    .map((f) => factById.get(f.id))
    .filter((f): f is Fact => !!f)
    .slice(0, 12);
  if (!fs.length && !station.caption.trim())
    throw new AiError(400, 'This station has nothing to check your answer against.');
  // Stations without Lightbox facts are marked against the caption alone.
  const basis = fs.length
    ? `Facts for this image:\n${fs.map(factLine).join('\n')}`
    : 'There are no Lightbox facts for this image yet: mark against the caption alone and cite nothing.';
  const messages: Msg[] = [
    {
      role: 'system',
      content:
        RULES +
        `\nYou are marking a TOACS image station. Judge the answer only against the ${fs.length ? 'facts given' : 'station caption'}; be fair to wording that means the same thing.`,
    },
    {
      role: 'user',
      content:
        `Station caption: ${station.caption}\n${basis}\n\nThe candidate wrote:\n"""${a}"""\n\n` +
        `Mark it in under 140 words, in exactly this shape:
**Suggested grade:** Got it, Partly or Missed.
**You got:** what they said that matches the facts, citing ids, or "Nothing yet."
**You missed:** the key points from the facts they left out or got wrong, citing ids, or "Nothing important."
**Tip:** one short line on how to answer this kind of station.`,
    },
  ];
  const r = yield* callModel({
    kind: 'coach',
    userId: uid,
    session: `lightbox-u${uid}-coach`,
    messages,
    stream: true,
    maxTokens: 1400,
    temperature: 0.1,
    signal,
  });
  return { ...outcome(r), ...judge(r.text, fs, r.event), grade: coachGrade(r.text) };
}

// ---- thumbs up/down on AI answers: one vote per person per answer; 0 clears it ----
export const FEEDBACK_KINDS = ['tutor', 'explain', 'mistake', 'aid', 'coach'] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
const refOk: Record<FeedbackKind, (uid: number, ref: string) => boolean> = {
  tutor: (uid, ref) =>
    /^\d+$/.test(ref) &&
    !!db
      .prepare(
        "SELECT 1 FROM ai_messages m JOIN ai_chats c ON c.id = m.chat_id WHERE m.id = ? AND m.role = 'assistant' AND c.user_id = ?",
      )
      .get(Number(ref), uid),
  explain: (_, ref) => factById.has(ref),
  mistake: (_, ref) => {
    const [q, c] = ref.split(':');
    return !!mcqById.get(q) && Object.hasOwn(mcqById.get(q)!.options, c ?? '');
  },
  aid: (_, ref) => {
    const [s, k] = ref.split(':');
    return topicBySlug.has(s) && isAidKind(k);
  },
  coach: (_, ref) => /^\d+:.{1,150}$/.test(ref),
};
/** Why an answer was marked down; asked after a thumbs-down. */
export const DOWN_REASONS = ['wrong', 'unclear', 'unsourced', 'long', 'other'] as const;
/** At this net score (votes on the current version only) a shared answer is dropped and made again on next open. */
const REGENERATE_AT = -2;
const bodyHash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

export type SharedKind = 'explain' | 'aid' | 'mistake';
/** The prompt behind a shared answer: a fact id, "slug:aid kind" or "qid:chosen option". */
function sharedPrompt(kind: string, ref: string): { messages: Msg[] } | undefined {
  if (kind === 'explain') {
    const f = factById.get(ref);
    return f ? explainPrompt(f) : undefined;
  }
  if (kind === 'aid') {
    const [s, k] = ref.split(':');
    return isAidKind(k) ? aidPrompt(s, k) : undefined;
  }
  if (kind === 'mistake') {
    const [q, c] = ref.split(':');
    return mistakePrompt(q, c ?? '');
  }
}
/** True when the class already has this shared answer. */
export const isShared = (kind: SharedKind, ref: string) => sharedAnswer(kind, ref) !== null;
/** Makes one shared answer for the class as part of an admin's pre-generation job. True when it was kept. */
export async function prewarmOne(uid: number, kind: SharedKind, ref: string) {
  const p = sharedPrompt(kind, ref);
  if (!p) throw new AiError(404, 'Unknown item.');
  const g = callModel({
    kind,
    userId: uid,
    session: 'lightbox-prewarm',
    messages: p.messages,
    stream: true,
    maxTokens: kind === 'explain' ? 1400 : 1600,
    temperature: kind === 'aid' ? 0.3 : 0.2,
    job: true,
  });
  let r = await g.next();
  while (!r.done) r = await g.next();
  return !r.value.cut;
}

/** The cache entry behind a shared answer (explain, aid, mistake) and a hash of its current text. */
function sharedAnswer(kind: string, ref: string): { key: string; hash: string } | null {
  try {
    const p = sharedPrompt(kind, ref);
    if (!p) return null;
    const key = cacheKey(kind as Kind, p.messages);
    const hit = db.prepare('SELECT body FROM ai_cache WHERE key = ?').get(key) as { body: string } | undefined;
    return hit ? { key, hash: bodyHash(hit.body) } : null;
  } catch {
    return null;
  }
}

export function setFeedback(uid: number, kind: unknown, ref: unknown, vote: unknown, reason?: unknown): string | null {
  if (typeof kind !== 'string' || !(FEEDBACK_KINDS as readonly string[]).includes(kind)) return 'Unknown kind.';
  if (typeof ref !== 'string' || !ref || ref.length > 160 || !refOk[kind as FeedbackKind](uid, ref))
    return 'Unknown answer.';
  if (reason !== undefined && reason !== null && !(DOWN_REASONS as readonly unknown[]).includes(reason))
    return 'Unknown reason.';
  if (vote === 0) {
    db.prepare('DELETE FROM ai_feedback WHERE user_id = ? AND kind = ? AND ref = ?').run(uid, kind, ref);
    return null;
  }
  if (vote !== 1 && vote !== -1) return 'Vote must be 1, -1 or 0.';
  const shared = sharedAnswer(kind, ref);
  db.prepare(
    `INSERT INTO ai_feedback (user_id, kind, ref, vote, created_at, reason, answer) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, kind, ref) DO UPDATE SET vote = excluded.vote, created_at = excluded.created_at,
       reason = COALESCE(excluded.reason, CASE WHEN excluded.vote = -1 THEN reason END), answer = excluded.answer`,
  ).run(
    uid,
    kind,
    ref,
    vote,
    now(),
    vote === -1 ? ((reason as string | undefined) ?? null) : null,
    shared?.hash ?? null,
  );
  if (shared) {
    // Votes cast before versions were kept count for the answer that was current then.
    db.prepare('UPDATE ai_feedback SET answer = ? WHERE kind = ? AND ref = ? AND answer IS NULL').run(
      shared.hash,
      kind,
      ref,
    );
    const net = (
      db
        .prepare('SELECT COALESCE(SUM(vote), 0) n FROM ai_feedback WHERE kind = ? AND ref = ? AND answer = ?')
        .get(kind, ref, shared.hash) as { n: number }
    ).n;
    if (net <= REGENERATE_AT) {
      db.prepare('DELETE FROM ai_cache WHERE key = ?').run(shared.key);
      log('info', 'ai', {
        message: `shared ${kind} answer ${ref} dropped at net ${net}; the next reader gets a new one`,
      });
    }
  }
  return null;
}
/** The member's vote on an answer; for a shared answer, only a vote on its current version counts. */
export function myVote(uid: number, kind: FeedbackKind, ref: string) {
  const r = db
    .prepare('SELECT vote, answer FROM ai_feedback WHERE user_id = ? AND kind = ? AND ref = ?')
    .get(uid, kind, ref) as { vote: -1 | 1; answer: string | null } | undefined;
  if (!r) return 0;
  if (r.answer && (kind === 'explain' || kind === 'aid' || kind === 'mistake')) {
    const cur = sharedAnswer(kind, ref);
    if (!cur || cur.hash !== r.answer) return 0;
  }
  return r.vote;
}

// ---- generated MCQs ----
export interface GenMcq {
  stem: string;
  options: Record<string, string>;
  key: string;
  explanation: string;
  fact_ids: string[];
}
const LETTERS = ['A', 'B', 'C', 'D', 'E'];
const clean = (v: unknown) =>
  typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : typeof v === 'number' ? String(v) : '';

/** One generated question, repaired where the intent is clear (array options, "A) " prefixes, key given as text,
 *  ids only in the explanation), else null. Ids must be among the facts the model was given. */
export function validateMcq(raw: unknown, allowed: Set<string>): GenMcq | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const stem = clean(r.stem ?? r.question);
  if (stem.length < 15 || stem.length > 700) return null;
  const entries: [string, unknown][] = Array.isArray(r.options)
    ? r.options.map((v, i) => [LETTERS[i] ?? '?', v])
    : r.options && typeof r.options === 'object'
      ? Object.entries(r.options).sort(([a], [b]) => a.localeCompare(b))
      : [];
  if (entries.length < 4 || entries.length > 5) return null;
  const options: Record<string, string> = {},
    relabel = new Map<string, string>();
  for (const [i, [k, v]] of entries.entries()) {
    const t = clean(v).replace(/^\(?[A-Ea-e][).:]\s+/, '');
    if (!t || t.length > 250 || /\b(all|none) of the above\b/i.test(t)) return null;
    options[LETTERS[i]] = t;
    relabel.set(
      clean(k)
        .toUpperCase()
        .replace(/[^A-Z]/g, ''),
      LETTERS[i],
    );
  }
  if (new Set(Object.values(options).map((t) => t.toLowerCase())).size !== entries.length) return null;
  const k = clean(r.key ?? r.answer);
  const letter = k.toUpperCase().match(/^\(?([A-E])(?:$|[).:\s])/)?.[1];
  const key =
    (letter && (relabel.get(letter) ?? letter)) ||
    Object.keys(options).find((l) => options[l].toLowerCase() === k.replace(/^\(?[A-Ea-e][).:]\s+/, '').toLowerCase());
  if (!key || !(key in options)) return null;
  const explanation = clean(r.explanation ?? r.rationale);
  if (!explanation || explanation.length > 1400) return null;
  const given = Array.isArray(r.fact_ids ?? r.factIds) ? ((r.fact_ids ?? r.factIds) as unknown[]).map(clean) : [];
  const ids = [...new Set([...given, ...(explanation.match(ID_RE) ?? [])])].filter((id) => allowed.has(id));
  return ids.length ? { stem, options, key, explanation, fact_ids: ids } : null;
}

/** Valid questions from the model's JSON, tolerating code fences and prose around it. */
export function parseMcqs(answer: string, allowed: Set<string>) {
  const s = answer.replace(/```(?:json)?/gi, '').trim();
  let j: unknown = null;
  for (const c of [
    s,
    s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1),
    s.slice(s.indexOf('['), s.lastIndexOf(']') + 1),
  ]) {
    try {
      j = JSON.parse(c);
      break;
    } catch {}
  }
  const o = j as Record<string, unknown> | null;
  const list: unknown[] = Array.isArray(j)
    ? j
    : Array.isArray(o?.mcqs)
      ? (o!.mcqs as unknown[])
      : Array.isArray(o?.questions)
        ? (o!.questions as unknown[])
        : o && typeof o === 'object' && 'stem' in o
          ? [o]
          : [];
  const items = list.map((x) => validateMcq(x, allowed)).filter((x): x is GenMcq => !!x);
  return { items, rejected: list.length - items.length };
}

export const MAX_PENDING = 30;
export const MAX_PENDING_ADMIN = 150; // admins fill whole topics in bulk

// Near-duplicate stems: the same content words, give or take a few, as a bank question or one already queued.
const stemWords = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9 ]+/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2 && !STOP.has(w)),
  );
const overlap = (a: Set<string>, b: Set<string>) => {
  let i = 0;
  for (const w of a) if (b.has(w)) i++;
  return i / (a.size + b.size - i || 1);
};
let bankStems: Set<string>[] | undefined;
export const isNearDuplicate = (stem: string, others: Set<string>[]) => {
  const w = stemWords(stem);
  return others.some((o) => overlap(w, o) > 0.8);
};

export async function generateMcqs(
  uid: number,
  o: { topicSlug?: unknown; factIds?: unknown; n?: unknown },
  signal?: AbortSignal,
) {
  const n = o.n;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 5)
    throw new AiError(400, 'Ask for 1 to 5 questions.');
  const t = typeof o.topicSlug === 'string' ? topicBySlug.get(o.topicSlug) : undefined;
  if (o.topicSlug !== undefined && !t) throw new AiError(400, 'Unknown topic.');
  const ids = t
    ? topicFacts(t).map((f) => f.id)
    : Array.isArray(o.factIds) && o.factIds.length <= 40
      ? o.factIds.filter((x): x is string => typeof x === 'string')
      : [];
  const src = ids
    .map((id) => factById.get(id))
    .filter((f): f is Fact => !!f && f.status === 'verified')
    .slice(0, 24);
  if (!src.length) throw new AiError(400, 'There are no verified facts here to write questions from.');
  const admin =
    (db.prepare('SELECT role FROM users WHERE id = ?').get(uid) as { role: string } | undefined)?.role === 'admin';
  const max = admin ? MAX_PENDING_ADMIN : MAX_PENDING;
  if (
    (db.prepare("SELECT COUNT(*) n FROM ai_mcqs WHERE created_by = ? AND status = 'pending'").get(uid) as { n: number })
      .n >= max
  )
    throw new AiError(
      429,
      `You have ${max} questions waiting for review. Generate more once an admin has reviewed them.`,
      undefined,
      'cap',
    );
  // Stems already asked on these facts (past papers and AI questions), so new ones are not repeats.
  const srcIds = new Set(src.map((f) => f.id));
  const asked = [
    ...mcqs.filter((m) => questionFacts(m.qid).some((f) => srcIds.has(f.id))).map((m) => m.stem),
    ...(
      db.prepare("SELECT stem, fact_ids FROM ai_mcqs WHERE status != 'rejected'").all() as {
        stem: string;
        fact_ids: string;
      }[]
    )
      .filter((r) => parseIds(r.fact_ids).some((id) => srcIds.has(id)))
      .map((r) => r.stem),
  ].slice(0, 12);
  const messages: Msg[] = [
    {
      role: 'system',
      content: 'You write single-best-answer MCQs for the FCPS-II radiology exam. You reply with JSON only.',
    },
    {
      role: 'user',
      content:
        `Verified Lightbox facts:\n${src.map(factLine).join('\n')}\n\n` +
        (asked.length
          ? `Questions already written on these facts (ask something different):\n${asked.map((q) => `- ${q}`).join('\n')}\n\n`
          : '') +
        `Write ${n} single-best-answer MCQ${n === 1 ? '' : 's'} using ONLY these facts.
- Each question tests one or two facts; the key must be fully supported by them. No outside knowledge.
- 4 or 5 options labelled A to E with one correct answer and plausible distractors. No "all of the above" or "none of the above".
- explanation: why the key is right, citing fact ids in square brackets, then one short clause per wrong option saying why it is wrong.
- fact_ids: the ids the question is based on.
Reply with JSON only, no prose and no code fences, in this shape:
{"mcqs":[{"stem":"...","options":{"A":"...","B":"...","C":"...","D":"..."},"key":"B","explanation":"... [F-M-001]","fact_ids":["F-M-001"]}]}`,
    },
  ];
  let answer = '';
  for await (const d of callModel({
    kind: 'generate',
    userId: uid,
    session: `lightbox-u${uid}-generate`,
    messages,
    stream: true,
    maxTokens: 900 + n * 500,
    temperature: 0.5,
    signal,
  }))
    if (typeof d === 'string') answer += d;
  const { items, rejected } = parseMcqs(answer, new Set(src.map((f) => f.id)));
  const seen = [
    ...(bankStems ??= mcqs.map((m) => stemWords(m.stem))),
    ...(db.prepare("SELECT stem FROM ai_mcqs WHERE status != 'rejected'").all() as { stem: string }[]).map((r) =>
      stemWords(r.stem),
    ),
  ];
  const fresh: GenMcq[] = [];
  for (const q of items)
    if (!isNearDuplicate(q.stem, seen)) {
      fresh.push(q);
      seen.push(stemWords(q.stem));
    }
  const dupes = items.length - fresh.length;
  const keep = fresh.slice(0, n);
  if (!keep.length && dupes)
    throw new AiError(
      409,
      'Every question the AI wrote repeats one already in the bank or the review queue. Try again or pick another topic.',
    );
  if (!keep.length) throw new AiError(502, 'The AI did not return usable questions. Try again.');
  const ins = db.prepare(
    'INSERT INTO ai_mcqs (created_by, topic_slug, fact_ids, stem, options, key, explanation, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const saved = db.transaction(() =>
    keep.map((q) => ({
      id: Number(
        ins.run(
          uid,
          t?.slug ?? null,
          JSON.stringify(q.fact_ids),
          q.stem,
          JSON.stringify(q.options),
          q.key,
          q.explanation,
          now(),
        ).lastInsertRowid,
      ),
      ...q,
    })),
  )();
  notify(
    'admins',
    {
      kind: 'ai-mcq',
      title: `${saved.length} AI MCQ${saved.length === 1 ? '' : 's'} await review`,
      body: t ? `From ${t.title}` : '',
      href: '/admin?tab=ai',
    },
    uid,
  );
  audit(uid, 'ai.generate', `${saved.length} pending${t ? ` · ${t.slug}` : ''}`);
  return {
    items: saved.map((q) => ({ ...q, facts: citeInfo(q.fact_ids) })),
    rejected: rejected + fresh.length - keep.length,
    dupes,
    quota: quota(uid),
  };
}

// ---- approved AI MCQ bank ----
export interface BankMcq {
  id: number;
  stem: string;
  options: Record<string, string>;
  key: string;
  explanation: string;
  topic: { slug: string; title: string; href: string } | null;
  system: string;
  facts: Cite[];
}
export function approvedMcqs(): BankMcq[] {
  const rows = db
    .prepare(
      "SELECT id, topic_slug, fact_ids, stem, options, key, explanation FROM ai_mcqs WHERE status = 'approved' ORDER BY id",
    )
    .all() as {
    id: number;
    topic_slug: string | null;
    fact_ids: string;
    stem: string;
    options: string;
    key: string;
    explanation: string;
  }[];
  return rows.flatMap((r) => {
    let options: Record<string, string>;
    try {
      options = JSON.parse(r.options);
    } catch {
      return [];
    }
    if (!options || typeof options !== 'object' || !(r.key in options)) return [];
    const t = r.topic_slug ? topicBySlug.get(r.topic_slug) : undefined;
    const fs = citeInfo(parseIds(r.fact_ids));
    return [
      {
        id: r.id,
        stem: r.stem,
        options,
        key: r.key,
        explanation: r.explanation,
        topic: t ? { slug: t.slug, title: t.title, href: `/study/${t.system}/${t.slug}` } : null,
        system: t?.system ?? factById.get(fs[0]?.id ?? '')?.system ?? 'other',
        facts: fs,
      },
    ];
  });
}
export const pendingCount = (uid: number) =>
  (db.prepare("SELECT COUNT(*) n FROM ai_mcqs WHERE created_by = ? AND status = 'pending'").get(uid) as { n: number })
    .n;
export const approvedCount = () =>
  (db.prepare("SELECT COUNT(*) n FROM ai_mcqs WHERE status = 'approved'").get() as { n: number }).n;
