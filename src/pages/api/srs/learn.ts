import type { APIRoute } from 'astro';
import { learnFacts } from '../../../server/progress';
import { topicFacts } from '../../../server/analytics';
import { highlightFacts } from '../../../server/library';
import { fail, readBody } from '../../../server/http';

// { topic } | { factIds } | { from: 'highlights' } → adds those flashcards to the deck now.
export const POST: APIRoute = async ({ request, locals }) => {
  const b = await readBody(request);
  const uid = locals.user!.id;
  let ids: string[] | null = null;
  if (b && typeof b.topic === 'string') ids = topicFacts.get(b.topic) ?? null;
  else if (b && Array.isArray(b.factIds))
    ids = b.factIds.filter((x): x is string => typeof x === 'string').slice(0, 300);
  else if (b && b.from === 'highlights') ids = highlightFacts(uid);
  if (!ids) return fail('Nothing to learn.');
  const r = learnFacts(uid, ids);
  if (!r.ids.length)
    return fail(
      b?.from === 'highlights'
        ? 'None of your highlights sit on a fact with a flashcard yet.'
        : 'No flashcards here yet.',
      404,
    );
  return Response.json({ added: r.added, already: r.already, total: r.ids.length });
};
