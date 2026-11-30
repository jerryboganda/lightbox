import type { APIRoute } from 'astro';
import { setGoals } from '../../server/analytics';
import { todayStats } from '../../server/daily';

// Goals plus today's progress toward them. PUT { cards, mcqs, minutes, examDate, auto }: auto lets the plan set them.
export const GET: APIRoute = ({ locals }) =>
  Response.json(todayStats(locals.user!.id), { headers: { 'cache-control': 'no-store' } });

export const PUT: APIRoute = async ({ request, locals }) => {
  const body = await request.json().catch(() => null);
  const r = setGoals(locals.user!.id, body);
  return typeof r === 'string'
    ? Response.json({ error: r }, { status: 400 })
    : Response.json(todayStats(locals.user!.id));
};
