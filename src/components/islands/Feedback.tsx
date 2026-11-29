// What a student sees after answering a past-paper question: the same block in the bank, in quizzes and on results.
// The key (or why there is none), the paper's answer line, the evidence, "Why B, not C?", the topics it tests and
// what happens next (the mistake bank). A disputed key is shown as two positions and never scored.
import type { ReactNode } from 'react';
import { CircleAlert, ExternalLink, Info } from 'lucide-react';
import { isContested, verdictBadge } from '../../lib/quiz';
import { host, urls } from '../../lib/text';
import AiMistake from './AiMistake';

export interface FeedbackQuestion {
  qid: string;
  options: Record<string, string>;
  key?: string;
  keyEvidence?: string;
  myAnswer?: string;
  confidence?: string;
  reason?: string;
  verdict?: string;
  evidence?: string;
  note?: string;
  notBlind?: boolean;
  notBlindReason?: string;
}
export interface TopicLink {
  slug: string;
  title: string;
  href: string;
}
export type Confidence = 'sure' | 'unsure' | 'guess';

export default function Feedback({
  q,
  pick,
  conf = null,
  letter = (l) => l,
  reordered = false,
  topics = [],
  saved = 'ok',
  onSaveAgain,
  ai = true,
  children,
}: {
  q: FeedbackQuestion;
  pick: string | null;
  conf?: Confidence | null;
  /** How an option letter is shown (shuffled quizzes letter options by position). */
  letter?: (l: string) => string;
  reordered?: boolean;
  /** The topics the question is about, for "revise this". */
  topics?: TopicLink[];
  /** 'failed': the answer did not reach the server, so it is in no history or mistake bank. 'n/a': not recorded here. */
  saved?: 'ok' | 'failed' | 'n/a';
  onSaveAgain?: () => void;
  /** "Why B, not C?" needs the island to be live. */
  ai?: boolean;
  children?: ReactNode;
}) {
  const key = q.key || '';
  const contested = isContested(q.verdict ?? '');
  const scored = !!key && !contested;
  const wrong = scored && !!pick && pick !== key;
  const vb = verdictBadge(q.verdict ?? '', key);
  const links = urls(q.evidence ?? '');
  return (
    <div className="mt-6 space-y-3 rounded-xl border border-line bg-sunk p-4 text-sm" role="status">
      <div className="flex flex-wrap items-center gap-2">
        {contested ? (
          <span className="font-medium">Unscored: the key is disputed.</span>
        ) : !key ? (
          <span className="font-medium">No answer key in the source. Unscored.</span>
        ) : !pick ? (
          <span className="font-medium">The key is {letter(key)}.</span>
        ) : pick === key ? (
          <span className="font-medium text-ok">Correct.</span>
        ) : (
          <span className="font-medium text-bad">The key says {letter(key)}.</span>
        )}
        {vb && <span className={`badge ${vb[0]}`}>{vb[1]}</span>}
      </div>
      {contested && (
        <div className="flex gap-2 rounded-lg bg-bad/10 px-3 py-2 text-ink">
          <CircleAlert size={16} className="mt-0.5 shrink-0 text-bad" aria-hidden="true" />
          <div className="space-y-1">
            <p>
              <span className="text-muted">Printed key: </span>
              {key ? `${letter(key)}) ${q.options[key] ?? ''}` : 'no usable key'}
            </p>
            {q.myAnswer && (
              <p>
                <span className="text-muted">Answered blind by Lightbox: </span>
                {letter(q.myAnswer)}) {q.options[q.myAnswer] ?? ''}
                {q.confidence && <span className="text-muted"> ({q.confidence} confidence)</span>}
              </p>
            )}
            <p className="text-muted">Both positions are kept. Read the evidence below before you choose.</p>
          </div>
        </div>
      )}
      {q.keyEvidence && (
        <p className="text-muted">
          <span className="text-faint">Answer line in the source{reordered ? ' (paper lettering)' : ''}: </span>
          {q.keyEvidence}
        </p>
      )}
      {!key && q.myAnswer && (
        <p className="text-muted">
          <span className="text-ink">Lightbox's blind answer, unverified: {letter(q.myAnswer)}</span>
          {q.confidence && ` (${q.confidence} confidence)`}. {q.reason}
        </p>
      )}
      {scored && q.myAnswer && q.myAnswer !== key && (
        <p className="flex gap-2 text-muted">
          <CircleAlert size={16} className="mt-0.5 shrink-0 text-signal" aria-hidden="true" />
          <span>
            Answered blind, Lightbox chose {letter(q.myAnswer)}. {q.reason}
          </span>
        </p>
      )}
      {q.note && <p className="longform text-muted">{q.note}</p>}
      {links.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {links.map((u) => (
            <a key={u} href={u} target="_blank" rel="noopener noreferrer" className="chip">
              <ExternalLink size={13} aria-hidden="true" />
              {host(u)}
            </a>
          ))}
        </div>
      )}
      {q.notBlind && (
        <p className="flex gap-2 text-xs text-muted">
          <Info size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
          {q.notBlindReason}
        </p>
      )}
      {topics.length > 0 && (
        <p className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-faint">Revise:</span>
          {topics.map((t) => (
            <a key={t.slug} href={t.href} className="chip">
              {t.title}
            </a>
          ))}
        </p>
      )}
      {ai && key && pick && pick !== key && Object.hasOwn(q.options, key) && Object.hasOwn(q.options, pick) && (
        <AiMistake key={`${q.qid}-${pick}`} qid={q.qid} choice={pick} keyLetter={key} contested={contested} />
      )}
      {saved === 'failed' ? (
        <p className="flex flex-wrap items-center gap-2 text-xs text-bad" role="alert">
          This answer was not saved, so it is not in your history or mistakes.
          {onSaveAgain && (
            <button type="button" className="btn btn-sm" onClick={onSaveAgain}>
              Save again
            </button>
          )}
        </p>
      ) : saved === 'ok' ? (
        <>
          {wrong && (
            <p className="text-xs text-faint">
              Added to your mistakes. It comes back tomorrow, then after 3, 7 and 21 days.
            </p>
          )}
          {scored && pick === key && conf === 'guess' && (
            <p className="text-xs text-signal">
              Right, but a guess. It joins your mistakes so it comes back until you know it.
            </p>
          )}
          {wrong && conf === 'sure' && (
            <p className="text-xs text-signal">
              You were sure. Confident errors stick, so read the explanation closely.
            </p>
          )}
        </>
      ) : null}
      {children}
    </div>
  );
}

/** "How sure are you?" before checking an answer. Optional: guesses come back even when right. */
export function ConfidencePicker({
  id,
  value,
  onChange,
}: {
  id: string;
  value: Confidence | null;
  onChange: (c: Confidence | null) => void;
}) {
  const CONF: [Confidence, string][] = [
    ['sure', 'Sure'],
    ['unsure', 'Unsure'],
    ['guess', 'Guess'],
  ];
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-muted">
      <span id={`conf-${id}`}>How sure are you?</span>
      <div className="seg !h-8 text-xs" role="radiogroup" aria-labelledby={`conf-${id}`}>
        {CONF.map(([v, l]) => (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={value === v}
            onClick={() => onChange(value === v ? null : v)}
          >
            {l}
          </button>
        ))}
      </div>
      <span className="text-faint">Optional. Guesses come back even when right.</span>
    </div>
  );
}
