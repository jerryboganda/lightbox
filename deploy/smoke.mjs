// After a deploy, inside the new web container: the pages a student opens first, signed out and signed in.
// Signed in uses a two-minute session for the first active admin, removed afterwards (their "last seen" is put back).
// Exits non-zero on the first failure, so the release script rolls back. Usage: node deploy/smoke.mjs
// BASE (default http://127.0.0.1:4321), DB_PATH and TAG come from the environment.
import { createHash, randomBytes } from 'node:crypto';
import Database from 'better-sqlite3';

const BASE = process.env.BASE || 'http://127.0.0.1:4321';
const failures = [];
const check = async (label, path, test, init = {}) => {
  try {
    const r = await fetch(BASE + path, { redirect: 'manual', ...init });
    const body = r.status === 200 ? await r.text() : '';
    const why = test(r, body);
    if (why) failures.push(`${label} (${path}): ${why}`);
    else console.log(`ok   ${label}`);
  } catch (e) {
    failures.push(`${label} (${path}): ${e instanceof Error ? e.message : e}`);
  }
};
const status = (want) => (r) => (want.includes(r.status) ? null : `status ${r.status}`);

// Signed out.
await check('health', '/api/health', (r, b) => {
  if (r.status !== 200) return `status ${r.status}`;
  const j = JSON.parse(b);
  if (!j.ok) return 'not ok';
  if (process.env.TAG && j.version !== process.env.TAG) return `version ${j.version}, expected ${process.env.TAG}`;
});
await check('sign-in page', '/login', (r, b) =>
  r.status !== 200 ? `status ${r.status}` : b.includes('name="username"') ? null : 'no sign-in form',
);
await check('home sends visitors to sign in', '/', (r) =>
  [302, 303].includes(r.status) && (r.headers.get('location') ?? '').includes('/login') ? null : `status ${r.status}`,
);
await check('service worker', '/sw.js', (r, b) =>
  r.status !== 200 ? `status ${r.status}` : /const V = '/.test(b) ? null : 'no cache version',
);
await check('content needs a session', '/api/data/facts', status([401, 302, 303]));

// Signed in.
const db = new Database(process.env.DB_PATH || '/data/lightbox.db');
const admin = db
  .prepare(
    "SELECT id, last_seen_at seen FROM users WHERE role = 'admin' AND disabled = 0 AND must_change = 0 ORDER BY id LIMIT 1",
  )
  .get();
if (!admin) console.log('skip signed-in checks: no active admin yet');
else {
  const token = randomBytes(32).toString('base64url'),
    id = createHash('sha256').update(token).digest('hex'),
    t = Date.now();
  db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)').run(
    id,
    admin.id,
    t,
    t + 120_000,
    'lightbox-smoke',
  );
  const headers = { cookie: `lb_session=${token}` };
  try {
    for (const [label, path] of [
      ['home', '/'],
      ['study', '/study'],
      ['flashcards', '/practice/cards'],
      ['question bank', '/practice/mcq'],
      ['library', '/library'],
      ['admin', '/admin'],
    ])
      await check(`${label}, signed in`, path, status([200]), { headers });
    await check(
      'question bank data without keys',
      '/api/data/mcqs',
      (r, b) => (r.status !== 200 ? `status ${r.status}` : /"key":/.test(b) ? 'answer keys are in the download' : null),
      { headers },
    );
    await check('flashcard queue', '/api/srs/queue', status([200]), { headers });
  } finally {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(admin.seen ?? null, admin.id);
    db.close();
  }
}

if (failures.length) {
  console.error(`smoke test failed:\n${failures.map((f) => `  ${f}`).join('\n')}`);
  process.exit(1);
}
console.log('smoke test passed');
