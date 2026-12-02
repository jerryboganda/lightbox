import { describe, expect, it } from 'vitest';
import { contrast } from '../../src/server/study';
import type { Topic } from '../../src/lib/data';

// Comparing look-alikes: what is the same in both is set aside, and what tells them apart comes first.
const note = (slug: string, key: string[], diff: string[] = []): Topic => ({
  slug,
  system: 'neuro',
  title: slug,
  oneLiner: '',
  sections: [
    { heading: 'Key points', bullets: key.map((text) => ({ text, ids: [], label: 'cited' })) },
    ...(diff.length
      ? [{ heading: 'Differentials', bullets: diff.map((text) => ({ text, ids: [], label: 'agreed' as const })) }]
      : []),
  ],
});
const edh = note('edh', [
  'Extradural haematoma is biconvex and limited by sutures',
  'A lucid interval is seen in about a third of patients',
  'Usually from a tear of the middle meningeal artery',
]);
const sdh = note('sdh', [
  'Subdural haematoma is crescentic and crosses sutures',
  'A lucid interval is seen in about a third of patients',
  'Bridging vein tear, common in the elderly and in alcoholics',
]);

describe('contrasting look-alike notes', () => {
  it('sets aside lines both notes share', () => {
    const c = contrast([edh, sdh]);
    expect(c.shared.has(edh.sections[0].bullets[1])).toBe(true);
    expect(c.shared.has(sdh.sections[0].bullets[1])).toBe(true);
    expect(c.shared.has(edh.sections[0].bullets[0])).toBe(false);
  });

  it('lists what tells each one apart, never a shared line', () => {
    const [a, b] = contrast([edh, sdh]).apart;
    expect(a.lines.map((l) => l.text)).toContain('Usually from a tear of the middle meningeal artery');
    expect(a.lines.map((l) => l.text)).toContain('Extradural haematoma is biconvex and limited by sutures');
    expect(b.lines.map((l) => l.text)).toContain('Bridging vein tear, common in the elderly and in alcoholics');
    for (const x of [a, b]) expect(x.lines.some((l) => l.text.startsWith('A lucid interval'))).toBe(false);
    expect(a.lines.length).toBeLessThanOrEqual(4);
  });

  it('has nothing to contrast with a single note', () => {
    expect(contrast([edh])).toMatchObject({ apart: [], shared: new Set() });
  });
});
