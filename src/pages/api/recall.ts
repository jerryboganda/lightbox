import type { APIRoute } from 'astro';
import { gradeRecall } from '../../server/recall';
import { fail, readBody } from '../../server/http';

// { qid, grade: 'got' | 'partial' | 'missed', ms } → the self-grade is saved; a miss comes back after a day.
export const POST: APIRoute = async ({ request, locals }) => {
  const b = await readBody(request);
  const err = gradeRecall(locals.user!.id, typeof b?.qid === 'string' ? b.qid.slice(0, 40) : '', b?.grade, b?.ms);
  return err ? fail(err) : Response.json({ ok: true });
};
