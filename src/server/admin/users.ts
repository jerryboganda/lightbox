import { audit, db, now } from '../db';
import { createUser, resetPassword, validUsername, type Role, type SessionUser } from '../auth';
import { dayKey } from '../../lib/time';
import { clip, cleanName } from '../../lib/text';
import { one, type Result, type Row } from './base';

// ---- users ----
export interface UserRow {
  id: number;
  username: string;
  name: string;
  role: Role;
  disabled: number;
  mustChange: number;
  createdAt: number;
  lastSeen: number | null;
  reviews: number;
  answered: number;
  comments: number;
  reports: number;
  aiToday: number;
}
export function listUsers(ids?: number[]): UserRow[] {
  return db
    .prepare(
      `SELECT u.id, u.username, u.display_name name, u.role, u.disabled, u.must_change mustChange, u.created_at createdAt, u.last_seen_at lastSeen,
      COALESCE(r.n, 0) reviews, COALESCE(a.n, 0) answered, COALESCE(c.n, 0) comments, COALESCE(p.n, 0) reports, COALESCE(ai.n, 0) aiToday
    FROM users u
    LEFT JOIN (SELECT user_id, COUNT(*) n FROM srs_log GROUP BY user_id) r ON r.user_id = u.id
    LEFT JOIN (SELECT user_id, COUNT(DISTINCT qid) n FROM mcq_attempts GROUP BY user_id) a ON a.user_id = u.id
    LEFT JOIN (SELECT user_id, COUNT(*) n FROM comments WHERE deleted = 0 GROUP BY user_id) c ON c.user_id = u.id
    LEFT JOIN (SELECT user_id, COUNT(*) n FROM reports GROUP BY user_id) p ON p.user_id = u.id
    LEFT JOIN ai_usage ai ON ai.user_id = u.id AND ai.day = ?
    ${ids ? 'WHERE u.id IN (SELECT value FROM json_each(?))' : ''}
    ORDER BY u.disabled, u.role, u.username`,
    )
    .all(...(ids ? [dayKey(now()), JSON.stringify(ids)] : [dayKey(now())])) as UserRow[];
}

function checkNew(username: unknown, name: unknown): { error: string } | { username: string; name: string } {
  const u = typeof username === 'string' ? username.trim().toLowerCase() : '';
  if (!validUsername(u))
    return {
      error: `${u ? `"${clip(u, 40)}": u` : 'U'}sernames are 3–32 characters: letters, numbers, dot, dash or underscore.`,
    };
  const n = cleanName(name);
  if (n.length > 60) return { error: 'Display names are up to 60 characters.' };
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(u)) return { error: `@${u} already exists.` };
  return { username: u, name: n || u };
}
const byName = (u: string) => (db.prepare('SELECT id FROM users WHERE username = ?').get(u) as { id: number }).id;

export async function addUser(actorId: number, b: Row): Promise<Result<{ user: UserRow; password: string }>> {
  const c = checkNew(b.username, b.displayName);
  if ('error' in c) return c;
  const role = b.role === 'admin' ? 'admin' : 'member';
  let password: string;
  try {
    password = await createUser(actorId, c.username, c.name, role);
  } catch {
    return { error: `@${c.username} already exists.` };
  } // taken while hashing (double submit)
  if (role === 'admin') audit(actorId, 'user.role', `${c.username}:admin`);
  return { user: listUsers([byName(c.username)])[0], password };
}

export const BULK_MAX = 50;
type BulkLine = { line: number; raw: string; error?: string; username?: string; name?: string };
/** One "username, Display Name" (or tab-separated) per line; blank lines and # comments are skipped. */
export function parseBulk(input: unknown): Result<{ rows: BulkLine[] }> {
  if (typeof input !== 'string' || input.length > 20_000)
    return { error: 'Paste one "username, Display Name" per line.' };
  const lines = input
    .split(/\r?\n/)
    .map((raw, i) => ({ line: i + 1, raw: raw.trim() }))
    .filter((l) => l.raw && !l.raw.startsWith('#'));
  if (!lines.length) return { error: 'Paste one "username, Display Name" per line.' };
  if (lines.length > BULK_MAX) return { error: `Up to ${BULK_MAX} accounts at a time.` };
  const seen = new Set<string>();
  return {
    rows: lines.map(({ line, raw }) => {
      const [, u, n] = raw.match(/^([^,\t]*)[,\t]?(.*)$/)!;
      const c = checkNew(u, n);
      if ('error' in c) return { line, raw, error: c.error };
      if (seen.has(c.username)) return { line, raw, error: `@${c.username} appears twice.` };
      seen.add(c.username);
      return { line, raw, ...c };
    }),
  };
}

