import { createHash, randomUUID } from 'node:crypto';
import { db, now } from '../db';
import { errorText, log } from '../log';
import { dayKey, DAY } from '../../lib/time';
import { grounding, type Grounded } from '../../lib/grounding';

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

export const cacheKey = (kind: Kind, messages: Msg[]) =>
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
