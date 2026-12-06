// Shared by the AI islands: the event-stream reader, a smooth reveal, and safe rendering of AI text
// (paragraphs, lists, **bold**, [F-...] citation chips) as React text nodes, never HTML.
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CircleAlert, CircleCheck, PlugZap, ThumbsDown, ThumbsUp, TriangleAlert, BookX } from 'lucide-react';
import { reduced } from '../../scripts/motion';
import type { Checks, Grounded } from '../../lib/grounding';
import { toBlocks } from '../../lib/ai-blocks';
import type { AiCode, Status } from '../../server/ai';
import '../../styles/ai.css';

export interface CiteInfo {
  id: string;
  fact: string;
  label: string;
}
export interface Quota {
  used: number;
  cap: number;
}
export interface Done {
  cites?: CiteInfo[];
  quota?: Quota;
  cached?: boolean;
  id?: number;
  admin?: boolean;
  grounded?: Grounded;
  /** Sentences that cite no fact and numbers found in none of the facts, for the reader to double-check. */
  checks?: Checks;
  grade?: 'got' | 'partial' | 'missed' | null;
  /** The model stopped early; the answer was not shared with the class. */
  cut?: boolean;
}
export interface StreamResult {
  done?: Done;
  error?: string;
  status?: number;
  quota?: Quota;
  code?: AiCode;
  aborted?: boolean;
}

/** POSTs JSON and reads the server's events ({d}, {queue}, {shared}, {done}, {error}); comment lines keep the
 *  connection alive and are skipped. Errors before the stream come back with their HTTP status. */
export async function streamAi(
  url: string,
  body: object,
  onDelta: (d: string) => void,
  signal?: AbortSignal,
  onStatus?: (s: Status) => void,
): Promise<StreamResult> {
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    if (!r.ok || !r.body || !r.headers.get('content-type')?.includes('text/event-stream')) {
      const j = await r.json().catch(() => null);
      return { error: j?.error ?? 'AI did not answer.', status: r.status, quota: j?.quota, code: j?.code };
    }
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
        const line = buf
          .slice(0, i)
          .split('\n')
          .find((l) => l.startsWith('data:'));
        buf = buf.slice(i + 2);
        if (!line) continue;
        const j = JSON.parse(line.slice(5));
        if (typeof j.d === 'string') {
          if (j.d) onDelta(j.d); // an empty chunk is not the first word
        } else if (j.done) return { done: j };
        else if (j.error) return { error: j.error, code: j.code };
        else onStatus?.(j);
      }
    }
    return { error: 'The answer was cut off. Try again.' };
  } catch {
    return signal?.aborted ? { aborted: true } : { error: 'Could not reach Lightbox. Check your connection.' };
  }
}

export type Phase = 'idle' | 'wait' | 'stream' | 'done' | 'error';
export interface StreamState {
  phase: Phase;
  text: string;
  done?: Done;
  error?: string;
  status?: number;
  quota?: Quota;
  code?: AiCode;
  /** When the request started, for the elapsed-time counter. */
  since?: number;
  waiting?: Status;
}
/** One streamed answer at a time; a new run or unmounting aborts the previous one. */
export function useAiStream(url: string) {
  const [s, set] = useState<StreamState>({ phase: 'idle', text: '' });
  const ac = useRef<AbortController | null>(null);
  useEffect(() => () => ac.current?.abort(), []);
  const run = useCallback(
    async (body: object) => {
      ac.current?.abort();
      const c = (ac.current = new AbortController());
      let text = '';
      const since = Date.now();
      set({ phase: 'wait', text, since });
      const r = await streamAi(
        url,
        body,
        (d) => {
          text += d;
          if (ac.current === c) set({ phase: 'stream', text, since });
        },
        c.signal,
        (waiting) => {
          if (ac.current === c) set({ phase: 'wait', text, since, waiting });
        },
      );
      if (ac.current !== c) return r;
      if (r.aborted)
        set({ phase: 'idle', text: '' }); // a stopped answer is dropped, so reopening asks again instead of showing it cut short
      else if (r.error) set({ phase: 'error', text, error: r.error, status: r.status, quota: r.quota, code: r.code });
      else set({ phase: 'done', text, done: r.done });
      return r;
    },
    [url],
  );
  const stop = useCallback(() => ac.current?.abort(), []);
  return { ...s, run, stop };
}

