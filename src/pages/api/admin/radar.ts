import type { APIRoute } from 'astro';
import { classRadar, denied, isAdmin, nudgeStudent } from '../../../server/admin';
import { intId, readBody, reply } from '../../../server/http';

// Admin-only. GET → every student with readiness, backlog, last study day and flags. POST { id } → a one-tap nudge.
export const GET: APIRoute = ({ locals }) =>
  isAdmin(locals.user) ? Response.json(classRadar(), { headers: { 'cache-control': 'no-store' } }) : denied();

export const POST: APIRoute = async ({ request, locals }) => {
  if (!isAdmin(locals.user)) return denied();
  const b = await readBody(request);
  return reply(nudgeStudent(locals.user!.id, intId(b?.id)));
};
