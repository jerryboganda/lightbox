import { item, itemInfo } from '../personal';
import { text } from '../../lib/text';
import { factById, mcqById } from '../../lib/data';
import type { SessionUser } from '../auth';

export type Actor = Pick<SessionUser, 'id' | 'displayName' | 'role'>;
export const THREAD_TYPES = ['fact', 'topic', 'mcq', 'image', 'dispute'] as const;
export type ThreadType = (typeof THREAD_TYPES)[number];
export const REPORT_TYPES = ['fact', 'topic', 'mcq', 'image', 'comment'] as const;
export const REPORT_KINDS = ['wrong', 'source', 'typo', 'unclear', 'duplicate', 'offensive', 'other'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
export const KIND_LABEL: Record<ReportKind, string> = {
  wrong: 'Wrong fact',
  source: 'Source problem',
  typo: 'Typo',
  unclear: 'Unclear',
  duplicate: 'Duplicate',
  offensive: 'Offensive',
  other: 'Other',
};
export const LIMITS = {
  body: 2000,
  report: 1000,
  quote: 1000,
  comments: 8,
  commentWindow: 5 * 60_000,
  reports: 10,
  reportWindow: 3_600_000,
  thread: 1000,
};

export type Fail = { error: string; status: number };
export const fail = (error: string, status = 400): Fail => ({ error, status });
const isDisputed = (id: string) => mcqById.get(id)?.verdict === 'DISPUTED' || factById.get(id)?.status === 'disputed';

/** A thread target named by the client: a real fact, topic, MCQ or image, or a disputed MCQ or fact. */
export function threadItem(type: unknown, id: unknown): { type: ThreadType; id: string } | null {
  if (type === 'dispute') return typeof id === 'string' && isDisputed(id) ? { type, id } : null;
  const it = item(0, type, id, false);
  return it && it.type !== 'card' ? { type: it.type, id: it.id } : null;
}

/** Title and link for anything a thread can hang on. Fact and topic pages scroll to their discussion. */
export function itemLink(type: string, id: string) {
  if (type === 'dispute') {
    const m = mcqById.get(id),
      title = m?.stem ?? factById.get(id)?.fact;
    return title ? { title, href: m ? '/review#mcqs' : '/review#open' } : null;
  }
  const i = itemInfo(0, type, id);
  return i ? { title: i.title, href: type === 'fact' || type === 'topic' ? `${i.href}#discussion` : i.href } : null;
}

export const cleanBody = (v: unknown) =>
  text(typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n') : v, LIMITS.body);
