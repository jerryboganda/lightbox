// Shown under the last question of a set, so the end of a list is never a disabled button.
import { RotateCcw, Shuffle } from 'lucide-react';
import NextStep from './NextStep';

export default function SetEnd({
  answered,
  total,
  right,
  onRestart,
  onShuffle,
  links = [],
}: {
  answered: number;
  total: number;
  /** Right answers among the answered ones, when they can be scored. */
  right?: number;
  onRestart: () => void;
  onShuffle?: () => void;
  links?: { href: string; label: string }[];
}) {
  return (
    <section className="mt-6 rounded-xl border border-accent/30 bg-accent/5 p-4" aria-label="End of this set">
      <h2 className="font-medium">End of this set</h2>
      <p className="mt-1 text-sm text-muted">
        You answered <span className="num text-ink">{answered}</span> of <span className="num">{total}</span>
        {right !== undefined && answered > 0 && (
          <>
            , <span className="num text-ink">{right}</span> right
          </>
        )}
        .
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className="btn btn-sm" onClick={onRestart}>
          <RotateCcw size={14} aria-hidden="true" />
          Back to the first question
        </button>
        {onShuffle && (
          <button type="button" className="btn btn-sm" onClick={onShuffle}>
            <Shuffle size={14} aria-hidden="true" />
            Shuffle and go again
          </button>
        )}
        {links.map((l) => (
          <a key={l.href} href={l.href} className="btn btn-sm btn-ghost">
            {l.label}
          </a>
        ))}
      </div>
      <NextStep className="mt-3" />
    </section>
  );
}
