import type { APIRoute } from 'astro';
import { follow, sse } from '../../../server/ai';
import { markViva, vivaFinish, vivaQuestions } from '../../../server/viva';
import { fail, readBody } from '../../../server/http';

// GET ?topic= → { questions } (no AI needed). POST { factId, answer } → text/event-stream: the AI examiner's mark.
// PUT { missed: factIds } → { added }: the missed facts become weak spots.
export const GET: APIRoute = ({ url }) => {
  const qs = vivaQuestions(String(url.searchParams.get('topic') ?? ''));
  return qs
    ? Response.json({ questions: qs }, { headers: { 'cache-control': 'no-store' } })
    : fail('Topic not found.', 404);
};

export const POST: APIRoute = async ({ request, locals }) => {
  const b = await readBody(request);
  if (!b) return fail('Invalid request.');
  const ac = follow(request.signal);
  return sse(markViva(locals.user!.id, b.factId, b.answer, ac.signal), ac);
};

export const PUT: APIRoute = async ({ request, locals }) => {
  const b = await readBody(request);
  return Response.json({ added: vivaFinish(locals.user!.id, b?.missed) });
};
