import type { APIRoute } from 'astro';
import { cachedHook } from '../../../server/ai';

// ?fact=F-… → { hook }: the memory hook from the class's shared AI explanation, if one was made. Never asks the AI.
export const GET: APIRoute = ({ url }) =>
  Response.json(
    { hook: cachedHook(String(url.searchParams.get('fact') ?? '').slice(0, 40)) },
    { headers: { 'cache-control': 'no-store' } },
  );
