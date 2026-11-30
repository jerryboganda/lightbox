import { useCallback, useEffect, useState } from 'react';
import { motion, useReducedMotionConfig } from 'motion/react';
import {
  ArrowRight,
  BookOpenText,
  Check,
  Images,
  Layers,
  LoaderCircle,
  Play,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Target,
  Undo2,
} from 'lucide-react';
import type { Plan, Step } from '../../server/planner';
import { readDone, saveDone, startStep } from './plan-start';
import { calm } from './calm';

const ICON = {
  review: Layers,
  mistakes: RotateCcw,
  new: Sparkles,
  quiz: Target,
  read: BookOpenText,
  toacs: Images,
} as const;
const BUDGETS = [15, 30, 60, 90];

/**
 * Home: one sentence on what to do now, one button that starts it, and the rest of today's plan below. Steps tick
 * themselves off from real work (the server counts the cards, answers and pages); a step can also be ticked by hand.
 */
function SmartToday({ initial }: { initial: Plan }) {
  const [plan, setPlan] = useState(initial);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [manual, setManual] = useState<Set<string>>(new Set());
  const [custom, setCustom] = useState(false);
  const reduce = useReducedMotionConfig();
  useEffect(() => setManual(readDone()), []);

  const load = useCallback(async (q: string, key: string) => {
    setBusy(key);
    setErr('');
    const r = await fetch(`/api/plan${q}`)
      .then((x) => (x.ok ? x.json() : null))
      .catch(() => null);
    setBusy('');
    if (r) setPlan(r);
    else setErr('Could not rebuild the plan. Check your connection.');
    return !!r;
  }, []);
  const pick = (m: number) => m !== plan.minutes && load(`?m=${m}`, 'm' + m);

  const toggle = (id: string, on?: boolean) =>
    setManual((d) => {
      const n = new Set(d);
      (on ?? !n.has(id)) ? n.add(id) : n.delete(id);
      saveDone(n);
      return n;
    });

  const start = async (s: Step) => {
    setErr('');
    setBusy(s.id);
    const e = await startStep(s);
    if (e) {
      setBusy('');
      setErr(e);
    }
  };

  const isDone = (s: Step) => !!s.complete || manual.has(s.id);
  const left = plan.steps.filter((s) => !isDone(s));
  const next = left[0];
  const preset = BUDGETS.includes(plan.minutes);
  return (
    <section className="panel overflow-hidden" aria-labelledby="plan-h">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0">
          <h2 id="plan-h" className="flex items-center gap-2 text-[0.95rem] font-medium">
            <Sparkles size={16} className="text-accent" aria-hidden="true" />
            Your plan for today
          </h2>
          <p className="mt-0.5 text-sm text-muted">
            {plan.focus ? (
              <>
                Focus: <span className="text-ink">{plan.focus.label}</span> ({plan.focus.why})
              </>
            ) : (
              'Built from what is due and what you have not tried.'
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="seg" role="radiogroup" aria-label="Time you have today">
            {BUDGETS.map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={plan.minutes === m}
                onClick={() => pick(m)}
                disabled={!!busy}
              >
                {busy === 'm' + m ? <LoaderCircle size={14} className="animate-spin" /> : null}
                {m} min
              </button>
            ))}
            <button type="button" role="radio" aria-checked={!preset} onClick={() => setCustom(true)} disabled={!!busy}>
              {preset ? 'Other' : `${plan.minutes} min`}
            </button>
          </div>
          {custom && (
            <form
              className="flex items-center gap-1.5"
              onSubmit={async (e) => {
                e.preventDefault();
                const m = Number(new FormData(e.currentTarget).get('m'));
                if (await load(`?m=${m}`, 'custom')) setCustom(false);
              }}
            >
              <label className="sr-only" htmlFor="plan-min">
                Minutes today, 10 to 240
              </label>
              <input
                id="plan-min"
                name="m"
                type="number"
                min={10}
                max={240}
                step={5}
                required
                autoFocus
                defaultValue={plan.minutes}
                className="field num h-8 w-20"
              />
              <button className="btn btn-sm" disabled={!!busy}>
                {busy === 'custom' ? <LoaderCircle size={14} className="animate-spin" /> : null}
                Set
              </button>
            </form>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 px-5 py-4">
        <p className="min-w-0 flex-1 text-[0.95rem]" data-coach>
          {plan.coach}
        </p>
        {next && (
          <button
            type="button"
            className="btn btn-primary magnetic"
            onClick={() => start(next)}
            disabled={busy === next.id}
            aria-label={`${left.length < plan.steps.length ? 'Continue' : 'Start'} · ${next.title}`}
          >
            {busy === next.id ? <LoaderCircle size={16} className="animate-spin" /> : <Play size={16} />}
            {left.length < plan.steps.length ? 'Continue' : 'Start'}
            <span className="max-w-[14rem] truncate font-normal opacity-85 max-sm:hidden">· {next.title}</span>
            <ArrowRight size={16} aria-hidden="true" />
          </button>
        )}
      </div>

      {plan.steps.length === 0 ? (
        <p className="border-t border-line px-5 py-5 text-sm text-muted">
          Try a{' '}
          <a href="/practice/builder?mode=exam" className="text-accent hover:underline">
            timed exam
          </a>{' '}
          or the{' '}
          <a href="/practice/toacs" className="text-accent hover:underline">
            TOACS stations
          </a>
          .
        </p>
      ) : (
        <ol className="divide-y divide-line border-t border-line">
          {plan.steps.map((s, i) => {
            const I = ICON[s.kind],
              ok = isDone(s),
              isNext = s === next,
              auto = !!s.complete;
            return (
              <motion.li
                key={plan.minutes + s.id}
                initial={reduce ? false : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: i * 0.04, duration: 0.3 }}
                className={`flex items-center gap-3 px-5 py-3 ${ok ? 'opacity-60' : ''}`}
              >
                <button
                  type="button"
                  onClick={() => !auto && toggle(s.id)}
                  className={`grid size-7 shrink-0 place-items-center rounded-full border ${ok ? 'border-ok bg-ok/15 text-ok' : 'border-line text-muted hover:border-accent'}`}
                  aria-pressed={ok}
                  disabled={auto}
                  aria-label={
                    auto ? `"${s.title}" is done` : ok ? `Mark "${s.title}" not done` : `Mark "${s.title}" done`
                  }
                >
                  {ok ? <Check size={15} /> : <I size={14} />}
                </button>
                <div className="min-w-0 flex-1">
                  <div className={`text-sm ${ok ? 'line-through' : ''}`}>{s.title}</div>
                  <div className="truncate text-xs text-faint">{s.carried ? 'Done earlier today.' : s.detail}</div>
                </div>
                {!ok && !!s.n && s.n > 1 && !!s.done && (
                  <span className="num shrink-0 text-xs text-accent" aria-label={`${s.done} of ${s.n} done`}>
                    {s.done}/{s.n}
                  </span>
                )}
                <span className="num shrink-0 text-xs text-muted">{s.minutes} min</span>
                {ok ? (
                  !auto && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      onClick={() => toggle(s.id, false)}
                      aria-label={`Undo ${s.title}`}
                    >
                      <Undo2 size={14} />
                    </button>
                  )
                ) : (
                  <button
                    type="button"
                    className={`btn btn-sm ${isNext ? 'btn-primary' : ''}`}
                    onClick={() => start(s)}
                    disabled={busy === s.id}
                    aria-label={`Start ${s.title}`}
                  >
                    {busy === s.id ? <LoaderCircle size={14} className="animate-spin" /> : <Play size={14} />}Start
                  </button>
                )}
              </motion.li>
            );
          })}
        </ol>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-5 py-2.5 text-xs text-faint">
        <span>
          {left.length
            ? `About ${left.reduce((n, s) => n + s.minutes, 0)} min left · ${plan.steps.length - left.length} of ${plan.steps.length} done`
            : 'Plan complete. Anything more today is a bonus.'}
          {plan.pace?.personal && ` · timed at your pace (${plan.pace.cards} cards a minute)`}
        </span>
        {err ? (
          <span className="text-bad" role="alert">
            {err}
          </span>
        ) : (
          <span className="flex items-center gap-3">
            <button
              type="button"
              className="inline-flex items-center gap-1 hover:text-accent"
              onClick={() => load(`?m=${plan.minutes}&rebuild=1`, 'rebuild')}
              disabled={!!busy}
              title="Make a fresh plan from what is due now; finished steps stay finished"
            >
              <RefreshCw size={12} className={busy === 'rebuild' ? 'animate-spin' : ''} aria-hidden="true" />
              Rebuild
            </button>
            <a href="/?setup=1" className="hover:text-accent">
              Exam date and confidence
            </a>
          </span>
        )}
      </div>
    </section>
  );
}

export default calm(SmartToday);
