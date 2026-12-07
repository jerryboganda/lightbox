import { createHash } from 'node:crypto';

const slug = (file) =>
  file
    .replace(/\.[^.]+$/, '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);

export function pageTextNamer(files) {
  const counts = new Map();
  for (const file of new Set(files)) {
    const key = slug(file).toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return (file, page) => {
    const stem = slug(file);
    // The old stem omits the extension and can collide on Windows after sanitizing or shortening it.
    const suffix =
      counts.get(stem.toLowerCase()) > 1 ? `~${createHash('sha256').update(file).digest('hex').slice(0, 16)}` : '';
    return `${stem}${suffix}__u${String(page).padStart(3, '0')}.txt`;
  };
}
