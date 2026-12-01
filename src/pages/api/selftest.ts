import type { APIRoute } from 'astro';
import { recordSelfTest } from '../../server/learner';
import { fail, readBody } from '../../server/http';

// { factId, knew: boolean } after revealing a point or Quick check card: evidence for the learner model.
export const POST: APIRoute = async ({ request, locals }) => {
  const b = await readBody(request);
  return recordSelfTest(locals.user!.id, b?.factId, b?.knew)
    ? new Response(null, { status: 204 })
    : fail('Unknown fact.');
};
