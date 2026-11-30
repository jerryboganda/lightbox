import type { APIRoute } from 'astro';
import { todayPlan } from '../../server/planner';

// Today's plan with each step's progress. ?m= (10-240) picks a new budget and ?rebuild=1 makes a fresh plan;
// without either the day's plan stays as it is.
export const GET: APIRoute = ({ locals, url }) => {
  const m = url.searchParams.has('m') ? Number(url.searchParams.get('m')) : undefined;
  return Response.json(todayPlan(locals.user!.id, m, url.searchParams.has('rebuild')), {
    headers: { 'cache-control': 'no-store' },
  });
};
