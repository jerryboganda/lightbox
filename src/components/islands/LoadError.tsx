// Shown instead of an endless skeleton when an island cannot fetch its data.
import { RotateCcw } from 'lucide-react';

export default function LoadError({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <div className="panel grid place-items-center gap-2 px-6 py-14 text-center" role="alert">
      <p className="font-medium">Could not load {what}</p>
      <p className="text-sm text-muted">Check your connection and try again.</p>
      <button type="button" className="btn btn-sm mt-2" onClick={onRetry}>
        <RotateCcw size={14} aria-hidden="true" />
        Try again
      </button>
    </div>
  );
}
