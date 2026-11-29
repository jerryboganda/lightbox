import type { APIRoute } from 'astro';
import { srsUndo } from '../../../server/progress';
import { fail, readBody } from '../../../server/http';

// { clientId } of the member's latest rating of a card → that rating is taken back.
export const POST: APIRoute = async ({ request, locals }) => {
  const b = await readBody(request);
  const id = typeof b?.clientId === 'string' ? b.clientId.slice(0, 64) : '';
  if (!id) return fail('Say which review to undo.');
  return srsUndo(locals.user!.id, id)
    ? Response.json({ ok: true })
    : fail('Only your latest rating of a card can be undone.', 409);
};
