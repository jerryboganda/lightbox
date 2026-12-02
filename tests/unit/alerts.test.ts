import { describe, expect, it } from 'vitest';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import { ALERT, log } from '../../src/server/log';

// A burst of server errors reaches the admins as one notification an hour, not one per error.
describe('admin alerts', () => {
  it('tell admins once when server errors pile up', async () => {
    await createUser(null, 'alert-admin', 'alert-admin', 'admin');
    const admin = (db.prepare('SELECT id FROM users WHERE username = ?').get('alert-admin') as { id: number }).id;
    const alerts = () =>
      db.prepare("SELECT title FROM notifications WHERE user_id = ? AND kind = 'alert'").all(admin) as {
        title: string;
      }[];
    for (let i = 0; i < ALERT.errors - 1; i++) log('error', 'request', { route: '/x', message: `boom ${i}` });
    for (let i = 0; i < 20; i++) log('error', 'client', { message: 'a browser error does not count' });
    expect(alerts()).toHaveLength(0);
    log('error', 'request', { route: '/x', message: 'one more' });
    expect(alerts()).toEqual([{ title: expect.stringMatching(/server errors in the last 10 minutes/) }]);
    for (let i = 0; i < ALERT.errors * 2; i++) log('error', 'request', { route: '/x', message: 'still failing' });
    expect(alerts()).toHaveLength(1);
  });
});

describe('the health check', () => {
  it('names the image tag that is running', async () => {
    const { GET } = await import('../../src/pages/api/health');
    process.env.TAG = 'abc123';
    expect(await ((await GET({} as never)) as Response).json()).toMatchObject({ ok: true, version: 'abc123' });
    delete process.env.TAG;
    expect(await ((await GET({} as never)) as Response).json()).toMatchObject({ ok: true, version: null });
  });
});
