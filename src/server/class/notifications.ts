import { db, now } from '../db';

// ---- notifications ----
export interface Notification {
  id: number;
  kind: string;
  title: string;
  body: string;
  href: string | null;
  createdAt: number;
  readAt: number | null;
}
export const unreadCount = (uid: number) =>
  (db.prepare('SELECT COUNT(*) n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(uid) as { n: number })
    .n;
export const listNotifications = (uid: number, limit = 15, unreadOnly = false) =>
  db
    .prepare(
      `SELECT id, kind, title, body, href, created_at createdAt, read_at readAt FROM notifications WHERE user_id = ?${unreadOnly ? ' AND read_at IS NULL' : ''}
              ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
    .all(uid, Math.max(1, Math.min(200, limit))) as Notification[];

/** ids = specific notifications, or 'all'. Returns how many changed. */
export function markRead(uid: number, ids: number[] | 'all') {
  if (ids === 'all')
    return db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(now(), uid)
      .changes;
  const set = db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL');
  return db.transaction(() => ids.reduce((n, id) => n + set.run(now(), id, uid).changes, 0))();
}
