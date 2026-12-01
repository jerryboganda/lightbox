/// <reference types="astro/client" />
declare namespace App {
  interface Locals {
    user: import('./server/auth').SessionUser | null;
  }
}

// Flags and hand-offs the app keeps on window: "set up once" guards for scripts that survive page swaps, and
// requests made before an island hydrated (the palette, the study timer).
interface Window {
  lbPaletteWanted?: boolean;
  lbPaletteQuery?: string;
  lbPaletteReady?: boolean;
  lbPaletteKeys?: boolean;
  lbTimerWanted?: import('./scripts/timer').TimerRequest | null;
  lbTimerClicks?: boolean;
  lbSetPref?: (key: string, value: string) => void;
  lbFocusClick?: boolean;
  lbVisits?: boolean;
  lbReading?: boolean;
  lbLines?: boolean;
  lbShortcutKeys?: boolean;
  lbErrBeacon?: boolean;
  lbResultKeys?: boolean;
  lbAdmin?: boolean;
  lbCharts?: boolean;
}
