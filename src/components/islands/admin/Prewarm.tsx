// Admin: make the class's shared AI answers ahead of time, so students open them at once.
import { useEffect, useState } from 'react';
import { LoaderCircle, Square, Zap } from 'lucide-react';
import { api, fail } from './kit';

type Kind = 'aid' | 'explain' | 'mistake';
const LABEL: Record<Kind, string> = {
  aid: 'Topic aids',
  explain: 'Fact explanations',
  mistake: 'Mistake explanations',
};
interface State {
  status: { running: boolean; total: number; done: number; failed: number; waiting: boolean; error: string };
  missing: Record<Kind, number>;
  ai: boolean;
}

export default function Prewarm() {
  const [s, setS] = useState<State | null>(null);
  const [kinds, setKinds] = useState<Kind[]>(['aid']);
  const [limit, setLimit] = useState(50);
  const [now, setNow] = useState(false);
  const load = () =>
    api<State>('/api/admin/prewarm', 'GET')
      .then(setS)
      .catch(() => {});
  useEffect(() => {
    load();
  }, []);
  useEffect(() => {
    if (!s?.status.running) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [s?.status.running]);

  const start = () => api('/api/admin/prewarm', 'POST', { kinds, limit, now }).then(load).catch(fail);
  const stop = () => api('/api/admin/prewarm', 'DELETE').then(load).catch(fail);

  if (!s) return <div className="skeleton h-24" />;
  const st = s.status;
  return (
    <div className="space-y-3 text-sm">
      <p className="text-muted">
        Still to make:{' '}
        {(Object.keys(LABEL) as Kind[]).map((k, i) => (
          <span key={k}>
            {i > 0 && ' · '}
            {LABEL[k]} <span className="num text-ink">{s.missing[k]}</span>
          </span>
        ))}
        . A run makes one answer at a time, leaves the other AI slot for students and uses no one&rsquo;s daily
        requests. Answers already made are skipped, so a run can stop and resume.
      </p>
      {st.running ? (
        <div className="flex flex-wrap items-center gap-3">
          <LoaderCircle size={16} className="animate-spin text-accent" aria-hidden="true" />
          <span role="status">
            {st.waiting
              ? 'Waiting for the night (1 to 6 am Pakistan time).'
              : `Made ${st.done} of ${st.total}${st.failed ? `, ${st.failed} failed` : ''}.`}
          </span>
          <button type="button" className="btn btn-sm" onClick={stop}>
            <Square size={14} aria-hidden="true" />
            Stop after this one
          </button>
        </div>
      ) : (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            start();
          }}
        >
          <fieldset className="flex flex-wrap gap-3">
            <legend className="sr-only">What to make</legend>
            {(Object.keys(LABEL) as Kind[]).map((k) => (
              <label key={k} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={kinds.includes(k)}
                  onChange={(e) => setKinds((x) => (e.target.checked ? [...x, k] : x.filter((y) => y !== k)))}
                />
                {LABEL[k]}
              </label>
            ))}
          </fieldset>
          <label className="flex items-center gap-1.5">
            Up to
            <input
              type="number"
              className="field num h-8 w-20"
              min={1}
              max={2000}
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
            />
            answers
          </label>
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={now} onChange={(e) => setNow(e.target.checked)} />
            Start now (otherwise at night)
          </label>
          <button className="btn btn-sm btn-primary" disabled={!s.ai || !kinds.length}>
            <Zap size={14} aria-hidden="true" />
            Pre-generate
          </button>
          {!s.ai && <span className="text-xs text-muted">AI is not configured on this server.</span>}
        </form>
      )}
      {!st.running && st.total > 0 && (
        <p className="text-xs text-muted" role="status">
          Last run: made {st.done} of {st.total}
          {st.failed ? `, ${st.failed} failed` : ''}
          {st.error ? `. Stopped: ${st.error}` : '.'}
        </p>
      )}
    </div>
  );
}
