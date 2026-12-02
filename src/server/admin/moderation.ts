import { audit, db, now } from '../db';
import { notify } from '../notify';
import { DAY } from '../../lib/time';
import { itemInfo } from '../personal';
import { text, clip } from '../../lib/text';
import { factById, mcqById } from '../../lib/data';
import { safePath } from '../../lib/safe-path';
import { parse, pick, type Result, type Row } from './base';

// ---- item context (what a report or comment is about) ----
export interface Ctx {
  type: string;
  id: string;
  title: string;
  sub: string;
  href: string | null;
  label?: string;
  missing?: boolean;
  author?: string;
  state?: string;
}
export type CommentRef = {
  id: number;
  item_type: string;
  item_id: string;
  body: string;
  hidden: number;
  deleted: number;
  username: string;
  name: string;
  user_id: number;
};
export const commentsById = (ids: string[]) =>
  new Map(
    (ids.length
      ? (db
          .prepare(
            `SELECT c.id, c.user_id, c.item_type, c.item_id, c.body, c.hidden, c.deleted, u.username, u.display_name name
    FROM comments c JOIN users u ON u.id = c.user_id WHERE c.id IN (SELECT value FROM json_each(?))`,
          )
          .all(JSON.stringify(ids.map(Number).filter(Number.isSafeInteger))) as CommentRef[])
      : []
    ).map((c) => [String(c.id), c]),
  );

export function context(type: string, id: string, comments?: Map<string, CommentRef>): Ctx {
  if (type === 'comment') {
    const c = comments?.get(id);
    if (!c) return { type, id, title: 'This comment was deleted.', sub: `Comment #${id}`, href: null, missing: true };
    const on = context(c.item_type, c.item_id);
    return {
      type,
      id,
      title: clip(c.body, 600),
      sub: `On ${clip(on.title, 90)}`,
      href: on.href,
      author: `${c.name} (@${c.username})`,
      state: c.deleted ? 'deleted by author' : c.hidden ? 'hidden' : undefined,
    };
  }
  if (type === 'dispute') {
    const inner = mcqById.has(id) ? itemInfo(0, 'mcq', id) : factById.has(id) ? itemInfo(0, 'fact', id) : null;
    return inner
      ? {
          type,
          id,
          title: clip(inner.title, 300),
          sub: `Disputed · ${inner.sub}`,
          href: mcqById.has(id) ? '/review#mcqs' : '/review',
          label: inner.label,
        }
      : { type, id, title: `Disputed item ${id}`, sub: 'Exam traps', href: '/review' };
  }
  const i = ['fact', 'topic', 'mcq', 'image'].includes(type) ? itemInfo(0, type, id) : null;
  return i
    ? { type, id, title: clip(i.title, 600), sub: i.sub, href: i.href, label: i.label }
    : { type, id, title: `${type} ${id}`, sub: 'Not in the current content', href: null, missing: true };
}

// ---- reports ----
export const REPORT_STATUS = ['open', 'accepted', 'rejected', 'fixed'] as const;
export const REPORT_KINDS = ['wrong', 'source', 'typo', 'unclear', 'duplicate', 'offensive', 'other'] as const;
export const REPORT_TYPES = ['fact', 'topic', 'mcq', 'image', 'comment'] as const;
export interface ReportRow {
  id: number;
  userId: number;
  type: string;
  itemId: string;
  kind: string;
  body: string;
  quote: string;
  path: string | null;
  status: string;
  resolution: string;
  resolvedAt: number | null;
  createdAt: number;
  username: string;
  name: string;
  resolver: string | null;
  ctx: Ctx;
}

export function listReports(f: { status?: unknown; kind?: unknown; type?: unknown }, limit = 200): ReportRow[] {
  const where: string[] = [],
    args: unknown[] = [];
  for (const [col, v] of [
    ['r.status', pick(REPORT_STATUS, f.status)],
    ['r.kind', pick(REPORT_KINDS, f.kind)],
    ['r.item_type', pick(REPORT_TYPES, f.type)],
  ] as const)
    if (v) {
      where.push(`${col} = ?`);
      args.push(v);
    }
  const rows = db
    .prepare(
      `SELECT r.id, r.user_id userId, r.item_type type, r.item_id itemId, r.kind, r.body, r.quote, r.path, r.status, r.resolution, r.resolved_at resolvedAt, r.created_at createdAt,
      u.username, u.display_name name, v.username resolver
    FROM reports r JOIN users u ON u.id = r.user_id LEFT JOIN users v ON v.id = r.resolved_by
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY r.created_at DESC LIMIT ?`,
    )
    .all(...args, limit) as Omit<ReportRow, 'ctx'>[];
  const cm = commentsById(rows.filter((r) => r.type === 'comment').map((r) => r.itemId));
  return rows.map((r) => ({ ...r, path: safePath(r.path), ctx: context(r.type, r.itemId, cm) }));
}

