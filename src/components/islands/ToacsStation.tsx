import { useCallback, useEffect, useRef, useState, type MouseEvent as RME } from 'react';
import { AnimatePresence, motion, useReducedMotionConfig } from 'motion/react';
import { Check, Eye, LoaderCircle, Minus, Sparkles, X, ZoomIn, ZoomOut } from 'lucide-react';
import { navigate } from 'astro:transitions/client';
import { toast } from '../../scripts/toast';
import { AiState, AiText, CutOff, Grounding, Thinking, Thumbs, quotaText, useAiStream, useReveal } from './AiText';
import { calm } from './calm';

export type Station = {
  file: string;
  src: string;
  w: number;
  h: number;
  caption: string;
  source: string;
  facts: { id: string; fact: string; label: string; labelText: string }[];
};
type Grade = 'got' | 'partial' | 'missed';
interface Props {
  id: number;
  seconds: number;
  stations: Station[];
  grades: Record<string, Grade>;
  ai?: boolean;
}

const ease = [0.16, 1, 0.3, 1] as const;
const GRADES: [Grade, string, string, typeof Check][] = [
  ['got', 'Got it', 'ok', Check],
  ['partial', 'Partly', 'signal', Minus],
  ['missed', 'Missed', 'bad', X],
];
const R = 27,
  C = 2 * Math.PI * R;

/** The AI coach: marks the private answer against this page's facts and suggests a grade. The student still grades. */
function Coach({
  exam,
  file,
  text,
  onGrade,
}: {
  exam: number;
  file: string;
  text: () => string;
  onGrade: (g: Grade | null) => void;
}) {
  const s = useAiStream('/api/ai/coach');
  const live = s.phase === 'wait' || s.phase === 'stream';
  const shown = useReveal(s.text, true);
  const revealing = shown.length < s.text.length;
  useEffect(() => {
    onGrade(s.phase === 'done' ? (s.done?.grade ?? null) : null);
  }, [s.phase]); // eslint-disable-line react-hooks/exhaustive-deps
  const ask = () => {
    const a = text().trim();
    if (a.length < 3) {
      toast('Write your answer first, then ask the coach.', 'bad');
      document.getElementById('ts-answer')?.focus();
      return;
    }
    s.run({ exam, item: file, answer: a });
  };
  if (s.phase === 'idle') {
    return (
      <button type="button" className="ai-chip is-act mt-4" onClick={ask}>
        <Sparkles size={13} aria-hidden="true" />
        Ask the AI coach to mark my answer
      </button>
    );
  }
  return (
    <section className="ai-surface mt-4 p-3.5" aria-label="AI coach">
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="ai-mark">
          <Sparkles size={12} aria-hidden="true" />
          AI coach
        </span>
        <span className="ai-note">Not verified. You decide the grade.</span>
      </header>
      <div className="mt-2.5 text-sm" aria-live="polite" aria-busy={live || revealing}>
        {s.phase === 'wait' && (
          <Thinking label="Checking your answer against the facts…" since={s.since} waiting={s.waiting} />
        )}
        {s.text && (
          <AiText text={shown} cites={s.phase === 'done' ? (s.done?.cites ?? []) : null} caret={live || revealing} />
        )}
        {s.phase === 'error' && (
          <div className={s.text ? 'mt-3' : ''}>
            <AiState status={s.status} error={s.error} code={s.code} onRetry={ask} />
          </div>
        )}
      </div>
      {s.phase === 'done' && !revealing && (
        <footer className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-2.5">
          <CutOff cut={s.done?.cut} onAgain={ask} />
          <Grounding grounded={s.done?.grounded} cites={s.done?.cites?.length} checks={s.done?.checks} />
          <p className="ai-note">{quotaText(s.done?.quota)}</p>
          <span className="ml-auto">
            <Thumbs kind="coach" refId={`${exam}:${file}`} />
          </span>
        </footer>
      )}
    </section>
  );
}

