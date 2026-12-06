// Shared by the AI server code (telemetry) and the AI islands (badges): did an answer stand on Lightbox facts?
export type Grounded = 'grounded' | 'not-covered' | 'unsourced';
export const NOT_COVERED = 'Not covered in Lightbox notes yet';

/**
 * grounded: cites at least one fact it was given and no id it was not; not-covered: says the notes do not cover it;
 * unsourced: neither (or it cited ids it was never given), so treat it with care.
 */
export const grounding = (text: string, cites: number, invalid = 0): Grounded =>
  cites > 0 && invalid === 0
    ? 'grounded'
    : cites === 0 && text.toLowerCase().includes(NOT_COVERED.toLowerCase())
      ? 'not-covered'
      : 'unsourced';

/** What a reader should double-check: sentences that cite no fact, and numbers that appear in none of the facts. */
export interface Checks {
  uncited: number;
  numbers: string[];
}
const CITE = /\[F-[A-Z]+-\d{3,}[a-z]?(?:\s*,\s*F-[A-Z]+-\d{3,}[a-z]?)*\]/;

export function answerChecks(text: string, supplied: string[]): Checks {
  const facts = ` ${supplied.join(' ')} `;
  const lines = text.split(/\n+/).map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '')); // list markers are not numbers
  let uncited = 0;
  for (const line of lines)
    for (const s of line.split(/(?<=[.!?])\s+(?=[A-Z*])/)) {
      const words = s
        .replace(/\*\*[^*]+:\*\*/g, '')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      if (words.length < 6 || CITE.test(s) || s.toLowerCase().includes(NOT_COVERED.toLowerCase())) continue;
      uncited++;
    }
  const bare = lines.join(' ').replace(new RegExp(CITE.source, 'g'), ' ');
  const numbers = [...new Set(bare.match(/(?<![\w.-])\d+(?:\.\d+)?(?![\w.])/g) ?? [])].filter(
    (n) => !new RegExp(`(?<![\\d.])${n.replace('.', '\\.')}(?![\\d])`).test(facts),
  );
  return { uncited, numbers: numbers.slice(0, 5) };
}
