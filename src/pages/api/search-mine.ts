import type { APIRoute } from 'astro';
import { db } from '../../server/db';
import { approvedMcqs } from '../../server/ai';
import { factById, mcqById, topicBySlug } from '../../lib/data';
import { clip } from '../../lib/text';
import { safePath } from '../../lib/safe-path';

// The member's own things for Ctrl K: notes, highlights, cards and collections, plus the class's approved AI
// questions. Never cached, since it is personal.
const noteHref = (type: string, id: string) =>
  type === 'topic'
    ? (() => {
        const t = topicBySlug.get(id);
        return t ? `/study/${t.system}/${t.slug}` : null;
      })()
    : type === 'fact'
      ? factById.has(id)
        ? `/facts/${id}`
        : null
      : type === 'mcq'
        ? mcqById.has(id)
          ? `/practice/mcq?q=${encodeURIComponent(id)}`
          : null
        : null;

export const GET: APIRoute = ({ locals }) => {
  const uid = locals.user!.id;
  const docs = [
    ...(
      db.prepare('SELECT item_type t, item_id id, body FROM notes WHERE user_id = ?').all(uid) as {
        t: string;
        id: string;
        body: string;
      }[]
    ).flatMap((n) => {
      const href = noteHref(n.t, n.id);
      return href
        ? [{ id: `note:${n.t}:${n.id}`, type: 'note', title: clip(n.body.replace(/\s+/g, ' '), 110), text: n.id, href }]
        : [];
    }),
    ...(
      db.prepare('SELECT id, path, quote, note FROM highlights WHERE user_id = ?').all(uid) as {
        id: number;
        path: string;
        quote: string;
        note: string | null;
      }[]
    ).flatMap((h) => {
      const href = safePath(h.path);
      return href ? [{ id: `hl:${h.id}`, type: 'highlight', title: clip(h.quote, 110), text: h.note ?? '', href }] : [];
    }),
    ...(
      db.prepare('SELECT id, front, back FROM user_cards WHERE user_id = ?').all(uid) as {
        id: number;
        front: string;
        back: string;
      }[]
    ).map((c) => ({
      id: `card:${c.id}`,
      type: 'card',
      title: clip(c.front, 110),
      text: clip(c.back, 160),
      href: `/practice/cards?focus=U${c.id}`,
    })),
    ...(
      db.prepare('SELECT id, name, description FROM collections WHERE user_id = ?').all(uid) as {
        id: number;
        name: string;
        description: string | null;
      }[]
    ).map((c) => ({
      id: `col:${c.id}`,
      type: 'collection',
      title: c.name,
      text: c.description ?? '',
      href: `/library/c/${c.id}`,
    })),
    ...approvedMcqs().map((m) => ({
      id: `AI-${m.id}`,
      type: 'ai',
      title: clip(m.stem, 120),
      text: Object.values(m.options).join(' · '),
      href: '/practice/ai',
    })),
  ];
  return Response.json(docs, { headers: { 'cache-control': 'no-store' } });
};
