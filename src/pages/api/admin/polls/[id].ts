import type { APIRoute } from 'astro';
import { deletePoll, denied, isAdmin, setPollClosed } from '../../../../server/admin';
import { reply, intId, readBody } from '../../../../server/http';

// { closed: boolean }
export const PATCH: APIRoute = async ({ request, locals, params }) => {
  if (!isAdmin(locals.user)) return denied();
  const b = await readBody(request);
  return reply(setPollClosed(locals.user.id, intId(params.id), b?.closed));
};

export const DELETE: APIRoute = ({ locals, params }) =>
  isAdmin(locals.user) ? reply(deletePoll(locals.user.id, intId(params.id))) : denied();
