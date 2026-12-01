import type { APIRoute } from 'astro';
import { denied, isAdmin, resetMany } from '../../../../server/admin';
import { readBody, reply } from '../../../../server/http';

// { ids } -> { created: [{ username, name, password }] }: new temporary passwords, shown once.
export const POST: APIRoute = async ({ request, locals }) => {
  if (!isAdmin(locals.user)) return denied();
  const b = await readBody(request);
  return reply(await resetMany(locals.user, b?.ids));
};