/** Text that catches up with `target` a few characters per frame, so bursts and cached answers read as a stream. */
export function useReveal(target: string, animate: boolean) {
  const [n, setN] = useState(animate ? 0 : target.length);
  const shown = useRef(n);
  useEffect(() => {
    if (!animate || reduced()) {
      shown.current = target.length;
      setN(target.length);
      return;
    }
    if (shown.current > target.length) shown.current = 0;
    let raf = 0;
    const tick = () => {
      const left = target.length - shown.current;
      if (left <= 0) return;
      shown.current += Math.max(1, Math.ceil(left / 9));
      setN(shown.current);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, animate]);
  return target.slice(0, n);
}

const ID = /F-[A-Z]+-\d{3,}[a-z]?/g;
// Bold runs, bracketed id lists like [F-M-001, F-M-002], and bare ids.
const INLINE =
  /(\*\*[^*\n]+?\*\*|\[\s*F-[A-Z]+-\d{3,}[a-z]?(?:\s*[,;]\s*F-[A-Z]+-\d{3,}[a-z]?)*\s*\]|\bF-[A-Z]+-\d{3,}[a-z]?\b)/g;

function Tip({ id, info, at }: { id: string; info: CiteInfo; at: DOMRect }) {
  const w = Math.min(336, innerWidth - 24);
  const below = at.top < 160;
  const left = Math.max(12, Math.min(at.left + at.width / 2 - w / 2, innerWidth - w - 12));
  return createPortal(
    <span
      className="ai-tip"
      aria-hidden="true"
      style={{
        width: w,
        left,
        ...(below ? { top: at.bottom + 8 } : { top: at.top - 8, transform: 'translateY(-100%)' }),
      }}
    >
      <span className="ai-tip-k">
        <span className={`dot s-${info.label}`} />
        {id} · {info.label}
      </span>
      {info.fact}
    </span>,
    document.body,
  );
}

/** A citation: links to the fact page and shows the fact on hover or focus. Ids the AI was not given render as plain text. */
export function Cite({ id, info, known = true }: { id: string; info?: CiteInfo; known?: boolean }) {
  const desc = useId();
  const ref = useRef<HTMLAnchorElement>(null);
  const [at, setAt] = useState<DOMRect | null>(null);
  useEffect(() => {
    if (!at) return;
    const off = () => setAt(null);
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') off();
    };
    addEventListener('scroll', off, true);
    addEventListener('keydown', key);
    return () => {
      removeEventListener('scroll', off, true);
      removeEventListener('keydown', key);
    };
  }, [at]);
  if (!known)
    return (
      <span className="ai-cite is-unknown" title="Not one of the facts the AI was given">
        {id}
      </span>
    );
  const show = () => info && ref.current && setAt(ref.current.getBoundingClientRect());
  return (
    <>
      <a
        ref={ref}
        href={`/facts/${id}`}
        className="ai-cite"
        aria-describedby={info ? desc : undefined}
        onMouseEnter={show}
        onMouseLeave={() => setAt(null)}
        onFocus={show}
        onBlur={() => setAt(null)}
      >
        {info && <span className={`dot s-${info.label}`} aria-hidden="true" />}
        {id}
      </a>
      {info && (
        <span id={desc} hidden>
          {info.fact}
        </span>
      )}
      {at && info && <Tip id={id} info={info} at={at} />}
    </>
  );
}

