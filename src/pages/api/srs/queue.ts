import type { APIRoute } from 'astro';
import { srsQueue } from '../../../server/progress';
import { collectionStudy } from '../../../server/library';

// ?topic=, ?sys= or ?col= (a collection) put those cards first.
export const GET: APIRoute = ({ locals, url }) => {
  const uid = locals.user!.id,
    col = Number(url.searchParams.get('col'));
  const facts = Number.isSafeInteger(col) && col > 0 ? (collectionStudy(uid, col)?.cards ?? null) : null;
  return Response.json(
    srsQueue(uid, { topic: url.searchParams.get('topic'), system: url.searchParams.get('sys'), facts }),
    { headers: { 'cache-control': 'no-store' } },
  );
};
