// Viva mode: one oral-exam question at a time. Answer in your own words, reveal the card (and, with AI on, ask the
// examiner to mark it), then grade yourself. The end shows the score, offers the missed cards, and marks them weak.
import { useEffect, useRef, useState } from 'react';
import { Check, Layers, LoaderCircle, Mic, RotateCcw, Sparkles } from 'lucide-react';
import type { VivaQuestion } from '../../server/viva';
import { AiState, AiText, CutOff, Grounding, Thinking, useAiStream } from './AiText';
import { toast } from '../../scripts/toast';
import { calm } from './calm';

type Grade = 'got' | 'partial' | 'missed';
const GRADES: [Grade, string, string][] = [
  ['got', 'Got it', 'ok'],
  ['partial', 'Partly', 'signal'],
  ['missed', 'Missed', 'bad'],
];

function VivaPlayer({ slug, title, href, ai }: { slug: string; title: string; href: string; ai: boolean }) {
  const [qs, setQs] = useState<VivaQuestion[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [i, setI] = useState(0);
  const [shown, setShown] = useState(false);
  const [grades, setGrades] = useState<Grade[]>([]);
  const [learning, setLearning] = useState(false);
  const [weakMarked, setWeakMarked] = useState<number | null>(null);
  const answer = useRef<HTMLTextAreaElement>(null);
  const s = useAiStream('/api/ai/viva');

  const load = async () => {
    setFailed(false);
    setQs(null);
    const r = await fetch(`/api/ai/viva?topic=${encodeURIComponent(slug)}`).catch(() => null);
    const j = r?.ok ? await r.json().catch(() => null) : null;
    if (!j?.questions) return setFailed(true);
    setQs(j.questions);
    setI(0);
    setGrades([]);
    setShown(false);
    setWeakMarked(null);
  };
  useEffect(() => {
    load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const q = qs?.[i];
  const finished = !!qs && i >= qs.length;
  const missed = qs ? qs.filter((_, k) => grades[k] === 'missed').map((x) => x.factId) : [];

  useEffect(() => {
    if (!finished || !missed.length || weakMarked !== null) return;
    fetch('/api/ai/viva', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ missed }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => setWeakMarked(j?.added ?? 0))
      .catch(() => setWeakMarked(0));
  }, [finished]); // eslint-disable-line react-hooks/exhaustive-deps

  const grade = (g: Grade) => {
    setGrades((x) => {
      const n = [...x];
      n[i] = g;
      return n;
    });
    setShown(false);
    s.stop();
    if (answer.current) answer.current.value = '';
    setI((k) => k + 1);
  };

  const learn = async () => {
    setLearning(true);
    const r = await fetch('/api/srs/learn', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ factIds: missed }),
    }).catch(() => null);
    const j = await r?.json().catch(() => null);
    setLearning(false);
    if (!r?.ok) return toast(j?.error ?? 'Could not add the cards', 'bad');
    toast(j.added ? `${j.added} card${j.added === 1 ? '' : 's'} added to your deck` : 'Already in your deck', 'ok');
  };

  if (failed)
    return (
      <div className="ai-state is-bad" role="alert">
        <span className="min-w-0 flex-1">Could not load the viva questions.</span>
        <button type="button" className="btn btn-sm" onClick={load}>
          Try again
        </button>
      </div>
    );
  if (!qs) return <div className="skeleton h-64" />;
  if (!qs.length)
    return (
      <p className="text-muted">
        This topic has no flashcards to ask yet.{' '}
        <a href={href} className="text-accent hover:underline">
          Back to {title}
        </a>
      </p>
    );

  if (finished) {
    const score = grades.reduce((n, g) => n + (g === 'got' ? 1 : g === 'partial' ? 0.5 : 0), 0);
    return (
      <section className="panel p-5" aria-label="Viva result">
        <h2 className="text-lg font-medium">
          Score <span className="num">{score}</span> / <span className="num">{qs.length}</span>
        </h2>
        <ul className="mt-3 space-y-2 text-sm">
          {qs.map((x, k) => (
            <li key={x.factId} className="flex gap-2">
              <span
                className={`badge ${grades[k] === 'got' ? 's-cited' : grades[k] === 'partial' ? 's-unchecked' : 's-disputed'}`}
              >
                {GRADES.find(([g]) => g === grades[k])?.[1]}
              </span>
              <span className="min-w-0">
                {x.question}{' '}
                <a href={`/facts/${x.factId}`} className="text-accent hover:underline">
                  {x.factId}
                </a>
              </span>
            </li>
          ))}
        </ul>
        {missed.length > 0 && (
          <p className="mt-3 text-sm text-muted">
            {weakMarked === null
              ? 'Marking what you missed as weak spots…'
              : `The ${missed.length} you missed ${missed.length === 1 ? 'is' : 'are'} now a weak spot${missed.length === 1 ? '' : 's'}, for drills and your high-yield sheet.`}
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          {missed.length > 0 && (
            <button type="button" className="btn btn-primary btn-sm" onClick={learn} disabled={learning}>
              {learning ? <LoaderCircle size={14} className="animate-spin" /> : <Layers size={14} />}
              Learn these cards
            </button>
          )}
          <button type="button" className="btn btn-sm" onClick={load}>
            <RotateCcw size={14} />
            Another viva
          </button>
          <a href={href} className="btn btn-sm btn-ghost">
            Back to {title}
          </a>
        </div>
      </section>
    );
  }

  const mark = () => {
    const a = answer.current?.value.trim() ?? '';
    if (a.length < 2) return toast('Say your answer first, then ask the examiner.', 'bad');
    setShown(true);
    s.run({ factId: q!.factId, answer: a });
  };

  return (
    <section className="panel p-5" aria-label={`Question ${i + 1} of ${qs.length}`}>
      <p className="flex items-center justify-between text-xs text-muted">
        <span>
          Question <span className="num">{i + 1}</span> of <span className="num">{qs.length}</span>
        </span>
        <span className="flex gap-1" aria-hidden="true">
          {qs.map((_, k) => (
            <span key={k} className={`size-2 rounded-full ${k < i ? 'bg-accent' : k === i ? 'bg-ink' : 'bg-line'}`} />
          ))}
        </span>
      </p>
      <h2 className="mt-3 text-lg">{q!.question}</h2>
      <label className="mt-4 block text-sm text-muted" htmlFor="viva-answer">
        Your answer, as you would say it
      </label>
      <textarea id="viva-answer" ref={answer} className="field mt-1 h-28 w-full" maxLength={1500} />
      {!shown ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className="btn btn-sm" onClick={() => setShown(true)}>
            <Mic size={14} />
            Reveal the answer
          </button>
          {ai && (
            <button type="button" className="btn btn-sm btn-primary" onClick={mark}>
              <Sparkles size={14} />
              Ask the examiner to mark it
            </button>
          )}
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          <div className="rounded-lg border border-line p-3 text-sm">
            <span className="text-xs text-faint">The card</span>
            <p className="mt-1">{q!.answer}</p>
            <a href={`/facts/${q!.factId}`} className="mt-1 inline-block text-xs text-accent hover:underline">
              {q!.factId}
            </a>
          </div>
          {s.phase !== 'idle' && (
            <div className="ai-surface p-3" aria-live="polite">
              <p className="ai-note">AI examiner · marks against the fact</p>
              {s.phase === 'wait' && <Thinking label="Marking…" since={s.since} waiting={s.waiting} />}
              {s.text && <AiText text={s.text} cites={s.phase === 'done' ? (s.done?.cites ?? []) : null} />}
              {s.phase === 'error' && <AiState status={s.status} error={s.error} code={s.code} onRetry={mark} />}
              {s.phase === 'done' && (
                <p className="mt-2 flex flex-wrap items-center gap-2">
                  <Grounding grounded={s.done?.grounded} cites={s.done?.cites?.length} checks={s.done?.checks} />
                </p>
              )}
              <CutOff cut={s.done?.cut} onAgain={mark} />
            </div>
          )}
          <div className="grid grid-cols-3 gap-2" role="group" aria-label="Grade yourself">
            {GRADES.map(([g, label, c]) => (
              <button key={g} type="button" className={`rate rate-${c}`} onClick={() => grade(g)}>
                {s.done?.grade === g && <Check size={14} aria-hidden="true" />}
                {label}
                {s.done?.grade === g && <span className="sr-only"> (the examiner suggests this)</span>}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

export default calm(VivaPlayer);