export const reportCounts = () => {
  const c = Object.fromEntries(REPORT_STATUS.map((s) => [s, 0])) as Record<string, number>;
  for (const r of db.prepare('SELECT status, COUNT(*) n FROM reports GROUP BY status').all() as {
    status: string;
    n: number;
  }[])
    c[r.status] = r.n;
  return { ...c, all: Object.values(c).reduce((a, b) => a + b, 0) } as Record<
    (typeof REPORT_STATUS)[number] | 'all',
    number
  >;
};

const VERB = { accepted: 'accept', rejected: 'reject', fixed: 'fix' } as const;
export function resolveReport(
  actorId: number,
  id: number,
  status: unknown,
  resolution: unknown,
): Result<{ status: string; resolution: string; resolvedAt: number }> {
  if (status !== 'accepted' && status !== 'rejected' && status !== 'fixed' && status !== 'open')
    return { error: 'Choose accept, reject or mark fixed.' };
  const note = text(resolution ?? '', 1000, 0);
  if (note === null) return { error: 'Keep the note to 1000 characters.' };
  const r = db
    .prepare('SELECT id, user_id, item_type, item_id, path, status, resolution FROM reports WHERE id = ?')
    .get(id) as Row | undefined;
  if (!r) return { error: 'Report not found.', status: 404 };
  if (r.status === status) return { error: `This report is already ${status}.` };
  const t = now(),
    res = note || r.resolution; // an empty note keeps the earlier one (accepted, then fixed)
  if (status === 'open') {
    // Reopening (or undoing a decision) is quiet: the reporter already heard, and hears again on the next decision.
    db.prepare('UPDATE reports SET status = ?, resolved_by = NULL, resolved_at = NULL WHERE id = ?').run(status, id);
    audit(actorId, 'report.reopen', `#${id} ${r.item_type} ${r.item_id}`);
    return { status, resolution: res, resolvedAt: 0 };
  }
  db.prepare('UPDATE reports SET status = ?, resolution = ?, resolved_by = ?, resolved_at = ? WHERE id = ?').run(
    status,
    res,
    actorId,
    t,
    id,
  );
  audit(actorId, `report.${VERB[status]}`, `#${id} ${r.item_type} ${r.item_id}`);
  const href =
    safePath(r.path) ??
    context(r.item_type, r.item_id, r.item_type === 'comment' ? commentsById([r.item_id]) : undefined).href ??
    undefined;
  notify(r.user_id, { kind: 'report', title: `Your report was ${status}`, body: res, href }, actorId);
  return { status, resolution: res, resolvedAt: t };
}

// ---- comments ----
export const COMMENT_FILTERS = ['all', 'visible', 'hidden', 'deleted'] as const;
export interface CommentRow {
  id: number;
  userId: number;
  type: string;
  itemId: string;
  parentId: number | null;
  body: string;
  createdAt: number;
  editedAt: number | null;
  deleted: number;
  hidden: number;
  hiddenReason: string;
  hiddenBy: string | null;
  username: string;
  name: string;
  votes: number;
  reports: number;
  ctx: Ctx;
}
const COMMENT_WHERE = {
  all: '',
  visible: 'WHERE c.hidden = 0 AND c.deleted = 0',
  hidden: 'WHERE c.hidden = 1',
  deleted: 'WHERE c.deleted = 1',
};

export function listComments(filter: unknown, limit = 150): CommentRow[] {
  const f = pick(COMMENT_FILTERS, filter) ?? 'all';
  const rows = db
    .prepare(
      `SELECT c.id, c.user_id userId, c.item_type type, c.item_id itemId, c.parent_id parentId, c.body, c.created_at createdAt, c.edited_at editedAt, c.deleted, c.hidden,
      c.hidden_reason hiddenReason, h.username hiddenBy, u.username, u.display_name name,
      (SELECT COUNT(*) FROM votes v WHERE v.item_type = 'comment' AND v.item_id = CAST(c.id AS TEXT)) votes,
      (SELECT COUNT(*) FROM reports r WHERE r.item_type = 'comment' AND r.item_id = CAST(c.id AS TEXT) AND r.status = 'open') reports
    FROM comments c JOIN users u ON u.id = c.user_id LEFT JOIN users h ON h.id = c.hidden_by
    ${COMMENT_WHERE[f]} ORDER BY c.created_at DESC LIMIT ?`,
    )
    .all(limit) as Omit<CommentRow, 'ctx'>[];
  return rows.map((r) => ({ ...r, ctx: context(r.type, r.itemId) }));
}

