import { describe, expect, it } from 'vitest';
import { Rating } from 'ts-fsrs';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import { recordAttempt, srsReview } from '../../src/server/progress';
import { highYield, troubleFacts } from '../../src/server/highyield';
import { questionFacts } from '../../src/server/qlinks';
import { cards, mcqs, SYSTEMS } from '../../src/lib/data';
import { isContested } from '../../src/lib/quiz';
import { DAY } from '../../src/lib/time';

const user = async (name: string) => {
  await createUser(null, name, name, 'member');
  return (db.prepare('SELECT id FROM users WHERE username = ?').get(name) as { id: number }).id;
};

describe('high-yield sheet that fades and fits', () => {
  it('drops a fact once it is remembered again', async () => {
    const u = await user('hy-fade');
    const f = cards[3].factId;
    srsReview(u, f, Rating.Again, Date.now() - 3 * DAY, 'hy-1');
    expect(troubleFacts(u).has(f)).toBe(true);
    // Remembered well since: high stability, reviewed just now.
    const c = JSON.parse(
      (db.prepare('SELECT card FROM srs_cards WHERE user_id = ? AND fact_id = ?').get(u, f) as { card: string }).card,
    );
    db.prepare('UPDATE srs_cards SET card = ? WHERE user_id = ? AND fact_id = ?').run(
      JSON.stringify({ ...c, state: 2, stability: 60, last_review: new Date().toISOString() }),
      u,
      f,
    );
    db.prepare('DELETE FROM srs_log WHERE user_id = ?').run(u);
    expect(troubleFacts(u).has(f)).toBe(false);
  });

  it('takes facts from the mistake bank and narrows to a system or one page', async () => {
    const u = await user('hy-miss');
    const q = mcqs.find(
      (m) => m.key && !isContested(m.verdict) && Object.keys(m.options).length > 1 && questionFacts(m.qid).length,
    )!;
    recordAttempt(
      u,
      q.qid,
      Object.keys(q.options).find((k) => k !== q.key)!,
    );
    const f = questionFacts(q.qid)[0];
    expect(troubleFacts(u).get(f.id)?.why).toMatch(/missed in a question/);
    const sys = highYield(u, { system: f.system });
    expect(sys.facts.every((x) => x.fact.system === f.system)).toBe(true);
    const other = Object.keys(SYSTEMS).find((s) => s !== f.system)!;
    expect(highYield(u, { system: other }).facts.some((x) => x.fact.id === f.id)).toBe(false);
    const page = highYield(u, { mode: 'tonight' });
    expect(page.topics.length).toBeLessThanOrEqual(4);
    expect(page.facts.length).toBeLessThanOrEqual(12);
  });
});
