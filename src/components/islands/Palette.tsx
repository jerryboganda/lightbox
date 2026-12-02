// The Ctrl K palette, loaded on first use: this island only listens for Ctrl K, "/" and the Search button
// (lb:palette), then fetches the dialog (cmdk, MiniSearch and the index) and opens it. Every page pays for a few
// lines of JavaScript instead of the whole search.
import { lazy, Suspense, useEffect, useState } from 'react';

const Dialog = lazy(() => import('./PaletteDialog'));
const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (/input|textarea|select/i.test(t.tagName) || t.isContentEditable);

export default function Palette({ isAdmin }: { isAdmin: boolean }) {
  const [wanted, setWanted] = useState(false);
  useEffect(() => {
    if (wanted) return; // the dialog has its own listeners from here on
    const want = () => {
      window.lbPaletteWanted = true;
      setWanted(true);
    };
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing(e.target))) {
        e.preventDefault();
        want();
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('lb:palette', want);
    window.lbPaletteReady = true;
    if (window.lbPaletteWanted) setWanted(true); // asked for before this island woke up
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('lb:palette', want);
    };
  }, [wanted]);
  return wanted ? (
    <Suspense fallback={null}>
      <Dialog isAdmin={isAdmin} />
    </Suspense>
  ) : null;
}
