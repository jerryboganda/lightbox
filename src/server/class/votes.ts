import { db, now } from '../db';
import { notify } from '../notify';
import { text, clip } from '../../lib/text';
import { pagePath } from '../../lib/safe-path';
import {
  KIND_LABEL,
  LIMITS,
  REPORT_KINDS,
  REPORT_TYPES,
  fail,
  itemLink,
  threadItem,
  type Actor,
  type Fail,
  type ReportKind,
} from './base';
import { raw } from './comments';

// ---- votes ----
export function voteComment(u: Actor, id: number, on: boolean): { votes: number; mine: boolean } | Fail {
  const c = raw(id);
  if (!c || c.deleted || c.hidden) return fail('Comment not found.', 404);
  if (c.user_id === u.id) return fail("You can't upvote your own comment.", 403);
  if (on)
    db.prepare("INSERT OR IGNORE INTO votes (user_id, item_type, item_id, created_at) VALUES (?, 'comment', ?, ?)").run(
      u.id,
      String(id),
      now(),
    );
  else
    db.prepare("DELETE FROM votes WHERE user_id = ? AND item_type = 'comment' AND item_id = ?").run(u.id, String(id));
  const votes = (
    db.prepare("SELECT COUNT(*) n FROM votes WHERE item_type = 'comment' AND item_id = ?").get(String(id)) as {
      n: number;
    }
  ).n;
  return { votes, mine: on };
}

// ---- reports ----
export function fileReport(u: Actor, b: Record<string, unknown>): { id: number } | Fail {
  const type = b.type,
    kind = b.kind as ReportKind;
  if (!REPORT_TYPES.includes(type as never)) return fail('Unknown item.');
  let target: { type: string; id: string; title: string } | null = null;
  if (type === 'comment') {
    const c = typeof b.id === 'string' && /^\d{1,12}$/.test(b.id) ? raw(Number(b.id)) : undefined;
    const by =
      c && (db.prepare('SELECT display_name n FROM users WHERE id = ?').get(c.user_id) as { n: string } | undefined);
    if (c && !c.deleted) target = { type, id: String(c.id), title: `a comment by ${by?.n ?? 'a classmate'}` };
  } else {
    const it = threadItem(type, b.id),
      l = it && itemLink(it.type, it.id);
    if (it && l) target = { type: it.type, id: it.id, title: clip(l.title, 90) };
  }
  if (!target) return fail('Unknown item.');
  if (!REPORT_KINDS.includes(kind) || (kind === 'offensive' && type !== 'comment'))
    return fail('Choose what is wrong.');
  const body = text(b.body ?? '', LIMITS.report, 0),
    quote = text(b.quote ?? '', LIMITS.quote, 0);
  if (body === null) return fail(`Keep the details under ${LIMITS.report} characters.`);
  if (quote === null) return fail('The quoted text is too long.');
  if (
    db
      .prepare(
        "SELECT 1 FROM reports WHERE user_id = ? AND item_type = ? AND item_id = ? AND kind = ? AND status = 'open'",
      )
      .get(u.id, target.type, target.id, kind)
  )
    return fail('You already reported this. An admin will look at it soon.', 409);
  if (
    u.role !== 'admin' &&
    (
      db
        .prepare('SELECT COUNT(*) n FROM reports WHERE user_id = ? AND created_at > ?')
        .get(u.id, now() - LIMITS.reportWindow) as { n: number }
    ).n >= LIMITS.reports
  )
    return fail("That's a lot of reports in an hour. Try again a little later.", 429);
  const id = Number(
    db
      .prepare(
        'INSERT INTO reports (user_id, item_type, item_id, kind, body, quote, path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(u.id, target.type, target.id, kind, body, quote, pagePath(b.path), now()).lastInsertRowid,
  );
  notify(
    'admins',
    {
      kind: 'report',
      title: `New report: ${KIND_LABEL[kind]}`,
      body: `${u.displayName} on ${target.title}`,
      href: '/admin?tab=moderation',
    },
    u.id,
  );
  return { id };
}
