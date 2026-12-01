// "Next in today's plan" on every end screen, so finishing one session leads straight to the next. Enter starts it.
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, LoaderCircle } from 'lucide-react';
import type { Plan, Step } from '../../server/planner';
import { readDone, startStep } from './plan-start';

export default function NextStep({ className = '' }: { className?: string }) {
  const [step, setStep] = useState<Step | null>(null);
  const [left, setLeft] = useState({ steps: 0, mins: 0 });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const btn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let live = true;
    fetch('/api/plan')
      .then((r) => (r.ok ? (r.json() as Promise<Plan>) : null))
      .then((p) => {
        if (!live || !p) return;
        const manual = readDone();
        const open = p.steps.filter((s) => !s.complete && !manual.has(s.id));
        setStep(open[0] ?? null);
        setLeft({ steps: open.length, mins: open.reduce((n, s) => n + s.minutes, 0) });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  const go = async () => {
    if (!step || busy) return;
    setBusy(true);
    setErr('');
    const e = await startStep(step);
    if (e) {
      setErr(e);
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!step) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key !== 'Enter' || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (t !== document.body && t !== btn.current) return; // fields, links and other buttons keep their Enter
      e.preventDefault();
      go();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!step) return null;
  return (
    <div
      className={`flex flex-wrap items-center gap-3 rounded-xl border border-accent/30 bg-accent/5 px-4 py-3 text-left ${className}`}
      aria-label="Next in today's plan"
      role="group"
    >
      <div className="min-w-0 flex-1">
        <div className="text-xs text-muted">
          Next in today&rsquo;s plan · about {left.mins} min left{left.steps > 1 ? ` in ${left.steps} steps` : ''}
        </div>
        <div className="text-sm">
          {step.title} <span className="num text-xs text-muted">· {step.minutes} min</span>
        </div>
        {err && (
          <p className="mt-1 text-xs text-bad" role="alert">
            {err}
          </p>
        )}
      </div>
      <span className="flex items-center gap-2">
        <span className="kbd max-sm:hidden" aria-hidden="true">
          Enter
        </span>
        <button ref={btn} type="button" className="btn btn-sm btn-primary" onClick={go} disabled={busy}>
          {busy ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : null}
          Continue
          <ArrowRight size={14} aria-hidden="true" />
        </button>
      </span>
    </div>
  );
}
