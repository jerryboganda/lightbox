import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSession, createUser, login, noteFail, throttleSize } from '../../src/server/auth';
import { closeOnExit, db } from '../../src/server/db';
import { isPageView } from '../../src/server/http';
import { POST as signIn } from '../../src/pages/api/auth/login';
import { POST as rename } from '../../src/pages/api/account/profile';

const user = async (name: string, password = 'hardening-pass-1') => {
  await createUser(null, name, name, 'member', password);
  return (db.prepare('SELECT id FROM users WHERE username = ?').get(name) as { id: number }).id;
};
const form = (path: string, fields: Record<string, string>) =>
  new Request(`http://x${path}`, { method: 'POST', body: new URLSearchParams(fields) });
const redirect = (to: string, status = 302) => new Response(null, { status, headers: { location: to } });

describe('sign-in', () => {
  afterEach(() => vi.useRealTimers());

  it('never sends a signed-in user to another site', async () => {
    await user('redirected');
    for (const [next, to] of [
      ['//evil.example/x', '/'],
      ['/\\evil.example', '/'],
      ['https://evil.example', '/'],
      ['/practice?x=1', '/practice?x=1'],
    ]) {
      const res = await signIn({
        request: form('/api/auth/login', { username: 'redirected', password: 'hardening-pass-1', next }),
        cookies: { set: () => {} },
        clientAddress: '10.0.0.1',
        redirect,
      } as never);
      expect(res.headers.get('location')).toBe(to);
    }
  });

  it('ignores oversized names and forgets old failed attempts', async () => {
    const before = throttleSize();
    expect(await login('a'.repeat(100_000), 'x', '10.0.0.2', '')).toHaveProperty('error');
    expect(throttleSize()).toBe(before);
    vi.useFakeTimers({ toFake: ['Date'] });
    noteFail('old-1');
    noteFail('old-2');
    vi.setSystemTime(Date.now() + 16 * 60_000);
    noteFail('new');
    expect(throttleSize()).toBe(1);
  });

  it('clears expired sessions when a new one starts', async () => {
    const uid = await user('sessions');
    createSession(uid);
    db.prepare('UPDATE sessions SET expires_at = 1 WHERE user_id = ?').run(uid);
    createSession(uid);
    expect(db.prepare('SELECT COUNT(*) n FROM sessions WHERE user_id = ?').get(uid)).toEqual({ n: 1 });
  });
});

describe('server housekeeping', () => {
  it('counts only real page views as being seen', () => {
    const view = (path: string, init?: RequestInit) => isPageView(new Request(`http://x${path}`, init), path);
    expect(view('/study/chest')).toBe(true);
    expect(view('/api/push/summary')).toBe(false);
    expect(view('/practice', { method: 'POST' })).toBe(false);
    expect(view('/practice', { headers: { 'sec-purpose': 'prefetch' } })).toBe(false);
  });

  it('cleans a name changed by its owner', async () => {
    const uid = await user('renamer');
    await rename({
      request: form('/api/account/profile', { displayName: '  Eve\u0000\n\t Smith  ' }),
      locals: { user: { id: uid } },
      redirect,
    } as never);
    expect(db.prepare('SELECT display_name n FROM users WHERE id = ?').get(uid)).toEqual({ n: 'Eve Smith' });
  });

  it('closes the database when the server is told to stop', () => {
    const on: Record<string, () => void> = {};
    const close = vi.fn();
    const proc = { once: (e: string, f: () => void) => (on[e] = f), exit: vi.fn(() => on.exit?.()) };
    closeOnExit({ close }, proc as never);
    on.SIGTERM();
    expect(proc.exit).toHaveBeenCalledWith(0);
    expect(close).toHaveBeenCalled();
  });
});