export const commentCounts = () =>
  db
    .prepare(
      `SELECT COUNT(*) "all", COALESCE(SUM(hidden = 0 AND deleted = 0), 0) visible, COALESCE(SUM(hidden), 0) hidden, COALESCE(SUM(deleted), 0) deleted FROM comments`,
    )
    .get() as Record<(typeof COMMENT_FILTERS)[number], number>;

const commentRow = (id: number) =>
  db
    .prepare(
      'SELECT c.id, c.user_id, c.item_type, c.item_id, c.body, c.hidden, c.deleted, u.username FROM comments c JOIN users u ON u.id = c.user_id WHERE c.id = ?',
    )
    .get(id) as Row | undefined;

export function hideComment(actorId: number, id: number, reason: unknown): Result<{ ok: true }> {
  const why = text(reason, 300);
  if (!why) return { error: 'Give a reason (up to 300 characters). The author sees it.' };
  const c = commentRow(id);
  if (!c) return { error: 'Comment not found.', status: 404 };
  if (c.hidden) return { error: 'That comment is already hidden.' };
  db.prepare('UPDATE comments SET hidden = 1, hidden_by = ?, hidden_reason = ? WHERE id = ?').run(actorId, why, id);
  audit(actorId, 'comment.hide', `#${id} @${c.username}: ${clip(why, 80)}`);
  notify(
    c.user_id,
    {
      kind: 'moderation',
      title: 'Your comment was hidden',
      body: `${why}\n\n"${clip(c.body, 160)}"`,
      href: context(c.item_type, c.item_id).href ?? undefined,
    },
    actorId,
  );
  return { ok: true };
}

export function unhideComment(actorId: number, id: number): Result<{ ok: true }> {
  const c = commentRow(id);
  if (!c) return { error: 'Comment not found.', status: 404 };
  if (!c.hidden) return { error: 'That comment is not hidden.' };
  db.prepare("UPDATE comments SET hidden = 0, hidden_by = NULL, hidden_reason = '' WHERE id = ?").run(id);
  audit(actorId, 'comment.unhide', `#${id} @${c.username}`);
  return { ok: true };
}

/** Removes the comment, its replies (cascade) and their upvotes. */
export function deleteComment(actorId: number, id: number): Result<{ ok: true; removed: number }> {
  const c = commentRow(id);
  if (!c) return { error: 'Comment not found.', status: 404 };
  const removed = db.transaction(() => {
    const ids = (
      db
        .prepare(
          'WITH RECURSIVE t(id) AS (SELECT ? UNION ALL SELECT c.id FROM comments c JOIN t ON c.parent_id = t.id) SELECT id FROM t',
        )
        .all(id) as { id: number }[]
    ).map((r) => String(r.id));
    db.prepare("DELETE FROM votes WHERE item_type = 'comment' AND item_id IN (SELECT value FROM json_each(?))").run(
      JSON.stringify(ids),
    );
    db.prepare('DELETE FROM comments WHERE id = ?').run(id);
    return ids.length;
  })();
  audit(actorId, 'comment.delete', `#${id} @${c.username}: ${clip(c.body.replace(/\s+/g, ' '), 80)}`);
  return { ok: true, removed };
}

