import { db, now } from '../db';
import { notify } from '../notify';
import { intId } from '../http';
import { clip } from '../../lib/text';
import { LIMITS, cleanBody, fail, itemLink, threadItem, type Actor, type Fail, type ThreadType } from './base';

// ---- comments ----
export interface CommentView {
  id: number;
  parentId: number | null;
  author: { id: number; name: string; admin: boolean } | null;
  body: string;
  createdAt: number;
  editedAt: number | null;
  deleted: boolean;
  hidden: boolean;
  hiddenReason?: string;
  votes: number;
  mine: boolean;
  own: boolean;
}
type CommentRow = {
  id: number;
  parentId: number | null;
  uid: number;
  name: string;
  role: string;
  body: string;
  createdAt: number;
  editedAt: number | null;
  deleted: number;
  hidden: number;
  reason: string;
  votes: number;
  mine: number;
};
const SELECT = `SELECT c.id, c.parent_id parentId, c.user_id uid, u.display_name name, u.role, c.body, c.created_at createdAt, c.edited_at editedAt, c.deleted, c.hidden, c.hidden_reason reason,
  (SELECT COUNT(*) FROM votes v WHERE v.item_type = 'comment' AND v.item_id = CAST(c.id AS TEXT)) votes,
  EXISTS (SELECT 1 FROM votes v WHERE v.user_id = ? AND v.item_type = 'comment' AND v.item_id = CAST(c.id AS TEXT)) mine
  FROM comments c JOIN users u ON u.id = c.user_id`;

// Deleted comments keep a placeholder (their replies stay); hidden ones show their text only to admins.
function view(r: CommentRow, viewer: Actor): CommentView {
  const admin = viewer.role === 'admin',
    gone = !!r.deleted,
    masked = gone || (!!r.hidden && !admin);
  return {
    id: r.id,
    parentId: r.parentId,
    author: masked ? null : { id: r.uid, name: r.name, admin: r.role === 'admin' },
    body: masked ? '' : r.body,
    createdAt: r.createdAt,
    editedAt: gone ? null : r.editedAt,
    deleted: gone,
    hidden: !!r.hidden,
    ...(admin && r.hidden ? { hiddenReason: r.reason } : {}),
    votes: gone ? 0 : r.votes,
    mine: !!r.mine,
    own: r.uid === viewer.id,
  };
}

export function thread(viewer: Actor, it: { type: ThreadType; id: string }) {
  const rows = db
    .prepare(`${SELECT} WHERE c.item_type = ? AND c.item_id = ? ORDER BY c.id LIMIT ${LIMITS.thread}`)
    .all(viewer.id, it.type, it.id) as CommentRow[];
  const live = new Set(rows.filter((r) => !r.deleted).map((r) => r.parentId));
  const comments = rows.filter((r) => !r.deleted || live.has(r.id)).map((r) => view(r, viewer));
  return { comments, count: rows.filter((r) => !r.deleted && !r.hidden).length };
}

const one = (viewer: Actor, id: number) => {
  const r = db.prepare(`${SELECT} WHERE c.id = ?`).get(viewer.id, id) as CommentRow | undefined;
  return r ? view(r, viewer) : null;
};
type Raw = {
  id: number;
  user_id: number;
  parent_id: number | null;
  item_type: string;
  item_id: string;
  deleted: number;
  hidden: number;
};
export const raw = (id: number) =>
  id
    ? (db
        .prepare('SELECT id, user_id, parent_id, item_type, item_id, deleted, hidden FROM comments WHERE id = ?')
        .get(id) as Raw | undefined)
    : undefined;

export function postComment(u: Actor, b: Record<string, unknown>): { comment: CommentView } | Fail {
  const it = threadItem(b.type, b.id);
  if (!it) return fail('Unknown item.');
  const body = cleanBody(b.body);
  if (!body) return fail(`Write something, up to ${LIMITS.body} characters.`);
  const parent = b.parentId == null ? undefined : raw(intId(b.parentId));
  // A moderator-hidden comment takes no new replies, directly or through one of its replies.
  const hidden = !!parent?.hidden || (!!parent?.parent_id && !!raw(parent.parent_id)?.hidden);
  if (
    b.parentId != null &&
    (!parent || parent.item_type !== it.type || parent.item_id !== it.id || parent.deleted || hidden)
  )
    return fail('That comment is no longer there.', 404);
  // ponytail: admins are trusted and skip the rate limit (they moderate and test); add a role check here if that changes.
  if (
    u.role !== 'admin' &&
    (
      db
        .prepare('SELECT COUNT(*) n FROM comments WHERE user_id = ? AND created_at > ?')
        .get(u.id, now() - LIMITS.commentWindow) as { n: number }
    ).n >= LIMITS.comments
  )
    return fail("You're posting quickly. Wait a few minutes, then try again.", 429);
  const id = Number(
    db
      .prepare(
        'INSERT INTO comments (user_id, item_type, item_id, parent_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(u.id, it.type, it.id, parent ? (parent.parent_id ?? parent.id) : null, body, now()).lastInsertRowid,
  );
  if (parent && parent.user_id !== u.id)
    notify(parent.user_id, {
      kind: 'reply',
      title: `${u.displayName} replied to your comment`,
      body: clip(body, 160),
      href: itemLink(it.type, it.id)?.href,
    });
  return { comment: one(u, id)! };
}

export function editComment(u: Actor, id: number, body: unknown): { comment: CommentView } | Fail {
  const c = raw(id),
    s = cleanBody(body);
  if (!c || c.user_id !== u.id || c.deleted) return fail('Comment not found.', 404);
  if (c.hidden) return fail('A moderator hid this comment, so it cannot be edited.', 403);
  if (!s) return fail(`Write something, up to ${LIMITS.body} characters.`);
  db.prepare('UPDATE comments SET body = ?, edited_at = ? WHERE id = ? AND user_id = ?').run(s, now(), id, u.id);
  return { comment: one(u, id)! };
}

/** Soft delete: the row stays so replies keep their place; the text is never served again. */
export const deleteComment = (u: Actor, id: number) =>
  db.prepare('UPDATE comments SET deleted = 1 WHERE id = ? AND user_id = ? AND deleted = 0').run(id, u.id).changes > 0;
