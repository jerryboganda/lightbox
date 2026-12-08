import type { APIRoute } from 'astro';
import stats from '../../data/stats.json';
import { db } from '../../server/db';

// Used by the container health check, the deploy script and the smoke test. `version` is the image tag that is live
// (TAG in the server's .env), so a deploy can confirm the new image answered.
export const GET: APIRoute = () => {
  db.prepare('SELECT 1').get();
  return Response.json({ ok: true, facts: stats.facts, data: stats.generatedAt, version: process.env.TAG || null });
};
