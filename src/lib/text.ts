// Small text helpers shared by server code, pages and islands.
import { dayKey } from './time';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "5 Mar" (or "5 Mar 2025"). Written by hand: server and browser ICU data disagree ("Sept" / "Sep") and break hydration. */
export const shortDate = (t: number, year = false) => {
  const [y, m, d] = dayKey(t).split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}${year ? ` ${y}` : ''}`;
};

/** "just now", "5 min ago", "3 h ago", "2 d ago", then the date. Pass the server's `now` to match its render. */
export const ago = (t: number, now = Date.now()) => {
  const s = (now - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  if (s < 7 * 86_400) return `${Math.round(s / 86_400)} d ago`;
  return shortDate(t, s > 300 * 86_400);
};

/** Up to two initials for an avatar. */
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase() || '?';

/** Cuts a string to `n` characters, ending with an ellipsis. */
export const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

/** "1 card", "3 cards". */
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A trimmed string of `min` to `max` characters, else null. For validating input. */
export const text = (v: unknown, max: number, min = 1) => {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s.length >= min && s.length <= max ? s : null;
};

/** The web links inside a free-text evidence field. */
export const urls = (s: string) => s.match(/https?:\/\/[^\s;,)]+/g) || [];

/** "radiopaedia.org" for a source link; the text itself when it is not a URL. */
export const host = (u: string) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return u;
  }
};

/** A source link as its host and the last part of its path, for compact link labels. */
export const linkParts = (u: string, max = 60) => {
  let page = '';
  try {
    page = new URL(u).pathname.split('/').filter(Boolean).pop() ?? '';
    page = decodeURIComponent(page);
  } catch {
    // a badly escaped path is shown as written
  }
  return { host: host(u), page: page.slice(0, max) };
};

/** A person's display name: control characters and runs of spaces collapsed to one space. */
export const cleanName = (v: unknown) =>
  typeof v === 'string'
    ? v
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    : '';
