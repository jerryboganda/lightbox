import { describe, expect, it } from 'vitest';
import { questionFacts } from '../../src/server/qlinks';
import { mcqTopics } from '../../src/server/analytics';
import { mcqs } from '../../src/lib/data';

// A question is about one or two facts on its page, not every fact printed there.
describe('question-to-fact links', () => {
  it('pick the facts a question is about', () => {
    expect(questionFacts('FEB2025-Q12').map((f) => f.id)).toEqual(['F-M-013']);
    expect(questionFacts('FEB2025-Q13').map((f) => f.id)).toEqual(['F-M-014']);
    expect(questionFacts('AUG2025-Q01').map((f) => f.id)).toEqual(['F-AUG-001']);
  });

  it('link every question to at least one fact on its own page', () => {
    for (const m of mcqs) expect(questionFacts(m.qid).length, m.qid).toBeGreaterThan(0);
    const narrow = mcqs.filter((m) => questionFacts(m.qid).length <= 2).length;
    // The rest are vague stems ("Patient is bulky what will u do"), which rightly fall back to the whole page.
    expect(narrow / mcqs.length).toBeGreaterThan(0.7);
  });

  it('blame only the linked facts’ topics for a wrong answer', () => {
    expect(mcqTopics.get('FEB2025-Q12')).toEqual(['hematometrocolpos']);
    expect(mcqTopics.get('AUG2025-Q01')).toEqual(['hepatic-artery-variants']);
  });
});
