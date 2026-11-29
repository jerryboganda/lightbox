// Same-site paths only. Browsers read "\" as "/" and drop tabs and newlines inside a URL, so "/\evil.com" and
// "/<tab>/evil.com" both leave the site. Use these for redirect targets and for any link that came from input.

/** A path, with optional query and fragment, that stays on this site; else null. */
export const safePath = (v: unknown, max = 300) =>
  typeof v === 'string' && v.length <= max && /^\/(?![/\\])[^\\\u0000- \u007f]*$/.test(v) ? v : null;

/** A bare page path (no query, fragment, quotes or angle brackets), as stored with highlights, reports and cards. */
export const pagePath = (v: unknown) => {
  const p = safePath(v);
  return p && !/["'<>?#]/.test(p) ? p : null;
};
