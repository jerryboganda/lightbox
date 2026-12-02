import { describe, expect, it } from 'vitest';
import { locate } from '../../src/lib/anchor';

// A highlight finds its words again after a content update reflows or lightly edits the note.
const text =
  'Acute subdural haematoma is crescentic and crosses sutures. Extradural haematoma is biconvex and does not cross sutures. A lucid interval is classic.';
const at = (r: ReturnType<typeof locate>) => r && text.slice(r.start, r.end);

describe('locating a highlight', () => {
  it('finds the exact words, preferring the occurrence whose surroundings match', () => {
    const r = locate(text, { quote: 'cross', prefix: 'and does not ', suffix: ' sutures. A' });
    expect(r).toMatchObject({ exact: true, start: text.indexOf('does not cross') + 9 });
  });

  it('survives changed spacing, case and quote marks', () => {
    const r = locate(text, { quote: 'extradural  HAEMATOMA is ‘biconvex’', prefix: '', suffix: '' });
    expect(at(r)).toBe('Extradural haematoma is biconvex');
    expect(r?.exact).toBe(false);
  });

  it('survives a lightly edited sentence', () => {
    const r = locate(text, {
      quote: 'Extradural haematoma is lentiform and does not cross sutures',
      prefix: '',
      suffix: '',
    });
    expect(at(r)).toBe('Extradural haematoma is biconvex and does not cross sutures');
  });

  it('gives up when the words are gone', () => {
    expect(
      locate(text, { quote: 'Diffuse axonal injury shows petechial haemorrhage', prefix: '', suffix: '' }),
    ).toBeNull();
    expect(locate(text, { quote: 'xx', prefix: '', suffix: '' })).toBeNull();
  });
});

describe('re-saving a highlight that moved', () => {
  it('stores the words where they are now, for the owner only', async () => {
    const { createUser } = await import('../../src/server/auth');
    const { db } = await import('../../src/server/db');
    const { addHighlight, allHighlights, updateHighlight } = await import('../../src/server/personal');
    const id = async (n: string) => {
      await createUser(null, n, n, 'member');
      return (db.prepare('SELECT id FROM users WHERE username = ?').get(n) as { id: number }).id;
    };
    const me = await id('anchor-me'),
      other = await id('anchor-other');
    const h = addHighlight(me, { path: '/study/neuro/x', quote: 'old words', prefix: 'a ', suffix: ' b' })!;
    expect(updateHighlight(other, h, { quote: 'new words', prefix: '', suffix: '' })).toBe(false);
    expect(updateHighlight(me, h, { quote: 'new words', prefix: 'p', suffix: 's' })).toBe(true);
    expect(allHighlights(me)[0]).toMatchObject({ quote: 'new words', prefix: 'p', suffix: 's' });
    expect(updateHighlight(me, h, { quote: '' })).toBe(false);
  });
});
