import { describe, expect, it } from 'vitest';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import { getProfile } from '../../src/server/profile';
import { POST } from '../../src/pages/api/account/prefs';

// Theme, text size and note view follow the account across devices; the newest change wins.
const save = (uid: number, display: object) =>
  POST({
    request: new Request('http://x/api/account/prefs', { method: 'POST', body: JSON.stringify({ display }) }),
    locals: { user: { id: uid } },
  } as never) as Promise<Response>;

describe('display preferences', () => {
  it('are saved to the account, checked, and never replaced by an older change', async () => {
    await createUser(null, 'display-a', 'Display', 'member');
    const uid = (db.prepare("SELECT id FROM users WHERE username = 'display-a'").get() as { id: number }).id;
    const mine = { theme: 'light', fs: 110, view: 'detailed', at: 2000 };
    expect((await save(uid, mine)).status).toBe(200);
    expect(getProfile(uid).prefs.display).toEqual(mine);
    expect((await save(uid, { ...mine, theme: 'dark', at: 1000 })).status).toBe(200);
    expect(getProfile(uid).prefs.display!.theme).toBe('light');
    for (const bad of [{ theme: 'neon' }, { fs: 400 }, { view: 'loud' }])
      expect((await save(uid, { ...mine, ...bad, at: 3000 })).status).toBe(400);
    // A device with a fast clock must not lock out every later change.
    await save(uid, { ...mine, at: Date.now() + 10 ** 10 });
    expect(getProfile(uid).prefs.display!.at).toBeLessThanOrEqual(Date.now());
  });
});
