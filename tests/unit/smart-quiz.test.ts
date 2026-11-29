import { describe, expect, it } from 'vitest';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import { createSmart, itemsOf, own, parseBuild, pool, smartPick } from '../../src/server/exams';
import { recordAttempt } from '../../src/server/progress';
import { mcqTopics } from '../../src/server/analytics';
import { mcqById } from '../../src/lib/data';
import { DAY } from '../../src/lib/time';
import { matcher } from '../../src/lib/quiz';

// "Smart 10": what most needs practice first, and builder links that carry a topic, a system and a count.
const user = async (name: string) => {
  await createUser(null, name, name, 'member');
  return (db.prepare('SELECT id FROM users WHERE username = ?').get(name) as { id: number }).id;
};
const keyed = pool.filter((p) => p.keyed);
const wrongOf = (qid: string) => Object.keys(mcqById.get(qid)!.options).find((k) => k !== mcqById.get(qid)!.key)!;

describe('Smart 10', () => {
  it('puts due mistakes first, then unseen questions, then the ones answered right longest ago', async () => {
    const uid = await user('smart-a');
    const [miss, old, recent] = keyed;
    recordAttempt(uid, miss.qid, wrongOf(miss.qid));
    db.prepare('UPDATE mistakes SET due = ? WHERE user_id = ?').run(Date.now() - DAY, uid);
    recordAttempt(uid, old.qid, mcqById.get(old.qid)!.key);
    db.prepare('UPDATE mcq_attempts SET created_at = ? WHERE user_id = ? AND qid = ?').run(
      Date.now() - 30 * DAY,
      uid,
      old.qid,
    );
    recordAttempt(uid, recent.qid, mcqById.get(recent.qid)!.key);
    const all = smartPick(uid, keyed.length);
    expect(all[0]).toBe(miss.qid);
    expect(all.indexOf(old.qid)).toBeLessThan(all.indexOf(recent.qid));
    expect(all.indexOf(keyed[3].qid)).toBeLessThan(all.indexOf(old.qid)); // unseen before seen
    expect(new Set(all).size).toBe(all.length);
  });

  it('becomes a practice quiz of up to 10 scorable questions', async () => {
    const uid = await user('smart-b');
    const id = createSmart(uid, 10) as number;
    const items = itemsOf(own(uid, id)!);
    expect(items).toHaveLength(10);
    expect(items.every((i) => keyed.some((p) => p.qid === i.q))).toBe(true);
  });
});

describe('builder links', () => {
  it('filter by topic', () => {
    const slug = [...mcqTopics.values()].flat()[0];
    const b = parseBuild({ mode: 'quiz', count: 10, filters: { topics: [slug, 'no-such-topic'] } });
    if (typeof b === 'string') throw new Error(b);
    expect(b.filters.topics).toEqual([slug]);
    const list = pool.filter(matcher(b.filters, { answered: [], wrong: [], marked: [] }));
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((p) => mcqTopics.get(p.qid)!.includes(slug))).toBe(true);
  });
});