function inline(s: string, cites: Map<string, CiteInfo> | null, bold = true): ReactNode[] {
  return s.split(INLINE).map((part, i) => {
    if (!part) return null;
    if (bold && part.startsWith('**') && part.endsWith('**') && part.length > 4)
      return <strong key={i}>{inline(part.slice(2, -2), cites, false)}</strong>;
    if (/^\[?\s*F-/.test(part) && (part.startsWith('[') || /^F-[A-Z]+-\d{3,}[a-z]?$/.test(part)))
      return (part.match(ID) ?? []).map((id) => (
        <Cite key={`${i}-${id}`} id={id} info={cites?.get(id)} known={!cites || cites.has(id)} />
      ));
    return part;
  });
}

/** AI text with light formatting. `cites` null while streaming (every id links); afterwards only the returned cites do. */
export function AiText({
  text,
  cites = null,
  caret = false,
  className = '',
}: {
  text: string;
  cites?: CiteInfo[] | null;
  caret?: boolean;
  className?: string;
}) {
  const map = cites ? new Map(cites.map((c) => [c.id, c])) : null;
  const blocks = toBlocks(text);
  const end = caret ? <span className="ai-caret" aria-hidden="true" /> : null;
  if (!blocks.length) return <div className={`ai-prose ${className}`}>{end && <p>{end}</p>}</div>;
  return (
    <div className={`ai-prose ${className}`}>
      {blocks.map((b, i) => {
        const tail = i === blocks.length - 1 ? end : null;
        if (b.kind === 'p')
          return (
            <p key={i}>
              {b.lines.map((l, j) => (
                <span key={j}>
                  {j > 0 && <br />}
                  {inline(l, map)}
                </span>
              ))}
              {tail}
            </p>
          );
        if (b.kind === 'table')
          return (
            <div key={i} className="ai-table-wrap">
              <table className="ai-table">
                <thead>
                  <tr>
                    {b.head.map((c, j) => (
                      <th key={j} scope="col">
                        {inline(c, map)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {b.rows.map((r, j) => (
                    <tr key={j}>
                      {r.map((c, k) => (
                        <td key={k}>{inline(c, map)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {tail}
            </div>
          );
        const L = b.kind;
        return (
          <L key={i}>
            {b.items.map((t, j) => (
              <li key={j}>
                {inline(t, map)}
                {j === b.items.length - 1 && tail}
              </li>
            ))}
          </L>
        );
      })}
    </div>
  );
}

/** Whole seconds since `since`, ticking. */
function useSeconds(since?: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === undefined) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [since]);
  return since === undefined ? null : Math.max(0, Math.floor((now - since) / 1000));
}

const waitingText = (w?: Status) =>
  !w
    ? null
    : 'shared' in w
      ? 'A classmate is already asking this. Their answer will appear here.'
      : w.queue === 1
        ? 'Waiting for a free slot. You are next.'
        : `Waiting for a free slot. You are number ${w.queue} in line.`;

export function Thinking({ label, since, waiting }: { label: string; since?: number; waiting?: Status }) {
  const seconds = useSeconds(since);
  return (
    <span className="ai-think">
      <span className="ai-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      {waitingText(waiting) ?? label}
      {/* Hidden from screen readers, so the live region does not announce every second. */}
      {seconds !== null && (
        <span className="num ai-secs" aria-hidden="true">
          {seconds} s
        </span>
      )}
    </span>
  );
}

/** Under an answer the model did not finish: such answers are not shared, so asking again gets a fresh one. */
export function CutOff({ cut, onAgain }: { cut?: boolean; onAgain?: () => void }) {
  if (!cut) return null;
  return (
    <p className="ai-note ai-cut" role="status">
      <TriangleAlert size={12} aria-hidden="true" />
      The answer was cut short.
      {onAgain && (
        <button type="button" className="ai-again" onClick={onAgain}>
          Ask again
        </button>
      )}
    </p>
  );
}

export const left = (q?: Quota) => (q ? Math.max(0, q.cap - q.used) : null);
export const quotaText = (q?: Quota) => (q ? `${left(q)} of ${q.cap} AI requests left today` : '');

/** How well an answer stood on the notes: cited facts, said the notes do not cover it, or neither (treat with care). */
/** What to double-check in an otherwise grounded answer. */
function CheckNote({ checks }: { checks?: Checks }) {
  if (!checks || (!checks.uncited && !checks.numbers.length)) return null;
  const parts = [
    checks.uncited ? `${checks.uncited} sentence${checks.uncited === 1 ? '' : 's'} without a cited fact` : '',
    checks.numbers.length ? `check ${checks.numbers.join(', ')} (in none of the facts)` : '',
  ].filter(Boolean);
  return (
    <span
      className="ai-note"
      title="These parts do not come from a Lightbox fact the AI was given. Verify them before you rely on them."
    >
      · {parts.join(' · ')}
    </span>
  );
}

export function Grounding({ grounded, cites, checks }: { grounded?: Grounded; cites?: number; checks?: Checks }) {
  if (!grounded) return null;
  if (grounded === 'grounded')
    return (
      <>
        <span className="ai-ground is-grounded" title="Every cited id is a Lightbox fact the AI was given">
          <CircleCheck size={12} aria-hidden="true" />
          Grounded on {cites ?? 0} fact{cites === 1 ? '' : 's'}
        </span>
        <CheckNote checks={checks} />
      </>
    );
  if (grounded === 'not-covered')
    return (
      <span className="ai-ground" title="The notes do not cover this yet; check a textbook">
        <BookX size={12} aria-hidden="true" />
        Not in the notes yet
      </span>
    );
  return (
    <span
      className="ai-ground is-unsourced"
      title="The AI cited no Lightbox fact it was given, so this may come from its own memory"
    >
      <TriangleAlert size={12} aria-hidden="true" />
      {cites ? 'Cites ids it was not given' : 'No fact cited'} · treat with care
    </span>
  );
}

const WHY = [
  ['wrong', 'Wrong'],
  ['unclear', 'Unclear'],
  ['unsourced', 'Not in the notes'],
  ['long', 'Too long'],
  ['other', 'Other'],
] as const;
/** Thumbs up/down for an AI answer. Pressing the same thumb again clears the vote; a thumbs-down asks why. */
export function Thumbs({
  kind,
  refId,
  initial = 0,
}: {
  kind: 'tutor' | 'explain' | 'mistake' | 'aid' | 'coach';
  refId: string;
  initial?: -1 | 0 | 1;
}) {
  const [vote, setVote] = useState(initial);
  const [why, setWhy] = useState<string | null>(null);
  useEffect(() => setVote(initial), [initial, refId]);
  const post = (body: object) =>
    fetch('/api/ai/feedback', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind, ref: refId, ...body }),
    }).catch(() => null);
  const send = async (v: -1 | 1) => {
    const next = vote === v ? 0 : v,
      prev = vote;
    setVote(next);
    setWhy(next === -1 ? '' : null);
    const r = await post({ vote: next });
    if (!r?.ok) {
      setVote(prev);
      setWhy(null);
    }
  };
  const reason = async (r: string) => {
    setWhy(r);
    await post({ vote: -1, reason: r });
  };
  return (
    <span className="ai-thumbs" role="group" aria-label="Was this helpful?">
      {why === '' && (
        <span className="ai-why" role="group" aria-label="What was wrong with it?">
          {WHY.map(([k, label]) => (
            <button key={k} type="button" className="ai-chip" onClick={() => reason(k)}>
              {label}
            </button>
          ))}
        </span>
      )}
      {why && <span className="ai-note">Thanks, noted.</span>}
      <button
        type="button"
        className="ai-thumb"
        aria-pressed={vote === 1}
        title="Helpful"
        aria-label="Helpful"
        onClick={() => send(1)}
      >
        <ThumbsUp size={14} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="ai-thumb is-down"
        aria-pressed={vote === -1}
        title="Not helpful or wrong"
        aria-label="Not helpful"
        onClick={() => send(-1)}
      >
        <ThumbsDown size={14} aria-hidden="true" />
      </button>
    </span>
  );
}

/** Not configured (503), the daily limit, a busy server and failures, each with a plain next step. */
export function AiState({
  status,
  error,
  code,
  onRetry,
}: {
  status?: number;
  error?: string;
  code?: AiCode;
  onRetry?: () => void;
}) {
  if (status === 503) {
    return (
      <div className="ai-state" role="status">
        <PlugZap size={18} className="text-signal" aria-hidden="true" />
        <span>
          <strong>AI is not configured on this server.</strong>Everything else in Lightbox works as usual. Ask an admin
          to add the AI key.
        </span>
      </div>
    );
  }
  return (
    <div className="ai-state is-bad" role="alert">
      <CircleAlert size={18} aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <strong>{error || 'AI did not answer.'}</strong>
        {code === 'cap' && 'Limits keep the AI fair for the whole class.'}
      </span>
      {onRetry && code !== 'cap' && (
        <button type="button" className="btn btn-sm shrink-0" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}
