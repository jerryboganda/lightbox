// Small client helpers shared by the class islands (threads, polls, notifications).
import { safePath } from '../lib/safe-path';

export const JSON_HEADERS = { 'content-type': 'application/json' };

export const fullDate = (t: number) => new Date(t).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
/** Same-origin app paths only, so stored links can never leave the site. */
export const safeHref = (h: unknown): h is string => safePath(h) !== null;

/** JSON request; resolves to the parsed body, or throws an Error carrying the server's message. */
export async function send<T>(url: string, method: string, body?: unknown): Promise<T> {
  const r = await fetch(url, {
    method,
    headers: JSON_HEADERS,
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => null);
  const j = r ? await r.json().catch(() => ({})) : {};
  if (!r?.ok)
    throw new Error(
      j.error || (r ? 'Something went wrong. Try again.' : "You're offline. Try again when you're connected."),
    );
  return j as T;
}
