import type { APIRoute } from 'astro';
import { dismissMistake, mistakeCounts, openMistakes, restoreMistake } from '../../server/mistakes';
import { fail, readBody } from '../../server/http';

// The mistake bank: open mistakes (due first) and counts.
export const GET: APIRoute = ({ locals }) => {
  const uid = locals.user!.id;
  return Response.json(
    { items: openMistakes(uid), counts: mistakeCounts(uid), now: Date.now() },
    { headers: { 'cache-control': 'no-store' } },
  );
};

// { qid } → undo "I've got this"
export const POST: APIRoute = async ({ locals, request }) => {
  const b = await readBody(request);
  const qid = typeof b?.qid === 'string' ? b.qid.slice(0, 40) : '';
  return restoreMistake(locals.user!.id, qid) ? Response.json({ ok: true }) : fail('Nothing to restore.', 404);
};

// ?qid= → "I've got this"
export const DELETE: APIRoute = ({ locals, url }) =>
  dismissMistake(locals.user!.id, String(url.searchParams.get('qid') ?? '').slice(0, 40))
    ? Response.json({ ok: true })
    : fail('Not in your mistake bank.', 404);
