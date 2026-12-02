import type { APIRoute } from 'astro';
import { denied, isAdmin } from '../../../server/admin';
import { modelCheck } from '../../../server/learner';

// Admin-only. GET → how well the learner model predicted students' next answers, against plain accuracy.
// Recomputed at most every 10 minutes: it replays the model for many student-days.
let cached: { at: number; body: string } | null = null;
export const GET: APIRoute = ({ locals }) => {
  if (!isAdmin(locals.user)) return denied();
  if (!cached || Date.now() - cached.at > 600_000) cached = { at: Date.now(), body: JSON.stringify(modelCheck()) };
  return new Response(cached.body, { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
};