// ---- polls ----
export interface PollRow {
  id: number;
  type: string;
  itemId: string | null;
  question: string;
  options: { key: string; label: string; n: number }[];
  voters: number;
  createdAt: number;
  closesAt: number | null;
  closed: boolean;
  manual: boolean;
  creator: string | null;
  mcq: { qid: string; key: string; href: string } | null;
}
export function listPolls(id?: number, limit = 200): PollRow[] {
  const t = now();
  const rows = db
    .prepare(
      `SELECT p.id, p.item_type, p.item_id, p.question, p.options, p.created_at, p.closes_at, p.closed, u.username creator
    FROM polls p LEFT JOIN users u ON u.id = p.created_by ${id ? 'WHERE p.id = ?' : ''} ORDER BY p.created_at DESC LIMIT ?`,
    )
    .all(...(id ? [id] : []), limit) as Row[];
  const votes = new Map<number, Map<string, number>>();
  for (const v of db
    .prepare(
      `SELECT poll_id, choice, COUNT(*) n FROM poll_votes ${id ? 'WHERE poll_id = ?' : ''} GROUP BY poll_id, choice`,
    )
    .all(...(id ? [id] : [])) as { poll_id: number; choice: string; n: number }[])
    (votes.get(v.poll_id) ?? votes.set(v.poll_id, new Map()).get(v.poll_id)!).set(v.choice, v.n);
  return rows
    .map((p) => {
      const tally = votes.get(p.id) ?? new Map<string, number>();
      const opts = parse<Record<string, string>>(p.options, {});
      const m = p.item_type === 'mcq' ? mcqById.get(p.item_id) : undefined;
      return {
        id: p.id,
        type: p.item_type,
        itemId: p.item_id,
        question: p.question,
        options: Object.entries(opts).map(([key, label]) => ({ key, label: String(label), n: tally.get(key) ?? 0 })),
        voters: [...tally.values()].reduce((a, b) => a + b, 0),
        createdAt: p.created_at,
        closesAt: p.closes_at,
        manual: !!p.closed,
        closed: !!p.closed || (p.closes_at != null && p.closes_at <= t),
        creator: p.creator,
        mcq:
          p.item_type === 'mcq'
            ? { qid: p.item_id, key: m?.key ?? '', href: `/practice/mcq?q=${encodeURIComponent(p.item_id)}` }
            : null,
      };
    })
    .sort((a, b) => Number(a.closed) - Number(b.closed));
}

export const POLL_KEYS = 'ABCDEF';
export function createPoll(actorId: number, b: Row): Result<{ poll: PollRow }> {
  const q = text(b.question, 200);
  if (!q) return { error: 'Write the question (up to 200 characters).' };
  const raw = Array.isArray(b.options) ? b.options : [];
  const opts = raw.map((o) => text(o, 100));
  if (raw.length < 2 || raw.length > 6 || opts.some((o) => !o))
    return { error: 'Give 2 to 6 options, each up to 100 characters.' };
  if (new Set(opts.map((o) => o!.toLowerCase())).size !== opts.length)
    return { error: 'Each option must be different.' };
  const c = b.closesAt;
  if (c != null && c !== '' && (typeof c !== 'number' || !Number.isInteger(c) || c <= now() || c > now() + 366 * DAY))
    return { error: 'The closing time must be in the next 12 months.' };
  const id = Number(
    db
      .prepare(
        "INSERT INTO polls (item_type, item_id, question, options, created_by, created_at, closes_at) VALUES ('custom', NULL, ?, ?, ?, ?, ?)",
      )
      .run(
        q,
        JSON.stringify(Object.fromEntries(opts.map((o, i) => [POLL_KEYS[i], o]))),
        actorId,
        now(),
        typeof c === 'number' ? c : null,
      ).lastInsertRowid,
  );
  audit(actorId, 'poll.create', `#${id} ${clip(q, 80)}`);
  if (b.announce === true)
    notify('all', { kind: 'poll', title: 'New class poll', body: q, href: `/class/polls#poll-${id}` }, actorId);
  return { poll: listPolls(id)[0] };
}

export function setPollClosed(actorId: number, id: number, closed: unknown): Result<{ poll: PollRow }> {
  if (typeof closed !== 'boolean') return { error: 'Say whether the poll is closed.' };
  const p = db.prepare('SELECT id, question, closes_at FROM polls WHERE id = ?').get(id) as Row | undefined;
  if (!p) return { error: 'Poll not found.', status: 404 };
  // Reopening a poll whose deadline passed clears the deadline, or it would stay closed.
  db.prepare('UPDATE polls SET closed = ?, closes_at = ? WHERE id = ?').run(
    Number(closed),
    !closed && p.closes_at != null && p.closes_at <= now() ? null : p.closes_at,
    id,
  );
  audit(actorId, closed ? 'poll.close' : 'poll.reopen', `#${id} ${clip(p.question, 80)}`);
  return { poll: listPolls(id)[0] };
}

export function deletePoll(actorId: number, id: number): Result<{ ok: true }> {
  const p = db.prepare('SELECT question FROM polls WHERE id = ?').get(id) as Row | undefined;
  if (!p) return { error: 'Poll not found.', status: 404 };
  db.prepare('DELETE FROM polls WHERE id = ?').run(id);
  audit(actorId, 'poll.delete', `#${id} ${clip(p.question, 80)}`);
  return { ok: true };
}
