// Rapid-review sheets: one list per system for each kind of fact, for a cover-and-reveal drill or a printout.
import { facts, type Fact } from './data';

export const SHEETS = {
  numbers: { label: 'Numbers', kinds: ['number'], blurb: 'Every figure, cut-off and size. The numbers are covered.' },
  classifications: {
    label: 'Classifications',
    kinds: ['classification', 'staging'],
    blurb: 'Grades, stages and types.',
  },
  'next-steps': {
    label: 'Next steps',
    kinds: ['next-step', 'management', 'protocol'],
    blurb: 'What to do next, and how to scan it.',
  },
  signs: { label: 'Signs', kinds: ['sign', 'diagnosis', 'differential'], blurb: 'Signs and what they point to.' },
  traps: {
    label: 'MCQ traps',
    kinds: ['mcq-trap'],
    blurb: 'Traps, and figures where the paper differs from the source.',
  },
} as const;
export type SheetKind = keyof typeof SHEETS;
export const isSheetKind = (k: unknown): k is SheetKind => typeof k === 'string' && Object.hasOwn(SHEETS, k);

/** The facts on one sheet, in note order. Traps also take every fact whose paper differs from its source. */
export function sheetFacts(system: string, kind: SheetKind): Fact[] {
  const kinds = SHEETS[kind].kinds as readonly string[];
  return facts.filter(
    (f) =>
      f.system === system &&
      f.label !== 'unchecked' &&
      (kinds.includes(f.kind) || (kind === 'traps' && !!f.paperDiffers)),
  );
}

/** Splits text so the numbers can be covered: [text, number, text, ...]. */
export const numberParts = (s: string) =>
  s.split(/(\d+(?:[.,]\d+)?\s?(?:%|mm|cm|ml|mL|mg|kg|HU|mSv|Gy|weeks?|days?|years?|hours?)?)/);
