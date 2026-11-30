import type { APIRoute } from 'astro';
import { recordActive } from '../../server/activity';
import { fail, readBody } from '../../server/http';

// { kind: 'read', startedAt, seconds, clientId } from a page that was on screen and in use; counts as study time.
export const POST: APIRoute = async ({ request, locals }) => {
  const b = await readBody(request);
  return recordActive(locals.user!.id, b?.kind, b?.startedAt, b?.seconds, b?.clientId)
    ? new Response(null, { status: 204 })
    : fail('That reading time does not add up.');
};