/** All lines must pass before any account is made, so a fixed paste can simply be resubmitted. */
export async function bulkAdd(
  actorId: number,
  input: unknown,
): Promise<Result<{ created: { username: string; name: string; password: string }[]; users: UserRow[] }>> {
  const p = parseBulk(input);
  if ('error' in p) return p;
  const bad = p.rows.filter((r) => r.error);
  if (bad.length)
    return {
      error: `${bad.length} line${bad.length === 1 ? ' needs' : 's need'} fixing. No accounts were created.`,
      lines: bad.map(({ line, raw, error }) => ({ line, raw, error })),
    };
  const created: { username: string; name: string; password: string }[] = [];
  for (const r of p.rows) {
    try {
      created.push({
        username: r.username!,
        name: r.name!,
        password: await createUser(actorId, r.username!, r.name!, 'member'),
      });
    } catch {
      /* taken in the meantime: left out of the list */
    }
  }
  return { created, users: listUsers(created.map((c) => byName(c.username))) };
}

/** Re-issues temporary passwords for several members at once (never the caller), e.g. everyone awaiting first sign-in. */
export async function resetMany(
  me: SessionUser,
  ids: unknown,
): Promise<Result<{ created: { username: string; name: string; password: string }[] }>> {
  const want = Array.isArray(ids)
    ? [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0 && n !== me.id))].slice(0, 200)
    : [];
  if (!want.length) return { error: 'Pick the people whose passwords to re-issue.' };
  const created: { username: string; name: string; password: string }[] = [];
  for (const id of want) {
    const t = db.prepare('SELECT id, username, display_name name, disabled FROM users WHERE id = ?').get(id) as
      Row | undefined;
    if (!t || t.disabled) continue;
    created.push({ username: t.username, name: t.name, password: await resetPassword(me.id, t.id) });
  }
  audit(
    me.id,
    'user.reset-many',
    created
      .map((c) => c.username)
      .join(', ')
      .slice(0, 300),
  );
  return { created };
}

export async function userAction(
  me: SessionUser,
  id: number,
  action: unknown,
): Promise<Result<{ text: string; user?: UserRow; password?: string; username?: string }>> {
  const t = db.prepare('SELECT id, username, role, disabled FROM users WHERE id = ?').get(id) as Row | undefined;
  if (!t) return { error: 'User not found.', status: 404 };
  if (action === 'reset') {
    // Resetting your own password signs you out with a password shown once: a sole admin who misses it is locked out.
    if (t.id === me.id) return { error: 'Change your own password from your account page.' };
    const password = await resetPassword(me.id, t.id);
    return {
      text: `New temporary password for @${t.username}. Their sessions were signed out.`,
      username: t.username,
      password,
      user: listUsers([t.id])[0],
    };
  }
  if (action === 'toggle') {
    if (t.id === me.id) return { error: "You can't disable your own account." };
    db.prepare('UPDATE users SET disabled = ? WHERE id = ?').run(t.disabled ? 0 : 1, t.id);
    if (!t.disabled) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(t.id);
    audit(me.id, t.disabled ? 'user.enable' : 'user.disable', t.username);
    return { text: `@${t.username} ${t.disabled ? 'enabled' : 'disabled'}.`, user: listUsers([t.id])[0] };
  }
  if (action === 'role') {
    const next = t.role === 'admin' ? 'member' : 'admin';
    if (
      next === 'member' &&
      !t.disabled &&
      one("SELECT COUNT(*) n FROM users WHERE role = 'admin' AND disabled = 0") <= 1
    )
      return { error: 'Keep at least one admin.' };
    db.prepare('UPDATE users SET role = ? WHERE id = ?').run(next, t.id);
    audit(me.id, 'user.role', `${t.username}:${next}`);
    return { text: `@${t.username} is now ${next === 'admin' ? 'an admin' : 'a member'}.`, user: listUsers([t.id])[0] };
  }
  return { error: 'Unknown action.' };
}
