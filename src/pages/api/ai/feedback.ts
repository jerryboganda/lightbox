import type { APIRoute } from 'astro';
import { setFeedback } from '../../../server/ai';
import { fail, readBody } from '../../../server/http';

// { kind: 'tutor' | 'explain' | 'mistake' | 'aid' | 'coach', ref, vote: 1 | -1 | 0, reason? }. 0 clears the vote;
// reason (wrong, unclear, unsourced, long, other) says why an answer was marked down.
export const POST: APIRoute = async ({ request, locals }) => {
  const b = await readBody(request);
  if (!b) return fail('Invalid request.');
  const err = setFeedback(locals.user!.id, b.kind, b.ref, b.vote, b.reason);
  return err ? fail(err) : Response.json({ ok: true });
};
