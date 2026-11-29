import type { APIRoute } from 'astro';
import { noteVisit } from '../../server/progress';
import { visitFor } from '../../server/visits';
import { fail, readBody } from '../../server/http';

// { path } of a topic, fact or source page that is now on screen.
export const POST: APIRoute = async ({ request, locals }) => {
  const b = await readBody(request);
  const v = typeof b?.path === 'string' && b.path.length <= 300 ? visitFor(b.path) : null;
  if (!v) return fail('That page is not kept in your history.', 404);
  noteVisit(locals.user!.id, v.kind, v.ref, v.title);
  return new Response(null, { status: 204 });
};
