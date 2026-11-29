// Pages a member really opened, for Resume, Home and Fix-it. The page reports itself once it is on screen, so a
// browser prefetch never counts; the server names it.
import { factById, shortFile, topicBySlug } from '../lib/data';
import { fileFromSlug, unitsByFile, unitWord } from '../lib/sources';
import { clip } from '../lib/text';

export interface Visit {
  kind: 'topic' | 'fact' | 'source';
  ref: string;
  title: string;
}

export function visitFor(path: string): Visit | null {
  let m = path.match(/^\/study\/([\w-]+)\/([\w-]+)$/);
  if (m) {
    const t = topicBySlug.get(m[2]);
    return t && t.system === m[1] ? { kind: 'topic', ref: path, title: t.title } : null;
  }
  m = path.match(/^\/facts\/([\w-]+)$/);
  if (m) {
    const f = factById.get(m[1]);
    return f ? { kind: 'fact', ref: path, title: `${f.id} · ${clip(f.fact, 80)}` } : null;
  }
  m = path.match(/^\/sources\/([\w-]+)\/(\d{1,4})$/);
  const file = m && fileFromSlug(m[1]),
    page = Number(m?.[2]);
  if (!file || !unitsByFile.get(file)!.some((u) => u.page === page)) return null;
  return { kind: 'source', ref: path, title: `${shortFile(file)} · ${unitWord(file)} ${page}` };
}