function ToacsStation(p: Props) {
  const reduce = useReducedMotionConfig();
  const [grades, setGrades] = useState(p.grades);
  const [i, setI] = useState(() =>
    Math.max(
      0,
      p.stations.findIndex((s) => !p.grades[s.file]),
    ),
  );
  const [revealed, setRevealed] = useState(false);
  const [left, setLeft] = useState(p.seconds);
  const [zoom, setZoom] = useState<{ x: number; y: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState('');
  const [suggest, setSuggest] = useState<Grade | null>(null);
  const t0 = useRef(0);
  const used = useRef(0);
  const answer = useRef<HTMLTextAreaElement>(null);
  const model = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLHeadingElement>(null);
  const grading = useRef(false); // a ref, so two quick key presses cannot both grade
  const reopen = useRef(false);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const refocus = useRef(false);
  const s = p.stations[i];

  const reveal = useCallback((auto = false) => {
    used.current = Date.now() - t0.current;
    setRevealed(true);
    setLive(auto ? 'Time. The model answer is shown.' : 'Model answer shown.');
  }, []);

  useEffect(() => {
    // The station's clock survives a reload: its start time is kept for this tab.
    const key = `lb-ts-${p.id}-${p.stations[i].file}`;
    let start = Date.now();
    try {
      start = Number(sessionStorage.getItem(key)) || start;
      sessionStorage.setItem(key, String(start));
    } catch {}
    t0.current = start;
    setLeft(Math.max(0, p.seconds - (Date.now() - start) / 1000));
    // A graded station, or one whose grade was just undone, opens with its answer, ready to grade again.
    setRevealed(reopen.current || !!grades[p.stations[i].file]);
    reopen.current = false;
    setZoom(null);
    setSuggest(null);
    if (answer.current) answer.current.value = '';
    // The grade buttons just unmounted: keep keyboard focus on the station.
    if (refocus.current) {
      refocus.current = false;
      head.current?.focus();
    }
    const next = p.stations[i + 1];
    if (next) new Image().src = next.src;
  }, [i]);

  // On phones the answer opens below the fold: bring it up.
  useEffect(() => {
    if (revealed) model.current?.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
  }, [revealed]);

  useEffect(() => {
    if (revealed) return;
    const t = setInterval(() => {
      const l = Math.max(0, p.seconds - (Date.now() - t0.current) / 1000);
      setLeft(l);
      if (l <= 0) {
        clearInterval(t);
        reveal(true);
      }
    }, 200);
    return () => clearInterval(t);
  }, [revealed, i, reveal]);

  const save = (item: string, choice: Grade | null, pos: number) =>
    fetch(`/api/exams/${p.id}/answer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ item, choice, ms: choice ? Math.round(used.current) : 0, pos }),
    }).catch(() => null);
  // Ends the session; a failed request says so and offers to try again.
  const finish = async (): Promise<void> => {
    setBusy(true);
    const r = await fetch(`/api/exams/${p.id}/finish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    }).catch(() => null);
    if (r?.ok) return navigate(location.pathname, { history: 'replace' });
    setBusy(false);
    toast('Could not finish the session. Check your connection.', 'bad', { label: 'Try again', run: finish });
  };
  const go = (k: number) => {
    if (k < 0 || k >= p.stations.length || k === i || busy) return;
    setI(k);
  };
  const grade = async (g: Grade): Promise<void> => {
    if (!revealed || grading.current) return;
    grading.current = true;
    setBusy(true);
    const inPanel = !!model.current?.contains(document.activeElement); // the revealed panel is about to unmount
    const at = i,
      was = grades[s.file] ?? null;
    const r = await save(s.file, g, Math.min(i + 1, p.stations.length - 1));
    if (!r?.ok) {
      grading.current = false;
      setBusy(false);
      toast('Could not save that grade.', 'bad', { label: 'Try again', run: () => grade(g) });
      return;
    }
    const all = { ...grades, [s.file]: g };
    setGrades(all);
    navigator.vibrate?.(8);
    const next = p.stations.findIndex((x, k) => k > i && !all[x.file]);
    const any = next >= 0 ? next : p.stations.findIndex((x) => !all[x.file]);
    grading.current = false;
    if (any < 0) return finish();
    refocus.current = inPanel;
    setI(any);
    setBusy(false);
    // A mis-tapped grade is one tap from being taken back.
    toast(`Station ${at + 1}: ${GRADES.find(([x]) => x === g)![1]}`, 'ok', {
      label: 'Undo',
      run: async () => {
        const u = await save(p.stations[at].file, was, at);
        if (!u?.ok) return toast('Could not undo that grade.', 'bad');
        setGrades((gs) => {
          const n = { ...gs };
          if (was) n[p.stations[at].file] = was;
          else delete n[p.stations[at].file];
          return n;
        });
        reopen.current = true;
        setI(at);
      },
    });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (/input|select|textarea/i.test(t.tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (!revealed && (e.key === 'r' || e.key === 'R' || (e.key === 'Enter' && !t.closest('button,a')))) {
        e.preventDefault();
        reveal();
      } else if (revealed && ['1', '2', '3'].includes(e.key)) grade(GRADES[Number(e.key) - 1][0]);
      else if (e.key === 'z' || e.key === 'Z') setZoom((z) => (z ? null : { x: 50, y: 50 }));
      else if (zoom && e.key.startsWith('Arrow')) {
        // Zoomed: the arrows pan the image.
        e.preventDefault();
        const d = 8,
          clamp = (v: number) => Math.max(0, Math.min(100, v));
        setZoom(
          (z) =>
            z && {
              x: clamp(z.x + (e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0)),
              y: clamp(z.y + (e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0)),
            },
        );
      } else if (e.key === 'ArrowLeft') go(i - 1);
      else if (e.key === 'ArrowRight') go(i + 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const at = (e: RME) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * 100, y: ((e.clientY - r.top) / r.height) * 100 };
  };
  const state = left <= 5 ? 'bad' : left <= 10 ? 'signal' : 'accent';
  const done = Object.keys(grades).length;

  return (
    <div className="ts">
      <p className="sr-only" aria-live="assertive">
        {live}
      </p>
      <div
        className="ts-stage"
        onDoubleClick={(e) => setZoom((z) => (z ? null : at(e)))}
        onPointerMove={(e) => {
          if (!zoom) return;
          if (e.pointerType === 'mouse') return setZoom(at(e));
          // Touch: drag to pan the zoomed image.
          const last = drag.current;
          drag.current = { x: e.clientX, y: e.clientY };
          if (!last || e.buttons === 0) return;
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect(),
            clamp = (v: number) => Math.max(0, Math.min(100, v));
          setZoom({
            x: clamp(zoom.x - ((e.clientX - last.x) / r.width) * 100),
            y: clamp(zoom.y - ((e.clientY - last.y) / r.height) * 100),
          });
        }}
        onPointerDown={(e) => (drag.current = { x: e.clientX, y: e.clientY })}
        onPointerUp={() => (drag.current = null)}
        style={{ touchAction: zoom ? 'none' : undefined }}
      >
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.img
            key={s.file}
            src={s.src}
            width={s.w}
            height={s.h}
            alt={`Station ${i + 1} image. Caption hidden until you reveal.`}
            draggable={false}
            initial={{ opacity: 0, scale: reduce ? 1 : 1.03 }}
            animate={{ opacity: 1, scale: zoom ? 2.2 : 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: zoom === null ? 0.35 : 0.25, ease }}
            style={{ transformOrigin: zoom ? `${zoom.x}% ${zoom.y}%` : '50% 50%' }}
            className={zoom ? 'cursor-zoom-out' : 'cursor-zoom-in'}
          />
        </AnimatePresence>
        <span className="ts-tag">
          Station <span className="num">{i + 1}</span> of <span className="num">{p.stations.length}</span>
        </span>
        <button
          type="button"
          className="ts-zoom"
          onClick={() => setZoom((z) => (z ? null : { x: 50, y: 50 }))}
          aria-label={zoom ? 'Zoom out (Z)' : 'Zoom in (Z)'}
          aria-pressed={!!zoom}
        >
          {zoom ? <ZoomOut size={18} /> : <ZoomIn size={18} />}
        </button>
      </div>

      <aside className="ts-side" aria-label="Station">
        <ol className="ts-dots" aria-label={`${done} of ${p.stations.length} stations graded`}>
          {p.stations.map((x, k) => (
            <li key={x.file} data-g={grades[x.file]} aria-current={k === i ? 'step' : undefined}>
              <button
                type="button"
                onClick={() => go(k)}
                aria-label={`Station ${k + 1}${grades[x.file] ? `, graded ${grades[x.file]}` : ''}`}
              />
            </li>
          ))}
        </ol>
        <div className="mt-2 flex items-center gap-1 text-xs">
          <button type="button" className="btn btn-sm btn-ghost !px-2" onClick={() => go(i - 1)} disabled={i === 0}>
            Previous
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost !px-2"
            onClick={() => go(i + 1)}
            disabled={i === p.stations.length - 1}
          >
            {grades[s.file] ? 'Next' : 'Skip'}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost ml-auto !px-2"
            disabled={busy}
            onClick={() => {
              const left = p.stations.length - done;
              if (
                !left ||
                confirm(`Finish now? ${left} ungraded station${left === 1 ? '' : 's'} will count as missed.`)
              )
                finish();
            }}
          >
            Finish
          </button>
        </div>
        <div className="mt-4 flex items-center gap-4">
          <div
            className="relative grid h-[68px] w-[68px] shrink-0 place-items-center"
            role="timer"
            aria-label="Time left at this station"
          >
            <svg width="68" height="68" viewBox="0 0 68 68" className="absolute inset-0 -rotate-90" aria-hidden="true">
              <circle cx="34" cy="34" r={R} fill="none" stroke="var(--line)" strokeWidth="5" />
              <circle
                cx="34"
                cy="34"
                r={R}
                fill="none"
                stroke={`var(--${state})`}
                strokeWidth="5"
                strokeLinecap="round"
                strokeDasharray={C}
                style={{
                  strokeDashoffset: C * (1 - left / p.seconds),
                  transition: 'stroke-dashoffset 200ms linear, stroke 200ms',
                }}
              />
            </svg>
            <span
              className={`num text-lg ${revealed ? 'text-muted' : ''}`}
              style={{ color: revealed ? undefined : `var(--${state === 'accent' ? 'ink' : state})` }}
            >
              {Math.ceil(left)}
            </span>
          </div>
          <div className="min-w-0">
            <h2 ref={head} tabIndex={-1} className="font-medium">
              Station {i + 1}
            </h2>
            <p className="truncate text-sm text-muted">{s.source}</p>
          </div>
        </div>

        <label className="mt-5 block text-sm" htmlFor="ts-answer">
          Your answer{' '}
          <span className="text-muted">
            {p.ai ? '(private; sent to the AI only if you ask the coach, never saved)' : '(private, never saved)'}
          </span>
        </label>
        <textarea
          id="ts-answer"
          ref={answer}
          className={`field mt-2 resize-none py-2 leading-relaxed transition-[height] ${revealed ? '!h-16' : '!h-24'}`}
          placeholder="Findings and diagnosis…"
        />

        <AnimatePresence mode="wait" initial={false}>
          {!revealed ? (
            <motion.div key="look" exit={{ opacity: 0 }} transition={{ duration: 0.15 }}>
              <button type="button" className="btn btn-primary mt-4 w-full justify-center" onClick={() => reveal()}>
                <Eye size={16} />
                Reveal model answer
              </button>
              <p className="mt-3 text-xs text-muted">
                <span className="kbd">R</span> reveals; it also reveals itself when time runs out. Double-click the
                image, or press <span className="kbd">Z</span>, to zoom.
              </p>
            </motion.div>
          ) : (
            <motion.div
              key="reveal"
              ref={model}
              initial={{ opacity: 0, y: reduce ? 0 : 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.35, ease }}
            >
              <h3 id="ts-cap-h" className="mt-5 text-xs font-medium tracking-wide text-muted">
                SOURCE CAPTION
              </h3>
              <div className="ts-cap mt-1.5" role="region" aria-labelledby="ts-cap-h" tabIndex={0}>
                {s.caption || 'No source caption.'}
              </div>
              <h3 className="mt-4 text-xs font-medium tracking-wide text-muted">FACTS FROM THIS PAGE</h3>
              {s.facts.length ? (
                <ul className="mt-1.5 space-y-2">
                  {s.facts.map((f, k) => (
                    <motion.li
                      key={f.id}
                      initial={{ opacity: 0, x: reduce ? 0 : -6 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ delay: 0.1 + k * 0.06, duration: 0.3, ease }}
                      className="rounded-lg border border-line bg-sunk p-2.5 text-sm"
                    >
                      <span className="flex items-center gap-2">
                        <span className={`badge s-${f.label}`}>{f.labelText}</span>
                        <a href={`/facts/${f.id}`} className="num text-xs text-muted hover:text-accent">
                          {f.id}
                        </a>
                      </span>
                      <span className="longform mt-1 block">{f.fact}</span>
                    </motion.li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1.5 text-sm text-muted">
                  No model answer in the source; compare with the caption only.
                </p>
              )}
              {p.ai && (s.facts.length > 0 || !!s.caption) && (
                <Coach
                  key={s.file}
                  exam={p.id}
                  file={s.file}
                  text={() => answer.current?.value ?? ''}
                  onGrade={setSuggest}
                />
              )}
              <div className="mt-5 grid grid-cols-3 gap-2" role="group" aria-label="Grade yourself">
                {GRADES.map(([g, label, c, I], k) => (
                  <button
                    key={g}
                    type="button"
                    className={`grade grade-${c}${suggest === g ? ' ts-suggest' : ''}`}
                    onClick={() => grade(g)}
                    disabled={busy}
                    title={suggest === g ? 'The AI coach suggests this grade' : undefined}
                  >
                    {busy ? <LoaderCircle size={16} className="animate-spin" /> : <I size={17} />}
                    <span>{label}</span>
                    {suggest === g && <span className="sr-only"> (AI coach suggests)</span>}
                    <span className="kbd max-sm:hidden">{k + 1}</span>
                  </button>
                ))}
              </div>
              {suggest && (
                <p className="mt-2 text-xs text-muted">
                  The outlined grade is the coach's suggestion. Press the one you agree with.
                </p>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </aside>
    </div>
  );
}

export default calm(ToacsStation);
