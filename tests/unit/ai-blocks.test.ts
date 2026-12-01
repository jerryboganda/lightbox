import { describe, expect, it } from 'vitest';
import { toBlocks } from '../../src/lib/ai-blocks';

// AI text is parsed into paragraphs, lists and (when the student asks "As a table") Markdown tables.
describe('AI text blocks', () => {
  it('reads a Markdown table, header and rows, skipping the divider', () => {
    expect(
      toBlocks('Compare:\n\n| Sign | RML | RLL |\n|---|:--:|---|\n| Border | Right heart | Diaphragm [F-M-001] |'),
    ).toEqual([
      { kind: 'p', lines: ['Compare:'] },
      { kind: 'table', head: ['Sign', 'RML', 'RLL'], rows: [['Border', 'Right heart', 'Diaphragm [F-M-001]']] },
    ]);
  });

  it('keeps lists and bold labels as before', () => {
    expect(toBlocks('**Why:** a\nb\n- one\n- two\n1. first')).toEqual([
      { kind: 'p', lines: ['**Why:** a', 'b'] },
      { kind: 'ul', items: ['one', 'two'] },
      { kind: 'ol', items: ['first'] },
    ]);
  });
});
