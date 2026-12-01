// Abbreviation help in notes: upper-case abbreviations Lightbox knows (src/lib/synonyms.ts) become <abbr> with the
// expansion, once per line, so a tap or hover says what "RML" stands for.
import { ABBR } from './synonyms';

export type Part = string | { abbr: string; full: string };

const title = (s: string) => s.replace(/\b(ct|mri|mr|us|pet|cxr|xr|ercp|mrcp)\b/g, (w) => w.toUpperCase());

export function abbrParts(text: string): Part[] {
  const out: Part[] = [];
  const seen = new Set<string>();
  let last = 0;
  for (const m of text.matchAll(/\b[A-Z][A-Z0-9]{1,7}\b/g)) {
    const key = m[0].toLowerCase(),
      full = ABBR[key]?.[0];
    if (!full || seen.has(key)) continue;
    seen.add(key);
    if (m.index! > last) out.push(text.slice(last, m.index));
    out.push({ abbr: m[0], full: title(full) });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
