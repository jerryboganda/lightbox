import { db } from '../db';
import { intId } from '../http';
import { one } from './base';

// ---- audit log ----
export const AUDIT_PAGE = 50;
export const ACTION_LABELS: Record<string, string> = {
  login: 'signed in',
  'password.change': 'changed their password',
  'user.create': 'created the account',
  'user.reset': 'reset the password of',
  'user.enable': 'enabled',
  'user.disable': 'disabled',
  'user.role': 'changed the role of',
  announce: 'posted an announcement',
  'announcement.create': 'posted an announcement',
  'announcement.hide': 'took down announcement',
  'report.accept': 'accepted report',
  'report.reject': 'rejected report',
  'report.fix': 'marked fixed report',
  'comment.hide': 'hid comment',
  'comment.unhide': 'restored comment',
  'comment.delete': 'deleted comment',
  'poll.create': 'created poll',
  'poll.close': 'closed poll',
  'poll.reopen': 'reopened poll',
  'poll.delete': 'deleted poll',
  'aimcq.edit': 'edited AI question',
  'aimcq.approve': 'approved AI question',
  'aimcq.reject': 'rejected AI question',
  'aimcq.batch': 'batch-reviewed AI questions',
};
export const AREA_LABELS: Record<string, string> = {
  user: 'Accounts',
  login: 'Sign-ins',
  password: 'Passwords',
  announce: 'Announcements (old)',
  announcement: 'Announcements',
  report: 'Reports',
  comment: 'Comments',
  poll: 'Polls',
  aimcq: 'AI questions',
};
export const actionLabel = (a: string) => ACTION_LABELS[a] ?? a.replace(/[._]/g, ' ');
const area = (a: string) => a.split('.')[0];

export function auditPage(q: {
  actor?: string | null;
  action?: string | null;
  q?: string | null;
  page?: string | null;
}) {
  const actor = intId(q.actor),
    prefix = typeof q.action === 'string' && /^[a-z_]{1,30}$/.test(q.action) ? q.action : null;
  const search = typeof q.q === 'string' ? q.q.trim().slice(0, 100) : '';
  const where: string[] = [],
    args: unknown[] = [];
  if (actor) {
    where.push('a.actor_id = ?');
    args.push(actor);
  }
  if (prefix) {
    where.push("(a.action = ? OR a.action LIKE ? ESCAPE '\\')");
    args.push(prefix, `${prefix.replace(/_/g, '\\_')}.%`);
  }
  if (search) {
    where.push("a.target LIKE ? ESCAPE '\\'");
    args.push(`%${search.replace(/[\\%_]/g, (c) => '\\' + c)}%`);
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = one(`SELECT COUNT(*) n FROM audit_log a ${w}`, ...args);
  const pages = Math.max(1, Math.ceil(total / AUDIT_PAGE)),
    page = Math.min(Math.max(intId(q.page) || 1, 1), pages);
  const rows = db
    .prepare(
      `SELECT a.id, a.actor_id actorId, a.action, a.target, a.at, u.username, u.display_name name FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id ${w} ORDER BY a.at DESC, a.id DESC LIMIT ? OFFSET ?`,
    )
    .all(...args, AUDIT_PAGE, (page - 1) * AUDIT_PAGE) as {
    id: number;
    actorId: number | null;
    action: string;
    target: string | null;
    at: number;
    username: string | null;
    name: string | null;
  }[];
  // Password resets store the user id; show the username.
  const ids = rows
    .filter((r) => r.action === 'user.reset' && /^\d+$/.test(r.target ?? ''))
    .map((r) => Number(r.target));
  const names = new Map(
    ids.length
      ? (
          db
            .prepare('SELECT id, username FROM users WHERE id IN (SELECT value FROM json_each(?))')
            .all(JSON.stringify(ids)) as { id: number; username: string }[]
        ).map((u) => [String(u.id), u.username])
      : [],
  );
  return {
    total,
    page,
    pages,
    actor,
    prefix,
    search,
    rows: rows.map((r) => ({
      ...r,
      area: area(r.action),
      label: actionLabel(r.action),
      target: r.action === 'user.reset' && names.has(r.target ?? '') ? names.get(r.target!)! : (r.target ?? ''),
    })),
    actors: db
      .prepare(
        'SELECT DISTINCT u.id, u.username, u.display_name name FROM audit_log a JOIN users u ON u.id = a.actor_id ORDER BY u.username',
      )
      .all() as { id: number; username: string; name: string }[],
    areas: (
      db
        .prepare(
          "SELECT DISTINCT CASE WHEN instr(action, '.') > 0 THEN substr(action, 1, instr(action, '.') - 1) ELSE action END p FROM audit_log ORDER BY p",
        )
        .all() as { p: string }[]
    ).map((r) => r.p),
  };
}

export const recentAudit = (limit = 6) => auditPage({}).rows.slice(0, limit);
