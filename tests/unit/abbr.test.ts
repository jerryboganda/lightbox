import { describe, expect, it } from 'vitest';
import { abbrParts } from '../../src/lib/abbr';

describe('abbreviation help', () => {
  it('marks known upper-case abbreviations once per line and leaves the rest as text', () => {
    expect(abbrParts('RML collapse on CTPA; RML again, and pe stays lower case.')).toEqual([
      { abbr: 'RML', full: 'right middle lobe' },
      ' collapse on ',
      { abbr: 'CTPA', full: 'CT pulmonary angiography' },
      '; RML again, and pe stays lower case.',
    ]);
    expect(abbrParts('No abbreviations here.')).toEqual(['No abbreviations here.']);
  });
});

describe('rapid-review sheets', async () => {
  const { sheetFacts, numberParts } = await import('../../src/lib/sheets');
  it('lists a system’s facts of one kind, never unchecked ones', () => {
    const nums = sheetFacts('physics', 'numbers');
    expect(nums.length).toBeGreaterThan(0);
    expect(nums.every((f) => f.kind === 'number' && f.system === 'physics' && f.label !== 'unchecked')).toBe(true);
  });
  it('splits out the numbers so they can be covered', () => {
    expect(numberParts('Effective dose 7 mSv, 2.5 cm lesion')).toEqual([
      'Effective dose ',
      '7 mSv',
      ', ',
      '2.5 cm',
      ' lesion',
    ]);
  });
});
