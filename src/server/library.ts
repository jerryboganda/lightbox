// The library at scale: studying a whole collection, and acting on many saved things at once.
import { db } from './db';
import { topicFacts } from './analytics';
import { topicQuestions } from './exams';
import { learnFacts } from './progress';
import { questionFacts, questionsOn } from './qlinks';
import {
  allHighlights,
  deleteHighlight,
  deleteUserCard,
  getCollection,
  item,
  saveNote,
  setCollectionItem,
  setMark,
  type Item,
} from './personal';
import { cardByFact, factById, mcqById, topicBySlug } from '../lib/data';
import { isPlayable } from '../lib/quiz';

const QUIZ_MAX = 40; // the builder's cap on exact questions

/** The facts an item stands for: itself, a topic's facts, or what a question is about. */
function factsOf(it: Item): string[] {
  if (it.type === 'fact') return [it.id];
  if (it.type === 'topic') return topicFacts.get(it.id) ?? [];
  if (it.type === 'mcq') return questionFacts(it.id).map((f) => f.id);
  if (it.type === 'card') return cardByFact.has(it.id) ? [it.id] : [];
  return [];
}

/**
 * What a collection asks to be studied: its flashcards (the facts behind every item) and up to 40 questions,
 * the collection's own questions first, then questions on its facts, then on its topics. Null when the
 * collection is private to someone else.
 */
export function collectionStudy(uid: number, cid: number) {
  const c = getCollection(uid, cid);
  if (!c) return null;
  const facts = new Set<string>(),
    qids: string[] = [];
  const addQ = (qid: string) => {
    const m = mcqById.get(qid);
    if (m && isPlayable(m) && !qids.includes(qid)) qids.push(qid);
  };
  for (const it of c.items) if (it.type === 'mcq') addQ(it.id);
  for (const it of c.items) {
    for (const f of factsOf(it)) facts.add(f);
    if (it.type === 'fact') questionsOn(it.id).forEach(addQ);
  }
  for (const it of c.items) if (it.type === 'topic') topicQuestions(it.id).forEach((p) => addQ(p.qid));
  return {
    name: c.name,
    cards: [...facts].filter((id) => cardByFact.has(id)),
    qids: qids.slice(0, QUIZ_MAX),
  };
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** Facts behind the user's highlights (or just these ones): the fact it was made on, or topic lines holding the quote. */
export function highlightFacts(uid: number, only?: number[]) {
  const want = only && new Set(only);
  const ids = new Set<string>();
  for (const h of allHighlights(uid)) {
    if (want && !want.has(h.id)) continue;
    if (h.factId && factById.has(h.factId)) {
      ids.add(h.factId);
      continue;
    }
    const t = topicBySlug.get(/^\/study\/[\w-]+\/([\w-]+)/.exec(h.path)?.[1] ?? '');
    const q = squash(h.quote);
    if (!t || q.length < 4) continue;
    for (const s of t.sections)
      for (const b of s.bullets)
        if (squash(b.text).includes(q) || q.includes(squash(b.text))) b.ids.forEach((id) => ids.add(id));
  }
  return [...ids];
}

const MAX = 500;
type Bulk =
  | { done: number }
  | {
      error: string;
    };

/**
 * One request for many library rows:
 * - unmark { kind, items }: remove bookmarks or weak marks
 * - collect { collection, items }: add to one of the user's collections
 * - learn { items } / learn-highlights { ids }: put the facts behind them in the flashcard deck
 * - delete-highlights / delete-cards { ids }, delete-notes { items }
 * Everything is limited to the user's own rows.
 */
export function bulkLibrary(uid: number, b: Record<string, unknown> | null): Bulk {
  const items = (Array.isArray(b?.items) ? b.items : [])
    .slice(0, MAX)
    .map((x) => item(uid, (x as Item)?.type, (x as Item)?.id))
    .filter((x): x is Item => !!x);
  const ids = (Array.isArray(b?.ids) ? b.ids : []).slice(0, MAX).filter((x): x is number => Number.isSafeInteger(x));
  return db.transaction((): Bulk => {
    switch (b?.action) {
      case 'unmark':
        if (b.kind !== 'bookmark' && b.kind !== 'weak') return { error: 'Unknown mark.' };
        return { done: items.filter((it) => setMark(uid, it, b.kind, false)).length };
      case 'collect': {
        const cid = Number(b.collection);
        if (!getCollection(uid, cid)?.owner) return { error: 'Choose one of your collections.' };
        const n = items.filter((it) => it.type !== 'card' && setCollectionItem(uid, cid, it, true)).length;
        return n || !items.length ? { done: n } : { error: 'That collection is full.' };
      }
      case 'learn':
        return { done: learnFacts(uid, items.flatMap(factsOf)).added };
      case 'learn-highlights':
        return { done: ids.length ? learnFacts(uid, highlightFacts(uid, ids)).added : 0 };
      case 'delete-highlights':
        return { done: ids.filter((id) => deleteHighlight(uid, id)).length };
      case 'delete-cards':
        return { done: ids.filter((id) => deleteUserCard(uid, id)).length };
      case 'delete-notes':
        return { done: items.filter((it) => saveNote(uid, it, '') !== null).length };
      default:
        return { error: 'Unknown action.' };
    }
  })();
}
