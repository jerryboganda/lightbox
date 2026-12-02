import type { APIRoute } from 'astro';
import { readBody } from '../../../server/http';
import { bulkLibrary } from '../../../server/library';

// Many library rows in one request: see bulkLibrary for the actions.
export const POST: APIRoute = async ({ request, locals }) => {
  const r = bulkLibrary(locals.user!.id, await readBody(request));
  return 'error' in r ? Response.json(r, { status: 400 }) : Response.json(r);
};
