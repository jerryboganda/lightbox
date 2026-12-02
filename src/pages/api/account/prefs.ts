import type { APIRoute } from 'astro';
import { fail, readBody } from '../../../server/http';
import { getProfile, setDisplay, setPrefs, setRetention } from '../../../server/profile';
import { validZone } from '../../../lib/time';

// POST { retention?: 0.80-0.97, remindAt?: minutes after midnight on the student's clock | null, tz?: IANA zone,
//        display?: { theme, fs, view, at } } → { retention, remindAt }.
export const POST: APIRoute = async ({ request, locals }) => {
  const uid = locals.user!.id;
  const b = await readBody(request);
  if (!b) return fail('Send the settings as JSON.');
  if ('retention' in b) {
    const r = setRetention(uid, b.retention);
    if (typeof r === 'string') return fail(r);
  }
  if ('display' in b) {
    const bad = setDisplay(uid, b.display);
    if (bad) return fail(bad);
  }
  if ('tz' in b) {
    if (!validZone(b.tz)) return fail('Unknown time zone.');
    setPrefs(uid, { tz: b.tz });
  }
  if ('remindAt' in b) {
    const m = b.remindAt;
    if (m !== null && (typeof m !== 'number' || !Number.isInteger(m) || m < 0 || m > 1439))
      return fail('Pick a reminder time.');
    setPrefs(uid, { remindAt: m ?? undefined });
  }
  const p = getProfile(uid);
  return Response.json({ retention: p.retention, remindAt: p.prefs.remindAt ?? null, tz: p.prefs.tz ?? null });
};
