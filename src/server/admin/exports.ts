import { db, now } from '../db';
import { dayKey } from '../../lib/time';
import { download } from '../http';
import { factById, mcqById, topicBySlug } from '../../lib/data';
import { commentsById, type CommentRef } from './moderation';
import { imageByFile, iso, type Row } from './base';

// ---- exports ----
function snapshot(type: string, id: string, cm: Map<string, CommentRef>) {
  if (type === 'fact') {
    const f = factById.get(id);
    if (f)
      return {
        type,
        id: f.id,
        statement: f.fact,
        status: f.status,
        label: f.label,
        basis: f.basis,
        file: f.file,
        unit: f.unit,
        sources: f.sources,
        edition: f.edition || null,
        paperDiffers: f.paperDiffers || null,
      };
  }
  if (type === 'mcq') {
    const m = mcqById.get(id);
    if (m)
      return {
        type,
        qid: m.qid,
        stem: m.stem,
        options: m.options,
        key: m.key,
        verdict: m.verdict,
        file: m.file,
        unit: m.unit,
      };
  }
  if (type === 'topic') {
    const t = topicBySlug.get(id);
    if (t) return { type, slug: t.slug, title: t.title, system: t.system };
  }
  if (type === 'image') {
    const i = imageByFile.get(id);
    if (i) return { type, file: i.file, caption: i.caption, sourceFile: i.sourceFile, page: i.page };
  }
  if (type === 'comment') {
    const c = cm.get(id);
    if (c)
      return {
        type,
        id: c.id,
        body: c.body,
        author: { username: c.username, displayName: c.name },
        on: { type: c.item_type, id: c.item_id },
        hidden: !!c.hidden,
        deleted: !!c.deleted,
      };
  }
  return { type, id, missing: true };
}

export function reportsExport() {
  const rows = db
    .prepare(
      `SELECT r.*, u.username, u.display_name name, v.username resolver FROM reports r JOIN users u ON u.id = r.user_id LEFT JOIN users v ON v.id = r.resolved_by ORDER BY r.id`,
    )
    .all() as Row[];
  const cm = commentsById(rows.filter((r) => r.item_type === 'comment').map((r) => r.item_id));
  return {
    exportedAt: iso(now()),
    count: rows.length,
    reports: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      status: r.status,
      body: r.body,
      quote: r.quote,
      path: r.path,
      resolution: r.resolution,
      reporter: { username: r.username, displayName: r.name },
      resolvedBy: r.resolver,
      resolvedAt: iso(r.resolved_at),
      createdAt: iso(r.created_at),
      item: snapshot(r.item_type, r.item_id, cm),
    })),
  };
}

export function commentsExport() {
  const rows = db
    .prepare(
      `SELECT c.*, u.username, u.display_name name, h.username hider,
      (SELECT COUNT(*) FROM votes v WHERE v.item_type = 'comment' AND v.item_id = CAST(c.id AS TEXT)) votes
    FROM comments c JOIN users u ON u.id = c.user_id LEFT JOIN users h ON h.id = c.hidden_by ORDER BY c.id`,
    )
    .all() as Row[];
  return {
    exportedAt: iso(now()),
    count: rows.length,
    comments: rows.map((c) => ({
      id: c.id,
      parentId: c.parent_id,
      item: { type: c.item_type, id: c.item_id },
      author: { username: c.username, displayName: c.name },
      body: c.body,
      votes: c.votes,
      createdAt: iso(c.created_at),
      editedAt: iso(c.edited_at),
      deleted: !!c.deleted,
      hidden: !!c.hidden,
      hiddenBy: c.hider,
      hiddenReason: c.hidden_reason || null,
    })),
  };
}

/** RFC 4180 cell; a leading = + - @ is defused so spreadsheets never run it as a formula. */
export const csvCell = (v: unknown) => {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function usersCsv() {
  const rows = db
    .prepare('SELECT username, display_name, role, disabled, created_at, last_seen_at FROM users ORDER BY username')
    .all() as Row[];
  const lines = [
    ['username', 'display_name', 'role', 'disabled', 'created', 'last_seen'],
    ...rows.map((r) => [
      r.username,
      r.display_name,
      r.role,
      r.disabled ? 'yes' : 'no',
      iso(r.created_at),
      iso(r.last_seen_at),
    ]),
  ];
  return '﻿' + lines.map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** A dated admin export, e.g. lightbox-users-2026-01-31.csv. */
export const exportFile = (body: string, name: string, type: string) =>
  download(body, `lightbox-${name}-${dayKey(now())}.${type.includes('csv') ? 'csv' : 'json'}`, type);
