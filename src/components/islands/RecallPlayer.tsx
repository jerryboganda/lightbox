// Recall mode: read the stem, answer in your head (or in the private box), reveal the paper's answer line and the facts,
// then grade yourself. Misses come back on the mistake schedule.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowLeft, ArrowRight, Check, Eye, Minus, X } from 'lucide-react';
import { PAPERS } from '../../lib/quiz';
import { toast } from '../../scripts/toast';
import type { RecallGrade, RecallItem } from '../../server/recall';
import SetEnd from './SetEnd';
import { calm } from './calm';

const SETS = [
  ['all', 'All'],
  ['due', 'Due again'],
  ['new', 'Not tried yet'],
  ['missed', 'Missed or partly'],
] as const;
type SetKey = (typeof SETS)[number][0];
const GRADES: [RecallGrade, string, string, typeof Check][] = [
  ['got', 'Got it', 'ok', Check],
  ['partial', 'Partly', 'signal', Minus],
  ['missed', 'Missed', 'bad', X],
];
const EASE = [0.16, 1, 0.3, 1] as const;

function RecallPlayer({ items, start, q: want }: { items: RecallItem[]; start: SetKey; q?: string | null }) {
  const [graded, setGraded] = useState<Map<string, RecallGrade>>(
    () => new Map(items.filter((x) => x.last).map((x) => [x.qid, x.last!])),
  );
  const [set, setSet] = useState<SetKey>(start);
  const [paper, setPaper] = useState('all');
  // A deep link (?q=) opens that question in the full list.
  const [i, setI] = useState(() => Math.max(0, want ? items.findIndex((x) => x.qid === want) : 0));
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const since = useRef(performance.now());
  // The set is fixed when chosen, so grading a question does not pull it out from under the student.
  const list = useMemo(
    () =>
      items.filter(
        (x) =>
          (paper === 'all' || x.paper === paper) &&
          (set === 'all' ||
            (set === 'due' && x.due) ||
            (set === 'new' && !x.last) ||
            (set === 'missed' && x.last && x.last !== 'got')),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, set, paper],
  );
  const q = list[Math.min(i, list.length - 1)];
  useEffect(() => {
    setShown(false);
    since.current = performance.now();
  }, [q?.qid]);
  const first = useRef(true);
  useEffect(() => {
    if (first.current)
      first.current = false; // keep a deep-linked question on the first render
    else setI(0);
  }, [set, paper]);

  const go = useCallback((d: number) => setI((x) => Math.max(0, Math.min(list.length - 1, x + d))), [list.length]);
  const grade = useCallback(
    async (g: RecallGrade) => {
      if (!q || !shown || busy) return;
      setBusy(true);
      const r = await fetch('/api/recall', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ qid: q.qid, grade: g, ms: Math.round(performance.now() - since.current) }),
      }).catch(() => null);
      setBusy(false);
      if (!r?.ok) return toast('Could not save that grade.', 'bad', { label: 'Try again', run: () => grade(g) });
      setGraded((m) => new Map(m).set(q.qid, g));
      if (g !== 'got') toast('It comes back tomorrow, then after 3, 7 and 21 days.', 'info');
      if (i < list.length - 1) go(1);
    },
    [q, shown, busy, i, list.length, go],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (/input|textarea|select/i.test(t.tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (!shown && (e.key === 'r' || e.key === 'R' || (e.key === 'Enter' && !t.closest('button, a')))) {
        e.preventDefault();
        setShown(true);
      } else if (shown && ['1', '2', '3'].includes(e.key)) grade(GRADES[Number(e.key) - 1][0]);
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'ArrowRight') go(1);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [shown, grade, go]);

  const done = list.filter((x) => graded.has(x.qid)).length;
  return (
    <div className="mx-auto max-w-3xl">
      <div className="flex flex-wrap items-center gap-2">
        <div className="seg" role="radiogroup" aria-label="Paper">
          {[['all', 'Both papers'], ...Object.entries(PAPERS)].map(([k, l]) => (
            <button key={k} type="button" role="radio" aria-checked={paper === k} onClick={() => setPaper(k)}>
              {l}
            </button>
          ))}
        </div>
        <label className="sr-only" htmlFor="rc-set">
          Question set
        </label>
        <select
          id="rc-set"
          className="field !h-9 !w-auto"
          value={set}
          onChange={(e) => setSet(e.target.value as SetKey)}
        >
          {SETS.map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
        <span className="num ml-auto text-xs text-muted">
          {done}/{list.length} graded
        </span>
      </div>

      {!q ? (
        <div className="panel mt-5 grid place-items-center gap-2 px-6 py-14 text-center">
          <p className="font-medium">{set === 'due' ? 'Nothing is due again right now' : 'No questions in this set'}</p>
          <button type="button" className="btn btn-sm mt-2" onClick={() => setSet('all')}>
            Show all recall questions
          </button>
        </div>
      ) : (
        <AnimatePresence mode="wait" initial={false}>
          <motion.article
            key={q.qid}
            className="panel mt-5 p-5 sm:p-7"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22, ease: EASE }}
            aria-labelledby="rc-stem"
          >
            <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
              <span className="num">
                Question {Math.min(i, list.length - 1) + 1} of {list.length}
              </span>
              <span aria-hidden="true">·</span>
              <span>{PAPERS[q.paper] ?? q.paper}</span>
              <span className="num text-faint">{q.qid.split('-')[1]}</span>
              {graded.get(q.qid) && <span className="badge s-neutral">last: {graded.get(q.qid)}</span>}
            </p>
            <h2 id="rc-stem" className="mt-3 text-[1.1rem] leading-relaxed sm:text-[1.2rem]">
              {q.stem}
            </h2>
            <label className="mt-5 block text-sm" htmlFor="rc-answer">
              Your answer <span className="text-muted">(private, never saved)</span>
            </label>
            <textarea id="rc-answer" key={q.qid} className="field mt-2 !h-20 resize-none py-2" />
            {!shown ? (
              <button type="button" className="btn btn-primary mt-4" onClick={() => setShown(true)}>
                <Eye size={16} aria-hidden="true" />
                Reveal the paper's answer
              </button>
            ) : (
              <div className="mt-5 space-y-3">
                <div className="rounded-xl border border-line bg-sunk p-4 text-sm">
                  <p className="text-xs text-faint">Answer line in the paper</p>
                  <p className="longform mt-1">{q.answer}</p>
                  {q.facts.length > 0 && (
                    <>
                      <p className="mt-3 text-xs text-faint">Lightbox facts on this</p>
                      <ul className="mt-1 space-y-1.5">
                        {q.facts.map((f) => (
                          <li key={f.id} className="flex gap-2">
                            <a href={`/facts/${f.id}`} className={`badge s-${f.label} shrink-0`}>
                              {f.id}
                            </a>
                            <span className="longform">{f.fact}</span>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                  {q.topics.length > 0 && (
                    <p className="mt-3 flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="text-faint">Revise:</span>
                      {q.topics.map((t) => (
                        <a key={t.slug} href={t.href} className="chip">
                          {t.title}
                        </a>
                      ))}
                    </p>
                  )}
                </div>
                <div className="grid grid-cols-3 gap-2" role="group" aria-label="Grade yourself">
                  {GRADES.map(([g, label, c, I], k) => (
                    <button
                      key={g}
                      type="button"
                      className={`grade grade-${c}`}
                      onClick={() => grade(g)}
                      disabled={busy}
                    >
                      <I size={17} aria-hidden="true" />
                      <span>{label}</span>
                      <span className="kbd max-sm:hidden">{k + 1}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="mt-6 flex items-center gap-2">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => go(-1)}
                disabled={i === 0}
                aria-label="Previous question"
              >
                <ArrowLeft size={16} aria-hidden="true" />
              </button>
              {i < list.length - 1 && (
                <button type="button" className="btn ml-auto" onClick={() => go(1)}>
                  {graded.has(q.qid) ? 'Next' : 'Skip'}
                  <ArrowRight size={16} aria-hidden="true" />
                </button>
              )}
            </div>
            {i >= list.length - 1 && graded.has(q.qid) && (
              <SetEnd
                answered={done}
                total={list.length}
                onRestart={() => setI(0)}
                links={[
                  { href: '/practice/mcq', label: 'MCQ bank' },
                  { href: '/practice', label: 'Back to Practice' },
                ]}
              />
            )}
          </motion.article>
        </AnimatePresence>
      )}
      <p className="mt-4 text-center text-xs text-faint max-sm:hidden">
        <span className="kbd">R</span> reveal · <span className="kbd">1</span>–<span className="kbd">3</span> grade ·{' '}
        <span className="kbd">←</span> <span className="kbd">→</span> move
      </p>
    </div>
  );
}

export default calm(RecallPlayer);
