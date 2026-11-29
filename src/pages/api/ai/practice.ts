import type { APIRoute } from 'astro';
import { recordAiAttempt } from '../../../server/ai-practice';
import { fail, intId, readBody } from '../../../server/http';

// { id, choice } → an answer to an approved AI question is saved; a miss comes back on the mistake schedule.
export const POST: APIRoute = async ({ request, locals }) => {
  const b = await readBody(request);
  const r = recordAiAttempt(locals.user!.id, intId(b?.id), b?.choice);
  return r ? Response.json(r) : fail('Unknown question or option.');
};
