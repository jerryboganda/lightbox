import type { APIRoute } from 'astro';
import { saveAnswerToNotes } from '../../../server/ai';
import { fail, intId, readBody } from '../../../server/http';

// { id } of a tutor answer → appended to the member's note on the chat's topic (or first cited fact), labelled AI.
export const POST: APIRoute = async ({ request, locals }) => {
  const b = await readBody(request);
  const r = saveAnswerToNotes(locals.user!.id, intId(b?.id));
  return 'error' in r ? fail(r.error, 400) : Response.json(r);
};
