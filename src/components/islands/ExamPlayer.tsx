import { useCallback, useEffect, useRef, useState, type KeyboardEvent as RKE } from 'react';
import { AnimatePresence, motion, useReducedMotionConfig } from 'motion/react';
import { ArrowLeft, ArrowRight, Check, CloudOff, Flag, LayoutGrid, LoaderCircle, Send, Timer, X } from 'lucide-react';
import { navigate } from 'astro:transitions/client';
import { clock, PAPERS, type Reveal } from '../../lib/quiz';
import { toast } from '../../scripts/toast';
import Feedback, { ConfidencePicker, type Confidence, type TopicLink } from './Feedback';
import { answerQueue, type Save, type SaveState } from '../../scripts/answer-queue';
import { calm } from './calm';

export type PlayerItem = {
  qid: string;
  paper: string;
  stem: string;
  options: [string, string][];
  /** Practice only: whether the question has a key; the key itself arrives in `reveal` once it is checked. */
  keyed?: boolean;
  notBlind?: boolean;
  notBlindReason?: string;
  reveal?: Reveal;
  topics?: TopicLink[];
};
type Shown = { reveal: Reveal; topics?: TopicLink[] };
export type Ans = { choice: string | null; flagged: boolean; correct: number | null; conf?: Confidence | null };
interface Props {
  id: number;
  mode: 'quiz' | 'exam';
  title: string;
  items: PlayerItem[];
  answers: Record<string, Ans>;
  pos: number;
  deadline: number | null;
  startedAt: number;
  serverNow: number;
}

const LETTERS = 'ABCDEFGHI';
const ease = [0.16, 1, 0.3, 1] as const;
const EMPTY: Ans = { choice: null, flagged: false, correct: null };
type Clocked = { deadline: number | null; startedAt: number; serverNow: number };

// The clock lives in its own small components so a tick never re-renders the question.
function useNow(serverNow: number) {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    const skew = serverNow - Date.now();
    const t = setInterval(() => setNow(Date.now() + skew), 250);
    return () => clearInterval(t);
  }, [serverNow]);
  return now;
}
const leftOf = (c: Clocked, now: number) => (c.deadline ? Math.max(0, Math.ceil((c.deadline - now) / 1000)) : null);
const stateOf = (left: number | null) => (left === null ? '' : left <= 60 ? 'crit' : left <= 300 ? 'warn' : '');

function Clock({ c, big }: { c: Clocked; big?: boolean }) {
  const now = useNow(c.serverNow),
    left = leftOf(c, now),
    st = stateOf(left);
  const text = left !== null ? clock(left) : clock((now - c.startedAt) / 1000);
  const label = left !== null ? 'Time left' : 'Time elapsed';
  if (!big)
    return (
      <span
        className="xp-clock flex items-center gap-1.5 rounded-lg border border-line bg-panel px-2.5 py-1.5 text-sm"
        data-state={st}
        role="timer"
        aria-label={label}
      >
        <Timer size={15} className="xp-tick" />
        {text}
      </span>
    );
  return (
    <>
      <div
        className="xp-clock mt-1 flex items-center gap-2 text-[2rem] leading-none"
        data-state={st}
        role="timer"
        aria-label={label}
      >
        <Timer size={20} className="xp-tick text-muted" />
        {text}
      </div>
      {left !== null && c.deadline && (
        <div className="mt-3 h-1 overflow-hidden rounded-full bg-sunk" aria-hidden="true">
          <div
            className="h-full origin-left rounded-full transition-transform duration-300 ease-linear"
            style={{
              transform: `scaleX(${left / Math.max(1, (c.deadline - c.startedAt) / 1000)})`,
              background: st === 'crit' ? 'var(--bad)' : st === 'warn' ? 'var(--signal)' : 'var(--accent)',
            }}
          />
        </div>
      )}
    </>
  );
}

// Screen-reader warnings at 5 and 1 minutes; submits at zero.
function Countdown({ c, onEnd }: { c: Clocked; onEnd: () => void }) {
  const left = leftOf(c, useNow(c.serverNow));
  const said = useRef(new Set<number>());
  const [live, setLive] = useState('');
  useEffect(() => {
    if (left === null) return;
    for (const [s, msg] of [
      [300, '5 minutes left.'],
      [60, '1 minute left.'],
    ] as const)
      if (left <= s && left > 0 && !said.current.has(s)) {
        said.current.add(s);
        setLive(msg);
      }
    if (left === 0 && !said.current.has(0)) {
      said.current.add(0);
      setLive('Time is up. Submitting your answers.');
      onEnd();
    }
  }, [left]);
  return (
    <p className="sr-only" aria-live="assertive">
      {live}
    </p>
  );
}

