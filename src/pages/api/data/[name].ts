import type { APIRoute } from 'astro';
import { cards, facts, mcqs } from '../../../lib/data';
import { publicMcq } from '../../../lib/quiz';

// Answer keys are not here: a question's key comes back when it is answered (POST /api/mcq/attempt).
const SETS: Record<string, () => unknown> = { facts: () => facts, anki: () => cards, mcqs: () => mcqs.map(publicMcq) };
const cache = new Map<string, string>();

export const GET: APIRoute = ({ params }) => {
  const name = params.name!.replace(/\.json$/, '');
  if (!(name in SETS)) return new Response('Not found', { status: 404 });
  if (!cache.has(name)) cache.set(name, JSON.stringify(SETS[name]()));
  return new Response(cache.get(name), {
    headers: { 'content-type': 'application/json', 'cache-control': 'private, max-age=600' },
  });
};
