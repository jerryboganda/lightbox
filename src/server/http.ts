// Request and response helpers shared by the API routes.

/** The request's JSON object body, else null. */
export const readBody = async (r: Request) => {
  const b = await r.json().catch(() => null);
  return b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
};

/** A positive integer id, else 0. */
export const intId = (v: unknown) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
};

/** A JSON error response. */
export const fail = (error: string, status = 400) => Response.json({ error }, { status });

/** Answers with a result object; `{ error, status? }` becomes an error response. Never cached. */
export const reply = (r: object, ok = 200) =>
  Response.json(r, {
    status: 'error' in r ? ((r as { status?: number }).status ?? 400) : ok,
    headers: { 'cache-control': 'no-store' },
  });

/** A file download, never cached. */
export const download = (body: BodyInit, filename: string, type: string) =>
  new Response(body, {
    headers: {
      'content-type': type,
      'content-disposition': `attachment; filename="${filename}"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });

/** A person opening a page: not an API call, an asset or a browser prefetch. */
export const isPageView = (request: Request, path: string) =>
  request.method === 'GET' &&
  !path.startsWith('/api/') &&
  !path.startsWith('/_') &&
  !/prefetch/i.test(request.headers.get('sec-purpose') ?? request.headers.get('purpose') ?? '');
