import type { APIRoute } from 'astro';
import { snooze, unsnooze } from '../../../server/progress';
import { fail, readBody } from '../../../server/http';

// { factId } → "Not now": the card waits until tomorrow. DELETE with the same body takes it back.
const factOf = async (r: Request) => {
  const b = await readBody(r);
  return typeof b?.factId === 'string' ? b.factId.slice(0, 64) : '';
};

export const POST: APIRoute = async ({ request, locals }) => {
  const id = await factOf(request);
  return id && snooze(locals.user!.id, id) ? Response.json({ ok: true }) : fail('That card does not exist.', 404);
};

export const DELETE: APIRoute = async ({ request, locals }) => {
  const id = await factOf(request);
  if (!id) return fail('Say which card.');
  unsnooze(locals.user!.id, id);
  return Response.json({ ok: true });
};
