import type { APIRoute } from 'astro';
import { createSmart } from '../../../server/exams';
import { readBody } from '../../../server/http';

// { count? } → a practice quiz of the questions that most need practice ("Smart 10").
// A plain form post (Home, Practice) is sent straight to the new quiz.
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const form = !request.headers.get('content-type')?.includes('json');
  const b = form ? null : await readBody(request);
  const id = createSmart(locals.user!.id, Number(b?.count) || 10);
  if (form) return redirect(typeof id === 'string' ? '/practice/builder' : `/practice/exam/${id}`, 303);
  return typeof id === 'string'
    ? Response.json({ error: id }, { status: 400 })
    : Response.json({ id, href: `/practice/exam/${id}` }, { status: 201 });
};
