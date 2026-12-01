import type { APIRoute } from 'astro';
import { denied, isAdmin } from '../../../server/admin';
import { aiEnabled } from '../../../server/ai';
import { PREWARM_KINDS, prewarmStatus, prewarmTargets, runPrewarm, stopPrewarm } from '../../../server/prewarm';
import { fail, readBody } from '../../../server/http';

// Admin-only pre-generation of shared AI answers. GET → { status, missing: { aid, explain, mistake } };
// POST { kinds, limit (1-2000), now } starts a run (at night unless now); DELETE stops it after the current answer.
export const GET: APIRoute = ({ locals }) => {
  if (!isAdmin(locals.user)) return denied();
  const missing = Object.fromEntries(PREWARM_KINDS.map((k) => [k, prewarmTargets([k]).length]));
  return Response.json(
    { status: prewarmStatus(), missing, ai: aiEnabled() },
    { headers: { 'cache-control': 'no-store' } },
  );
};

export const POST: APIRoute = async ({ request, locals }) => {
  if (!isAdmin(locals.user)) return denied();
  if (!aiEnabled()) return fail('AI is not configured on this server.', 503);
  const b = await readBody(request);
  const kinds = Array.isArray(b?.kinds)
    ? b.kinds.filter((k): k is (typeof PREWARM_KINDS)[number] => (PREWARM_KINDS as readonly unknown[]).includes(k))
    : [];
  const limit = Number(b?.limit);
  if (!kinds.length) return fail('Pick what to make.');
  if (!Number.isInteger(limit) || limit < 1 || limit > 2000) return fail('Make between 1 and 2000 answers per run.');
  if (prewarmStatus().running) return fail('A run is already going.', 409);
  void runPrewarm(locals.user!.id, { kinds, limit, now: b?.now === true });
  return Response.json({ status: prewarmStatus() });
};

export const DELETE: APIRoute = ({ locals }) => {
  if (!isAdmin(locals.user)) return denied();
  stopPrewarm();
  return Response.json({ status: prewarmStatus() });
};
