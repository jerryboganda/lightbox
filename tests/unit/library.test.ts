import { beforeAll, describe, expect, it } from 'vitest';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import {
  addHighlight,
  allHighlights,
  createCollection,
  getCollection,
  listMarks,
  setCollectionItem,
  setMark,
  updateCollection,
} from '../../src/server/personal';
import { bulkLibrary, collectionStudy } from '../../src/server/library';
import { srsQueue } from '../../src/server/progress';
import { topicFacts } from '../../src/server/analytics';
import { cardByFact, facts, mcqs, topics } from '../../src/lib/data';
import { questionFacts } from '../../src/server/qlinks';

// The library works on many things at once, and a collection can be studied, not only read.
const user = async (name: string) => {
  await createUser(null, name, name, 'member');
  return (db.prepare('SELECT id FROM users WHERE username = ?').get(name) as { id: number }).id;
};
const withCard = facts.filter((f) => cardByFact.has(f.id));
const topic = topics.find((t) => (topicFacts.get(t.slug) ?? []).filter((f) => cardByFact.has(f)).length >= 3)!;
const q = mcqs.find((m) => Object.keys(m.options).length > 1 && questionFacts(m.qid).length)!;

let me = 0,
  other = 0,
  col = 0;
beforeAll(async () => {
  me = await user('lib-me');
  other = await user('lib-other');
  col = (createCollection(me, 'Revision') as { id: number }).id;
  setCollectionItem(me, col, { type: 'fact', id: withCard[0].id }, true);
  setCollectionItem(me, col, { type: 'topic', id: topic.slug }, true);
  setCollectionItem(me, col, { type: 'mcq', id: q.qid }, true);
});

describe('studying a collection', () => {
  it('gathers the flashcards and questions behind every item', () => {
    const s = collectionStudy(me, col)!;
    expect(s.cards).toContain(withCard[0].id);
    for (const f of (topicFacts.get(topic.slug) ?? []).filter((f) => cardByFact.has(f))) expect(s.cards).toContain(f);
    expect(s.qids[0]).toBe(q.qid); // the collection's own questions come first
    expect(s.qids.length).toBeLessThanOrEqual(40);
  });

  it('is open to classmates only once the collection is shared', () => {
    expect(collectionStudy(other, col)).toBeNull();
    updateCollection(me, col, { shared: true });
    expect(collectionStudy(other, col)?.cards.length).toBeGreaterThan(0);
  });

  it('puts the collection first in a flashcard session', () => {
    const s = collectionStudy(me, col)!;
    const fresh = srsQueue(me, { facts: s.cards }).fresh;
    expect(s.cards).toContain(fresh[0]);
  });
});

describe('bulk actions in the library', () => {
  it('remove several bookmarks at once, only the user’s own', () => {
    const a = { type: 'fact' as const, id: withCard[1].id },
      b = { type: 'fact' as const, id: withCard[2].id };
    setMark(me, a, 'bookmark', true);
    setMark(me, b, 'bookmark', true);
    setMark(other, a, 'bookmark', true);
    expect(bulkLibrary(me, { action: 'unmark', kind: 'bookmark', items: [a, b] })).toEqual({ done: 2 });
    expect(listMarks(me).filter((m) => m.kind === 'bookmark')).toHaveLength(0);
    expect(listMarks(other)).toHaveLength(1);
  });

  it('add several items to a collection', () => {
    const c2 = (createCollection(me, 'Bulk') as { id: number }).id;
    const items = withCard.slice(3, 6).map((f) => ({ type: 'fact' as const, id: f.id }));
    expect(bulkLibrary(me, { action: 'collect', collection: c2, items })).toEqual({ done: 3 });
    expect(getCollection(me, c2)!.items).toHaveLength(3);
    expect(bulkLibrary(other, { action: 'collect', collection: c2, items })).toMatchObject({
      error: expect.any(String),
    });
  });

  it('learn the facts behind the chosen items as flashcards', () => {
    const r = bulkLibrary(me, { action: 'learn', items: [{ type: 'topic', id: topic.slug }] });
    expect(r).toMatchObject({ done: expect.any(Number) });
    expect((r as { done: number }).done).toBeGreaterThanOrEqual(3);
  });

  it('delete several highlights, never another student’s', () => {
    const mine = [1, 2].map((n) =>
      addHighlight(me, { path: `/study/${topic.system}/${topic.slug}`, quote: `quote ${n}` })!,
    );
    const theirs = addHighlight(other, { path: `/study/${topic.system}/${topic.slug}`, quote: 'theirs' })!;
    expect(bulkLibrary(me, { action: 'delete-highlights', ids: [...mine, theirs] })).toEqual({ done: 2 });
    expect(allHighlights(me)).toHaveLength(0);
    expect(allHighlights(other)).toHaveLength(1);
  });

  it('learn the facts behind the chosen highlights only', async () => {
    const u = await user('lib-hl');
    const [f1, f2] = withCard.slice(10, 12);
    const a = addHighlight(u, { path: '/facts/' + f1.id, quote: 'first', factId: f1.id })!;
    addHighlight(u, { path: '/facts/' + f2.id, quote: 'second', factId: f2.id });
    expect(bulkLibrary(u, { action: 'learn-highlights', ids: [a] })).toEqual({ done: 1 });
    expect(srsQueue(u).due.map((d) => d.factId)).toEqual([f1.id]);
  });

  it('refuse an unknown action', () => {
    expect(bulkLibrary(me, { action: 'explode', items: [] })).toMatchObject({ error: expect.any(String) });
  });
});
