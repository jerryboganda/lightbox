import type { APIRoute } from 'astro';
import { leaderboard, setBoardHidden } from '../../../server/class';
import { readBody } from '../../../server/http';

// ?board=week|all. Students who hid themselves are left off for everyone else.
export const GET: APIRoute = ({ locals, url }) => {
  const board = url.searchParams.get('board') === 'all' ? 'all' : 'week';
  const me = locals.user!.id;
  return Response.json(
    leaderboard(board)
      .filter((r) => !r.hidden || r.id === me)
      .map((r) => ({ ...r, you: r.id === me })),
  );
};

// { hidden: boolean } (JSON) or a form post with hidden=1|0: take yourself off the board others see, or back on.
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const form = request.headers.get('content-type')?.includes('form');
  const hidden = form ? (await request.formData()).get('hidden') === '1' : (await readBody(request))?.hidden === true;
  setBoardHidden(locals.user!.id, hidden);
  return form ? redirect('/class#board', 303) : Response.json({ hidden });
};