function ExamPlayer(p: Props) {
  const practice = p.mode === 'quiz';
  const reduce = useReducedMotionConfig();
  const N = p.items.length;
  const [i, setI] = useState(Math.max(0, Math.min(p.pos, N - 1)));
  const [dir, setDir] = useState(1);
  const [ans, setAns] = useState<Record<string, Ans>>(p.answers);
  // Keys of checked questions, from the page or from each save's reply.
  const [revealed, setRevealed] = useState<Record<string, Shown>>(() =>
    Object.fromEntries(p.items.filter((x) => x.reveal).map((x) => [x.qid, { reveal: x.reveal!, topics: x.topics }])),
  );
  const [pick, setPick] = useState<string | null>(null);
  const [conf, setConf] = useState<Confidence | null>(null);
  const [err, setErr] = useState('');
  const [save, setSave] = useState<SaveState>('saved');
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false); // a practice quiz that finished itself; the feedback stays on screen
  const shown = useRef(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const refocus = useRef<string | null>(null);
  const iRef = useRef(i);
  iRef.current = i;

  const q = p.items[i];
  const a = ans[q.qid] ?? EMPTY;
  const checked = practice && !!a.choice;
  const rv = revealed[q.qid]?.reveal;
  const answered = p.items.filter((x) => ans[x.qid]?.choice).length;
  const flagged = p.items.filter((x) => ans[x.qid]?.flagged).length;

  // Time on question: counted while visible, sent with the next save for that item.
  const spent = () => {
    const t = performance.now(),
      d = shown.current ? t - shown.current : 0;
    shown.current = t;
    return Math.round(d);
  };

  const queue = () => answerQueue(p.id);
  const send = useCallback((s: Save) => void answerQueue(p.id).push(s), [p.id]);

  useEffect(() => {
    const q = queue();
    q.on({
      state: setSave,
      closed: () => navigate(location.pathname, { history: 'replace' }),
      complete: () => setDone(true),
      result: (s, j) => {
        if (!practice || !j?.reveal) return;
        setRevealed((v) => ({ ...v, [s.item]: { reveal: j.reveal, topics: j.topics } }));
        if ('correct' in j) {
          setAns((v) => ({ ...v, [s.item]: { ...(v[s.item] ?? EMPTY), correct: j.correct } }));
          if (j.correct === 1) navigator.vibrate?.(12);
          else if (j.correct === 0) navigator.vibrate?.([20, 40, 20]);
        }
      },
    });
    // Answers kept from before a reload: show them, then send them.
    const kept = q.pending();
    if (kept.length) {
      setAns((s) => {
        const next = { ...s };
        for (const k of kept) {
          if (!p.items.some((x) => x.qid === k.item)) continue;
          const was = next[k.item] ?? EMPTY;
          // A practice answer is marked when the server replies; until then it shows as checking.
          next[k.item] = {
            choice: k.choice !== undefined ? k.choice : was.choice,
            flagged: k.flagged ?? was.flagged,
            correct: was.correct,
          };
        }
        return next;
      });
      const pos = kept.findLast((k) => k.pos !== undefined)?.pos;
      if (pos !== undefined) setI(Math.max(0, Math.min(pos, N - 1)));
      q.flush();
    }
    shown.current = performance.now();
    const vis = () => {
      if (document.hidden) send({ item: p.items[iRef.current].qid, ms: spent() });
      else shown.current = performance.now();
    };
    const online = () => q.flush();
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('online', online);
    return () => {
      document.removeEventListener('visibilitychange', vis);
      window.removeEventListener('online', online);
      q.on({});
    };
  }, []);

  const go = useCallback(
    (n: number) => {
      if (n < 0 || n >= N || n === iRef.current) return;
      // The question card is replaced: keep keyboard focus by moving it to the new stem.
      refocus.current = (document.activeElement as HTMLElement | null)?.closest('.xp article') ? p.items[n].qid : null;
      send({ item: p.items[iRef.current].qid, ms: spent(), pos: n });
      setDir(n > iRef.current ? 1 : -1);
      setI(n);
      setPick(null);
      setConf(null);
      setErr('');
      sheet.current?.hidePopover?.();
    },
    [N, send],
  );

  const choose = (l: string) => {
    setErr('');
    if (practice) {
      if (!checked) setPick(l);
      return;
    }
    setAns((s) => ({ ...s, [q.qid]: { ...a, choice: l } }));
    send({ item: q.qid, choice: l, ms: spent() });
  };
  const clear = () => {
    setAns((s) => ({ ...s, [q.qid]: { ...a, choice: null } }));
    send({ item: q.qid, choice: null });
  };
  const check = () => {
    if (!pick) {
      setErr('Choose an option first.');
      return;
    }
    // Marked by the server: its reply (through the queue) brings the key and the mark.
    setAns((s) => ({ ...s, [q.qid]: { ...a, choice: pick, correct: null, conf } }));
    send({ item: q.qid, choice: pick, ms: spent(), confidence: conf });
  };
  const flag = () => {
    const f = !a.flagged;
    setAns((s) => ({ ...s, [q.qid]: { ...a, flagged: f } }));
    send({ item: q.qid, flagged: f });
  };

  const timeUp = useRef(false);
  const submit = useCallback(async (): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    setSubmitting(true);
    // When the clock has run out the student cannot act, so a failed submit keeps trying by itself.
    const failed = (msg: string) => {
      busy.current = false;
      setSubmitting(false);
      if (timeUp.current) {
        toast(`${msg} Retrying…`, 'bad');
        setTimeout(() => submit(), 10_000);
      } else toast(msg, 'bad', { label: 'Try again', run: () => submit() });
    };
    await queue().push({ item: p.items[iRef.current].qid, ms: spent() });
    if (queue().pending().length) return failed('Some answers are not saved yet. Check your connection.');
    const r = await fetch(`/api/exams/${p.id}/finish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    }).catch(() => null);
    if (!r?.ok) return failed('Could not submit. Check your connection.');
    dialog.current?.close();
    navigate(location.pathname, { history: 'replace' });
  }, [p.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (
        /input|select|textarea/i.test(t.tagName) ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        dialog.current?.open ||
        submitting
      )
        return;
      const k = e.key.toUpperCase();
      const idx = /^[1-9]$/.test(k) ? Number(k) - 1 : k.length === 1 ? LETTERS.indexOf(k) : -1;
      if (k === 'F')
        flag(); // F always flags; a sixth option is still 6
      else if (idx >= 0 && idx < q.options.length && !checked) {
        e.preventDefault();
        choose(q.options[idx][0]);
      } else if (e.key === 'Enter' && !t.closest('a, button:not([role=radio]), [popover]')) {
        e.preventDefault();
        if (practice && !checked) check();
        else if (done && i === N - 1) submit();
        else go(i + 1);
      } else if (e.key === 'ArrowRight' && (checked || !t.closest('[role=radiogroup]'))) go(i + 1);
      else if (e.key === 'ArrowLeft' && (checked || !t.closest('[role=radiogroup]'))) go(i - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Radio-group arrows move the choice, as native radios do.
  const roving = (e: RKE<HTMLDivElement>) => {
    if (checked || !['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    const cur = practice ? pick : a.choice;
    const at = q.options.findIndex(([l]) => l === cur);
    const n = (at + (e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1) + q.options.length) % q.options.length;
    choose(q.options[n][0]);
    (e.currentTarget.children[n] as HTMLElement)?.focus();
  };

  // Once every question is checked there is nothing to confirm: go straight to the results.
  const wrapUp = () => (done ? submit() : dialog.current?.showModal());

  const state = (l: string) => {
    if (!practice) return a.choice === l ? 'picked' : 'idle';
    if (!checked) return pick === l ? 'picked' : 'idle';
    if (!rv) return a.choice === l ? 'picked' : 'dim';
    if (rv.key && l === rv.key) return 'right';
    if (a.choice === l && rv.key) return 'wrong';
    if (!rv.key && l === rv.myAnswer) return 'model';
    return a.choice === l ? 'picked' : 'dim';
  };
  const display = (orig?: string) => (orig ? (LETTERS[q.options.findIndex(([l]) => l === orig)] ?? orig) : '');
  const cellState = (x: PlayerItem) => {
    const s = ans[x.qid];
    return !s?.choice ? '' : practice && s.correct === 1 ? 'right' : practice && s.correct === 0 ? 'wrong' : 'done';
  };
  const cur = practice ? pick : a.choice;
  const focusIdx = Math.max(
    0,
    q.options.findIndex(([l]) => l === cur),
  );
  const reordered = q.options.some(([l], k) => l !== LETTERS[k]); // shuffled: source text keeps the paper's letters

  const grid = (
    <>
      <div className="qgrid" role="list" aria-label="Questions">
        {p.items.map((x, n) => {
          const s = ans[x.qid];
          return (
            <span role="listitem" key={x.qid}>
              <button
                type="button"
                className="qcell w-full"
                data-s={cellState(x) || undefined}
                data-flag={s?.flagged ? '' : undefined}
                aria-current={n === i ? 'true' : undefined}
                onClick={() => go(n)}
                aria-label={`Question ${n + 1}${s?.choice ? ', answered' : ', not answered'}${s?.flagged ? ', flagged' : ''}`}
              >
                {n + 1}
              </button>
            </span>
          );
        })}
      </div>
      <p className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-faint">
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-[4px] border border-accent/40 bg-accent/15" />
          {practice ? 'Checked' : 'Answered'}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-signal" />
          Flagged
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-[4px] border border-line" />
          Open
        </span>
      </p>
    </>
  );
  const saveBadge =
    save === 'offline' ? (
      <span className="flex items-center gap-1.5 text-xs text-signal" role="status">
        <CloudOff size={14} />
        Not saved yet, retrying
      </span>
    ) : (
      <span className="flex items-center gap-1.5 text-xs text-faint">
        {save === 'saving' ? <LoaderCircle size={13} className="animate-spin" /> : <Check size={13} />}
        {save === 'saving' ? 'Saving' : 'Saved'}
      </span>
    );

  return (
    <div className="xp">
      {p.deadline && (
        <Countdown
          c={p}
          onEnd={() => {
            timeUp.current = true;
            submit();
          }}
        />
      )}
      <div className="min-w-0">
        <div className="xp-strip">
          <Clock c={p} />
          <span className="num text-sm text-muted">
            <span className="text-ink">{answered}</span>/{N}
          </span>
          <button type="button" className="btn btn-sm ml-auto" popoverTarget="xp-sheet" aria-label="Question navigator">
            <LayoutGrid size={15} />
            <span className="max-[380px]:hidden">Questions</span>
          </button>
          <button type="button" className="btn btn-sm btn-primary" onClick={wrapUp}>
            {done ? 'See results' : practice ? 'Finish' : 'Submit'}
          </button>
        </div>

        <div className="mt-1 flex items-center gap-3">
          <div className="h-1 flex-1 overflow-hidden rounded-full bg-sunk" aria-hidden="true">
            <motion.div
              className="h-full rounded-full bg-accent"
              initial={false}
              animate={{ width: `${(answered / N) * 100}%` }}
              transition={{ duration: 0.5, ease }}
            />
          </div>
          {saveBadge}
        </div>
        {done && (
          <p className="mt-2 text-xs text-ok" role="status">
            All questions checked. This session is finished and counted.
          </p>
        )}

        <AnimatePresence mode="wait" custom={dir} initial={false}>
          <motion.article
            key={q.qid}
            initial={{ opacity: 0, x: reduce ? 0 : 28 * dir }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: reduce ? 0 : -28 * dir }}
            transition={{ duration: 0.24, ease }}
            className="panel mt-4 p-5 sm:p-7"
            aria-labelledby="xp-stem"
          >
            <div className="flex items-start gap-2">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 pt-1.5 text-xs text-muted">
                <span className="num">
                  Question {i + 1} of {N}
                </span>
                <span aria-hidden="true">·</span>
                <span>{PAPERS[q.paper] ?? q.paper}</span>
                <span className="num text-faint">{q.qid.split('-')[1]}</span>
                {practice && q.notBlind && (
                  <span className="badge s-neutral" title={q.notBlindReason}>
                    Answer printed in source
                  </span>
                )}
              </div>
              <button
                type="button"
                className={`btn btn-sm shrink-0 ${a.flagged ? 'text-signal' : 'btn-ghost'}`}
                aria-pressed={a.flagged}
                onClick={flag}
                title="Flag for review (F)"
              >
                <Flag size={14} fill={a.flagged ? 'currentColor' : 'none'} />
                {a.flagged ? 'Flagged' : 'Flag'}
              </button>
            </div>
            <h2
              id="xp-stem"
              tabIndex={-1}
              ref={(el) => {
                if (el && refocus.current === q.qid) {
                  refocus.current = null;
                  el.focus();
                }
              }}
              className="mt-3 scroll-mt-32 text-[1.08rem] leading-relaxed [text-wrap:pretty] sm:text-[1.2rem]"
            >
              {q.stem}
            </h2>
            <div className="mt-5 grid gap-2.5" role="radiogroup" aria-labelledby="xp-stem" onKeyDown={roving}>
              {q.options.map(([l, t], k) => {
                const s = state(l);
                return (
                  <motion.button
                    layout="position"
                    key={l}
                    type="button"
                    role="radio"
                    aria-checked={cur === l}
                    tabIndex={k === focusIdx ? 0 : -1}
                    aria-disabled={checked || undefined}
                    onClick={() => !checked && choose(l)}
                    className={`opt opt-${s}`}
                  >
                    <span className="opt-key num">{LETTERS[k]}</span>
                    <span className="flex-1">{t}</span>
                    <AnimatePresence initial={false}>
                      {s === 'right' && (
                        <motion.span
                          key="r"
                          initial={{ scale: reduce ? 1 : 0.4, opacity: 0 }}
                          animate={{ scale: 1, opacity: 1 }}
                          transition={{ type: 'spring', stiffness: 500, damping: 22 }}
                        >
                          <Check size={18} className="text-ok" aria-label="Correct answer" />
                        </motion.span>
                      )}
                      {s === 'wrong' && (
                        <motion.span
                          key="w"
                          initial={{ scale: reduce ? 1 : 0.4, opacity: 0 }}
                          animate={{ scale: 1, opacity: 1 }}
                          transition={{ type: 'spring', stiffness: 500, damping: 22 }}
                        >
                          <X size={18} className="text-bad" aria-label="Your answer, incorrect" />
                        </motion.span>
                      )}
                    </AnimatePresence>
                    {!checked && (
                      <span className="kbd max-sm:hidden" aria-hidden="true">
                        {k + 1}
                      </span>
                    )}
                  </motion.button>
                );
              })}
            </div>
            {err && (
              <p role="alert" className="mt-3 text-sm text-bad">
                {err}
              </p>
            )}

            {practice && !checked && q.keyed && <ConfidencePicker id={q.qid} value={conf} onChange={setConf} />}
            {checked && !rv && (
              <p className="mt-6 flex items-center gap-2 text-sm text-muted" role="status">
                {save === 'offline' ? (
                  <>
                    <CloudOff size={15} />
                    Saved on this device. The answer appears once you're back online.
                  </>
                ) : (
                  <>
                    <LoaderCircle size={15} className="animate-spin" />
                    Checking…
                  </>
                )}
              </p>
            )}
            <AnimatePresence>
              {checked && rv && (
                <motion.div
                  initial={{ opacity: 0, y: reduce ? 0 : 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.3, ease, delay: 0.05 }}
                >
                  <Feedback
                    q={{ ...q, ...rv, options: Object.fromEntries(q.options) }}
                    pick={a.choice}
                    conf={a.conf ?? null}
                    letter={display}
                    reordered={reordered}
                    topics={revealed[q.qid]?.topics}
                  />
                </motion.div>
              )}
            </AnimatePresence>

            <div className="mt-6 flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => go(i - 1)}
                disabled={i === 0}
                aria-label="Previous question"
              >
                <ArrowLeft size={16} />
                <span className="max-sm:hidden">Previous</span>
              </button>
              {!practice && a.choice && (
                <button type="button" className="btn btn-ghost btn-sm text-muted" onClick={clear}>
                  Clear choice
                </button>
              )}
              <span className="ml-auto" />
              {practice && !checked ? (
                <button type="button" className="btn btn-primary" onClick={check}>
                  Check answer
                </button>
              ) : i < N - 1 ? (
                <button
                  type="button"
                  className={`btn ${practice || a.choice ? 'btn-primary' : ''}`}
                  onClick={() => go(i + 1)}
                >
                  {a.choice || practice ? 'Next' : 'Skip'}
                  <ArrowRight size={16} />
                </button>
              ) : (
                <button type="button" className="btn btn-primary" onClick={wrapUp}>
                  <Send size={15} />
                  {done ? 'See results' : practice ? 'Finish' : 'Submit'}
                </button>
              )}
            </div>
          </motion.article>
        </AnimatePresence>
        <p className="mt-4 text-center text-xs text-faint max-sm:hidden">
          <span className="kbd">1</span>–<span className="kbd">{Math.min(9, q.options.length)}</span> choose ·{' '}
          <span className="kbd">Enter</span> {practice ? 'check, then next' : 'next'} · <span className="kbd">←</span>
          <span className="kbd">→</span> move · <span className="kbd">F</span> flag
        </p>
      </div>

      <aside className="xp-side" aria-label="Session">
        <section className="panel p-4">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>{p.deadline ? 'Time left' : 'Time elapsed'}</span>
            <span className={`badge ${practice ? 's-agreed' : 's-unchecked'}`}>{practice ? 'Practice' : 'Exam'}</span>
          </div>
          <Clock c={p} big />
          <p className="mt-3 text-xs text-muted">
            <span className="num text-ink">{answered}</span> of <span className="num">{N}</span> answered
            {flagged ? (
              <>
                {' '}
                · <span className="num text-signal">{flagged}</span> flagged
              </>
            ) : (
              ''
            )}
          </p>
        </section>
        <section className="panel p-4">
          <h2 className="mb-3 text-xs font-medium text-muted">Questions</h2>
          {grid}
        </section>
        <button type="button" className="btn btn-primary w-full justify-center" onClick={wrapUp}>
          <Send size={15} />
          {done ? 'See results' : practice ? 'Finish session' : 'Submit exam'}
        </button>
      </aside>

      <div id="xp-sheet" ref={sheet} popover="auto" className="xp-sheet panel">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-medium">Questions</h2>
          <span className="num text-xs text-muted">
            {answered}/{N} answered
          </span>
        </div>
        {grid}
      </div>

      <dialog ref={dialog} className="xp-dialog panel" aria-labelledby="xp-dlg-h">
        <h2 id="xp-dlg-h" className="text-lg font-medium">
          {practice ? 'Finish this session?' : 'Submit your exam?'}
        </h2>
        <p className="mt-2 text-sm text-muted">
          You answered <span className="num text-ink">{answered}</span> of <span className="num">{N}</span>.
          {N - answered > 0 && (
            <>
              {' '}
              <span className="num text-ink">{N - answered}</span> unanswered{!practice && ' will count as not correct'}
              .
            </>
          )}
          {flagged > 0 && (
            <>
              {' '}
              <span className="num text-signal">{flagged}</span> flagged.
            </>
          )}
        </p>
        {[
          ['Unanswered', p.items.map((x, n) => [x, n] as const).filter(([x]) => !ans[x.qid]?.choice)],
          ['Flagged', p.items.map((x, n) => [x, n] as const).filter(([x]) => ans[x.qid]?.flagged)],
        ].map(
          ([label, list]) =>
            (list as (readonly [PlayerItem, number])[]).length > 0 && (
              <div key={label as string} className="mt-4">
                <h3 className="text-xs text-muted">{label as string}</h3>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {(list as (readonly [PlayerItem, number])[]).slice(0, 40).map(([x, n]) => (
                    <button
                      key={x.qid}
                      type="button"
                      className="qcell w-9"
                      onClick={() => {
                        dialog.current?.close();
                        go(n);
                      }}
                      aria-label={`Go to question ${n + 1}`}
                    >
                      {n + 1}
                    </button>
                  ))}
                </div>
              </div>
            ),
        )}
        <div className="mt-6 flex justify-end gap-2">
          <button type="button" className="btn btn-ghost" onClick={() => dialog.current?.close()}>
            Keep working
          </button>
          <button type="button" className="btn btn-primary" onClick={submit} disabled={submitting}>
            {submitting ? <LoaderCircle size={15} className="animate-spin" /> : <Send size={15} />}
            {practice ? 'Finish' : 'Submit now'}
          </button>
        </div>
      </dialog>
    </div>
  );
}

export default calm(ExamPlayer);
