import { describe, expect, it } from 'vitest';
import { minuteOfDay, minuteOfDayIn, validZone } from '../../src/lib/time';
import { reminderDue } from '../../src/server/push';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import { getProfile } from '../../src/server/profile';
import { POST as prefs } from '../../src/pages/api/account/prefs';

// Days stay on Pakistan time for the whole class; a student's own clock only sets when their reminder arrives.
const noonUtc = Date.UTC(2026, 11, 2, 12, 0); // 17:00 in Karachi, 12:00 in London, 07:00 in New York

describe('a student in another time zone', () => {
  it('reads the minute of the day on their own clock', () => {
    expect(minuteOfDayIn(null, noonUtc)).toBe(minuteOfDay(noonUtc));
    expect(minuteOfDayIn('Asia/Karachi', noonUtc)).toBe(17 * 60);
    expect(minuteOfDayIn('Europe/London', noonUtc)).toBe(12 * 60);
    expect(minuteOfDayIn('America/New_York', noonUtc)).toBe(7 * 60);
  });

  it('only accepts real zone names', () => {
    expect(validZone('Europe/London')).toBe(true);
    expect(validZone('Mars/Olympus')).toBe(false);
    expect(validZone('x'.repeat(100))).toBe(false);
    expect(validZone(5)).toBe(false);
  });

  it('gets the daily reminder at their own clock time', () => {
    expect(reminderDue(12 * 60, 'Europe/London', noonUtc)).toBe(true);
    expect(reminderDue(12 * 60, undefined, noonUtc)).toBe(false); // 17:00 in Pakistan is past the window
    expect(reminderDue(17 * 60, undefined, noonUtc)).toBe(true);
    expect(reminderDue(undefined, 'Europe/London', noonUtc)).toBe(false);
  });

  it('has the device zone saved with their settings', async () => {
    await createUser(null, 'tz-a', 'tz-a', 'member');
    const u = db.prepare('SELECT id FROM users WHERE username = ?').get('tz-a') as { id: number };
    const call = (body: object) =>
      prefs({
        request: new Request('http://x/', { method: 'POST', body: JSON.stringify(body) }),
        locals: { user: { id: u.id } },
      } as never) as Promise<Response>;
    expect((await call({ tz: 'Europe/London' })).status).toBe(200);
    expect(getProfile(u.id).prefs.tz).toBe('Europe/London');
    expect((await call({ tz: 'Nowhere/Land' })).status).toBe(400);
    expect(getProfile(u.id).prefs.tz).toBe('Europe/London');
  });
});
