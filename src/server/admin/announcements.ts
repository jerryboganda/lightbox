import { audit, db, now } from '../db';
import { notify } from '../notify';
import { DAY } from '../../lib/time';
import { text } from '../../lib/text';
import { type Result, type Row } from './base';

// ---- announcements ----
export const announcementCount = () => (db.prepare('SELECT COUNT(*) n FROM announcements').get() as { n: number }).n;
export const listAnnouncements = () => ({
  active: db
    .prepare(
      'SELECT a.id, a.body, a.created_at createdAt, a.expires_at expiresAt, u.username FROM announcements a LEFT JOIN users u ON u.id = a.created_by WHERE a.active = 1 ORDER BY a.created_at DESC',
    )
    .all() as Row[],
  past: db
    .prepare(
      'SELECT a.id, a.body, a.created_at createdAt, u.username FROM announcements a LEFT JOIN users u ON u.id = a.created_by WHERE a.active = 0 ORDER BY a.created_at DESC LIMIT 6',
    )
    .all() as Row[],
});

/** Announcements on dashboards now: active and not past their expiry. */
export const activeAnnouncements = (limit = 2) =>
  db
    .prepare(
      'SELECT body, created_at FROM announcements WHERE active = 1 AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC LIMIT ?',
    )
    .all(now(), limit) as { body: string; created_at: number }[];

/** expiresDays: 1-60 days on dashboards, or none (until taken down). */
export function announce(
  actorId: number,
  body: unknown,
  everyone: unknown,
  expiresDays?: unknown,
): Result<{ id: number }> {
  const b = text(body, 600);
  if (!b) return { error: 'Write the announcement (up to 600 characters).' };
  const days = expiresDays === undefined || expiresDays === null || expiresDays === '' ? null : Number(expiresDays);
  if (days !== null && (!Number.isInteger(days) || days < 1 || days > 60))
    return { error: 'An announcement can expire after 1 to 60 days.' };
  const id = Number(
    db
      .prepare('INSERT INTO announcements (body, created_by, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(b, actorId, now(), days === null ? null : now() + days * DAY).lastInsertRowid,
  );
  audit(actorId, 'announcement.create', `#${id}${everyone === true ? ' +notify' : ''}`);
  if (everyone === true)
    notify('all', { kind: 'announcement', title: 'New announcement', body: b, href: '/' }, actorId);
  return { id };
}

/** Undoes a take-down: the announcement is back on dashboards. Nobody is notified again. */
export function restoreAnnouncement(actorId: number, id: number): Result<{ ok: true }> {
  if (!db.prepare('UPDATE announcements SET active = 1 WHERE id = ? AND active = 0').run(id).changes)
    return { error: 'Announcement not found.', status: 404 };
  audit(actorId, 'announcement.restore', `#${id}`);
  return { ok: true };
}

export function hideAnnouncement(actorId: number, id: number): Result<{ ok: true }> {
  if (!db.prepare('UPDATE announcements SET active = 0 WHERE id = ? AND active = 1').run(id).changes)
    return { error: 'Announcement not found.', status: 404 };
  audit(actorId, 'announcement.hide', `#${id}`);
  return { ok: true };
}
