import { defineMiddleware } from 'astro:middleware';
import { bootstrapAdmin, COOKIE, readSession } from './server/auth';
import { db, now } from './server/db';
import { errorText, log, observe } from './server/log';
import { isPageView } from './server/http';
import { startReminders } from './server/push';

const PUBLIC = [
  /^\/login$/,
  /^\/api\/auth\/login$/,
  /^\/api\/health$/,
  /^\/_astro\//,
  /^\/(favicon|manifest|sw\.js|icons\/|offline)/,
];
const MUST_CHANGE_OK = [/^\/account/, /^\/api\/auth\//];
const SECURITY: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'X-Robots-Tag': 'noindex, nofollow',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

// Shown when a page fails: plain HTML (the layout may be what failed), with a way back.
const ERROR_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Something went wrong · Lightbox</title>
<style>body{margin:0;min-height:100dvh;display:grid;place-items:center;font:16px/1.6 system-ui,sans-serif;background:#0b0f14;color:#e6edf3;text-align:center}a{color:#22d3ee;margin:0 .6rem}</style></head>
<body><main><h1 style="font-size:1.4rem;font-weight:500">Something went wrong</h1><p>The problem has been logged.</p><p><a href="javascript:location.reload()">Try again</a><a href="/">Go home</a></p></main></body></html>`;

let booted: Promise<void> | null = null;
const lastSeen = new Map<number, number>();

export const onRequest = defineMiddleware(async (ctx, next) => {
  if (!booted) {
    booted = bootstrapAdmin();
    startReminders();
  }
  await booted;
  const path = ctx.url.pathname;
  const user = readSession(ctx.cookies.get(COOKIE)?.value);
  ctx.locals.user = user;

  const done = async (res: Response) => {
    for (const [k, v] of Object.entries(SECURITY)) res.headers.set(k, v);
    return res;
  };

  if (user) {
    if (isPageView(ctx.request, path) && (lastSeen.get(user.id) ?? 0) < now() - 5 * 60_000) {
      lastSeen.set(user.id, now());
      db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(now(), user.id);
    }
    ctx.cookies.set(COOKIE, ctx.cookies.get(COOKIE)!.value, {
      httpOnly: true,
      secure: import.meta.env.PROD,
      sameSite: 'lax',
      path: '/',
      expires: new Date(user.expiresAt),
    });
  }

  if (!PUBLIC.some((r) => r.test(path))) {
    if (!user) {
      if (path.startsWith('/api/')) return done(Response.json({ error: 'Sign in first.' }, { status: 401 }));
      return done(ctx.redirect(`/login${path === '/' ? '' : `?next=${encodeURIComponent(path + ctx.url.search)}`}`));
    }
    if (user.mustChange && !MUST_CHANGE_OK.some((r) => r.test(path))) {
      if (path.startsWith('/api/')) return done(Response.json({ error: 'Set a new password first.' }, { status: 403 }));
      return done(ctx.redirect('/account?first=1'));
    }
    if ((path.startsWith('/admin') || path.startsWith('/api/admin')) && user.role !== 'admin') {
      return done(
        path.startsWith('/api/') ? Response.json({ error: 'Admins only.' }, { status: 403 }) : ctx.redirect('/'),
      );
    }
  }
  if (path.startsWith('/_astro/') || path.startsWith('/icons/')) return done(await next());
  const t0 = performance.now();
  const route = (ctx as { routePattern?: string }).routePattern || path;
  let res: Response;
  try {
    res = await next();
  } catch (e) {
    log('error', 'exception', {
      route: `${ctx.request.method} ${route}`,
      message: errorText(e),
      userId: user?.id ?? null,
    });
    res = path.startsWith('/api/')
      ? Response.json({ error: 'Something went wrong. Try again.' }, { status: 500 })
      : new Response(ERROR_PAGE, { status: 500, headers: { 'content-type': 'text/html; charset=utf-8' } });
  }
  observe(route, ctx.request.method, res.status, performance.now() - t0, user?.id ?? null);
  return done(res);
});
