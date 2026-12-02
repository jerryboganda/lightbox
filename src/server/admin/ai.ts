import { audit, db, now } from '../db';
import { notify } from '../notify';
import { DAY } from '../../lib/time';
import { mcqTopics } from '../analytics';
import { text, clip } from '../../lib/text';
import { factById, mcqById, shortFile, SYSTEMS, topicBySlug, topics } from '../../lib/data';
import { parse, pick, type Result, type Row } from './base';
import { POLL_KEYS } from './moderation';

// ---- AI-generated MCQs ----
export const AI_STATUS = ['pending', 'approved', 'rejected'] as const;
export interface AiFact {
  id: string;
  text: string;
  label: string | null;
  sub: string;
  missing?: boolean;
}
export interface AiRow {
  id: number;
  status: string;
  stem: string;
  options: string[];
  key: string;
  explanation: string;
  facts: AiFact[];
  topic: { slug: string; title: string; href: string } | null;
  creator: string | null;
  creatorName: string | null;
  reviewer: string | null;
  reviewedAt: number | null;
  createdAt: number;
  /** Second-pass check: what an admin should look at first (higher = riskier). */
  risk: { score: number; reasons: string[] };
}

/** Problems a reviewer should check first: unsupported facts, an explanation citing none of them, duplicate or empty
 *  options, a thin explanation. */
function aiRisk(m: { options: string[]; key: string; explanation: string; facts: AiFact[] }) {
  const reasons: string[] = [];
  let score = 0;
  const add = (n: number, why: string) => {
    score += n;
    reasons.push(why);
  };
  if (!m.facts.length || m.facts.some((f) => (f as { missing?: boolean }).missing)) add(3, 'a fact is missing');
  else if (m.facts.some((f) => f.label === 'unchecked' || f.label === 'disputed'))
    add(2, 'rests on an unchecked or disputed fact');
  if (!m.facts.some((f) => m.explanation.includes(f.id))) add(2, 'explanation cites none of its facts');
  const opts = m.options.map((o) => o.trim().toLowerCase());
  if (new Set(opts).size < opts.length || opts.some((o) => !o)) add(3, 'empty or repeated options');
  if (m.explanation.trim().length < 80) add(1, 'thin explanation');
  return { score, reasons };
}

export function listAiMcqs(status: unknown, limit = 100): AiRow[] {
  const s = pick(AI_STATUS, status) ?? 'pending';
  const rows = db
    .prepare(
      `SELECT m.*, u.username creator, u.display_name creatorName, r.username reviewer FROM ai_mcqs m
    LEFT JOIN users u ON u.id = m.created_by LEFT JOIN users r ON r.id = m.reviewed_by
    WHERE m.status = ? ORDER BY ${s === 'pending' ? 'm.created_at' : 'm.reviewed_at DESC, m.created_at DESC'} LIMIT ?`,
    )
    .all(s, limit) as Row[];
  return (
    rows
      .map((m) => {
        const opts = parse<Record<string, string>>(m.options, {}),
          keys = Object.keys(opts).sort();
        const t = m.topic_slug ? topicBySlug.get(m.topic_slug) : undefined;
        return {
          id: m.id,
          status: m.status,
          stem: m.stem,
          options: keys.map((k) => String(opts[k])),
          key: m.key,
          explanation: m.explanation,
          facts: parse<unknown[]>(m.fact_ids, [])
            .filter((x): x is string => typeof x === 'string')
            .slice(0, 12)
            .map((fid) => {
              const f = factById.get(fid);
              return f
                ? { id: f.id, text: f.fact, label: f.label, sub: `${shortFile(f.file)} p${f.unit}` }
                : { id: fid, text: 'Not in the current fact set.', label: null, sub: '', missing: true };
            }),
          topic: t ? { slug: t.slug, title: t.title, href: `/study/${t.system}/${t.slug}` } : null,
          creator: m.creator,
          creatorName: m.creatorName,
          reviewer: m.reviewer,
          reviewedAt: m.reviewed_at,
          createdAt: m.created_at,
        };
      })
      .map((r) => ({ ...r, risk: aiRisk(r) }))
      // Pending questions come riskiest first, so the ones most likely to need a fix are seen first.
      .sort((a, b) => (s === 'pending' ? b.risk.score - a.risk.score || a.createdAt - b.createdAt : 0))
  );
}

export const aiCounts = () => {
  const c = Object.fromEntries(AI_STATUS.map((s) => [s, 0])) as Record<string, number>;
  for (const r of db.prepare('SELECT status, COUNT(*) n FROM ai_mcqs GROUP BY status').all() as {
    status: string;
    n: number;
  }[])
    c[r.status] = r.n;
  return c;
};

/** Client sends options as an ordered list; stored as {A: …, B: …}. */
export function checkMcq(
  b: Row,
): Result<{ stem: string; options: Record<string, string>; key: string; explanation: string }> {
  const stem = text(b.stem, 1500, 10);
  if (!stem) return { error: 'The stem needs 10 to 1500 characters.' };
  const raw = Array.isArray(b.options) ? b.options : [];
  const opts = raw.map((o) => text(o, 400));
  if (raw.length < 2 || raw.length > 6 || opts.some((o) => !o))
    return { error: 'Give 2 to 6 options, each 1 to 400 characters.' };
  const keys = POLL_KEYS.slice(0, opts.length).split('');
  if (typeof b.key !== 'string' || !keys.includes(b.key)) return { error: 'The key must be one of the options.' };
  const explanation = text(b.explanation ?? '', 3000, 0);
  if (explanation === null) return { error: 'Keep the explanation to 3000 characters.' };
  return { stem, options: Object.fromEntries(opts.map((o, i) => [keys[i], o!])), key: b.key, explanation };
}

const aiRow = (id: number) =>
  db.prepare('SELECT id, created_by, stem, status FROM ai_mcqs WHERE id = ?').get(id) as Row | undefined;
const saveMcq = (id: number, v: { stem: string; options: Record<string, string>; key: string; explanation: string }) =>
  db
    .prepare('UPDATE ai_mcqs SET stem = ?, options = ?, key = ?, explanation = ? WHERE id = ?')
    .run(v.stem, JSON.stringify(v.options), v.key, v.explanation, id);

export function editAiMcq(actorId: number, id: number, b: Row): Result<{ ok: true }> {
  const m = aiRow(id);
  if (!m) return { error: 'Question not found.', status: 404 };
  if (m.status !== 'pending') return { error: 'Only pending questions can be edited.' };
  const v = checkMcq(b);
  if ('error' in v) return v;
  saveMcq(id, v);
  audit(actorId, 'aimcq.edit', `#${id}`);
  return { ok: true };
}

/** { decision: 'approve' | 'reject', reason?, edits? }. Edits are validated and saved with an approval. */
export function reviewAiMcq(actorId: number, id: number, b: Row): Result<{ status: string; reviewedAt: number }> {
  const m = aiRow(id);
  if (!m) return { error: 'Question not found.', status: 404 };
  if (m.status !== 'pending') return { error: `This question was already ${m.status}.` };
  const approve = b.decision === 'approve';
  if (!approve && b.decision !== 'reject') return { error: 'Approve or reject.' };
  const reason = approve ? '' : text(b.reason, 300);
  if (reason === null) return { error: 'Give a reason for rejecting (up to 300 characters).' };
  const edits = approve && b.edits && typeof b.edits === 'object' ? checkMcq(b.edits as Row) : null;
  if (edits && 'error' in edits) return edits;
  const t = now(),
    status = approve ? 'approved' : 'rejected';
  db.transaction(() => {
    if (edits) saveMcq(id, edits);
    db.prepare('UPDATE ai_mcqs SET status = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?').run(
      status,
      actorId,
      t,
      id,
    );
  })();
  audit(actorId, `aimcq.${approve ? 'approve' : 'reject'}`, `#${id}${reason ? `: ${clip(reason, 80)}` : ''}`);
  if (m.created_by)
    notify(
      m.created_by,
      approve
        ? {
            kind: 'ai',
            title: 'Your AI question was approved',
            body: clip((edits ? edits.stem : m.stem) as string, 200),
            href: '/practice/ai',
          }
        : { kind: 'ai', title: 'Your AI question was not approved', body: reason, href: '/practice/ai' },
      actorId,
    );
  return { status, reviewedAt: t };
}

/** Approve or reject several pending questions at once; each creator gets one notification for the lot. */
export function reviewAiMcqs(actorId: number, b: Row): Result<{ done: number; skipped: number }> {
  const ids = Array.isArray(b.ids)
    ? [...new Set(b.ids.filter((x: unknown): x is number => Number.isInteger(x) && (x as number) > 0))].slice(0, 200)
    : [];
  if (!ids.length) return { error: 'Choose questions to review.' };
  const approve = b.decision === 'approve';
  if (!approve && b.decision !== 'reject') return { error: 'Approve or reject.' };
  const reason = approve ? '' : text(b.reason, 300);
  if (reason === null) return { error: 'Give a reason for rejecting (up to 300 characters).' };
  const rows = ids.map(aiRow).filter((m): m is Row => !!m && m.status === 'pending');
  const t = now(),
    status = approve ? 'approved' : 'rejected';
  const upd = db.prepare(
    "UPDATE ai_mcqs SET status = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ? AND status = 'pending'",
  );
  db.transaction(() => {
    for (const m of rows) upd.run(status, actorId, t, m.id);
  })();
  if (rows.length)
    audit(
      actorId,
      'aimcq.batch',
      `${approve ? 'approved' : 'rejected'} ${rows.length}: ${rows
        .slice(0, 20)
        .map((m) => `#${m.id}`)
        .join(' ')}${rows.length > 20 ? ' …' : ''}${reason ? ` · ${clip(reason, 80)}` : ''}`,
    );
  const byCreator = new Map<number, number>();
  for (const m of rows) if (m.created_by) byCreator.set(m.created_by, (byCreator.get(m.created_by) ?? 0) + 1);
  for (const [uid, n] of byCreator)
    notify(
      uid,
      approve
        ? {
            kind: 'ai',
            title: n === 1 ? 'Your AI question was approved' : `${n} of your AI questions were approved`,
            body: 'They are now in the class question bank.',
            href: '/practice/ai',
          }
        : {
            kind: 'ai',
            title: n === 1 ? 'Your AI question was not approved' : `${n} of your AI questions were not approved`,
            body: reason,
            href: '/practice/ai',
          },
      actorId,
    );
  return { done: rows.length, skipped: ids.length - rows.length };
}

/** Topics an admin can fill with AI questions: thinnest first (fewest bank, approved and queued questions per verified fact). */
export function bulkTopics() {
  const bank = new Map<string, number>();
  for (const slugs of mcqTopics.values()) for (const s of slugs) bank.set(s, (bank.get(s) ?? 0) + 1);
  const ai = new Map<string, { approved: number; pending: number }>();
  for (const r of db
    .prepare(
      "SELECT topic_slug slug, SUM(status = 'approved') approved, SUM(status = 'pending') pending FROM ai_mcqs WHERE topic_slug IS NOT NULL GROUP BY topic_slug",
    )
    .all() as Row[])
    ai.set(r.slug, { approved: r.approved, pending: r.pending });
  return topics
    .map((t) => {
      const verified = [...new Set(t.sections.flatMap((s) => s.bullets.flatMap((b) => b.ids)))].filter(
        (id) => factById.get(id)?.status === 'verified',
      ).length;
      const a = ai.get(t.slug) ?? { approved: 0, pending: 0 };
      return {
        slug: t.slug,
        title: t.title,
        system: SYSTEMS[t.system]?.label ?? t.system,
        verified,
        bank: bank.get(t.slug) ?? 0,
        approved: a.approved,
        pending: a.pending,
      };
    })
    .filter((t) => t.verified >= 3)
    .sort(
      (x, y) =>
        (x.bank + x.approved + x.pending) / x.verified - (y.bank + y.approved + y.pending) / y.verified ||
        y.verified - x.verified,
    );
}
export type BulkTopic = ReturnType<typeof bulkTopics>[number];

// ---- AI quality: what each AI feature costs, how often it is grounded, and what students think of it ----
export const AI_KIND_LABELS: Record<string, string> = {
  tutor: 'Tutor',
  viva: 'Viva',
  explain: 'Explain a fact',
  mistake: 'Explain my mistake',
  aid: 'Topic study aids',
  coach: 'TOACS coach',
  dispute: 'Dispute summary',
  generate: 'MCQ generator',
};
const REASON_LABELS: Record<string, string> = {
  wrong: 'wrong',
  unclear: 'unclear',
  unsourced: 'not in the notes',
  long: 'too long',
  other: 'other',
};
export function aiQuality(days = 14) {
  const from = now() - days * DAY;
  const rows = db
    .prepare(
      `SELECT kind, COUNT(*) n, SUM(cached) cached, SUM(ok = 0) errors, AVG(CASE WHEN ok = 1 AND cached = 0 THEN ms END) ms, SUM(tokens) tokens,
      SUM(grounded IS NOT NULL) judged, SUM(grounded = 'grounded') grounded, SUM(grounded = 'not-covered') notCovered, SUM(grounded = 'unsourced') unsourced
    FROM ai_events WHERE created_at >= ? GROUP BY kind`,
    )
    .all(from) as Row[];
  const votes = new Map(
    (
      db
        .prepare(
          'SELECT kind, SUM(vote = 1) up, SUM(vote = -1) down FROM ai_feedback WHERE created_at >= ? GROUP BY kind',
        )
        .all(from) as Row[]
    ).map((r) => [r.kind, r]),
  );
  const kinds = [...new Set([...rows.map((r) => r.kind as string), ...votes.keys()])];
  const byKind = kinds
    .map((k) => {
      const r = rows.find((x) => x.kind === k) ?? {},
        v = votes.get(k) ?? {};
      return {
        kind: k,
        label: AI_KIND_LABELS[k] ?? k,
        n: r.n ?? 0,
        cached: r.cached ?? 0,
        errors: r.errors ?? 0,
        ms: Math.round(r.ms ?? 0),
        tokens: r.tokens ?? 0,
        judged: r.judged ?? 0,
        grounded: r.grounded ?? 0,
        notCovered: r.notCovered ?? 0,
        unsourced: r.unsourced ?? 0,
        up: v.up ?? 0,
        down: v.down ?? 0,
      };
    })
    .sort((a, b) => b.n - a.n);
  // Shared answers students marked down more than up: candidates for an admin to regenerate.
  const disliked = (
    db
      .prepare(
        `SELECT kind, ref, SUM(vote = -1) down, SUM(vote = 1) up, GROUP_CONCAT(reason) reasons FROM ai_feedback
      WHERE kind IN ('aid', 'explain', 'mistake') GROUP BY kind, ref HAVING down > up ORDER BY down DESC, MAX(created_at) DESC LIMIT 10`,
      )
      .all() as Row[]
  ).flatMap((raw) => {
    // Why students marked it down, most named first: "wrong ×2, unclear".
    const counts = new Map<string, number>();
    for (const x of String(raw.reasons ?? '')
      .split(',')
      .filter(Boolean))
      counts.set(x, (counts.get(x) ?? 0) + 1);
    const reasons = [...counts]
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => (n > 1 ? `${REASON_LABELS[k] ?? k} ×${n}` : (REASON_LABELS[k] ?? k)))
      .join(', ');
    const r = raw;
    if (r.kind === 'aid') {
      const [slug, k] = String(r.ref).split(':'),
        t = topicBySlug.get(slug);
      return t
        ? [
            {
              kind: r.kind,
              label: `${t.title} · ${k}`,
              href: `/study/${t.system}/${t.slug}`,
              down: r.down,
              up: r.up,
              reasons,
            },
          ]
        : [];
    }
    if (r.kind === 'explain') {
      const f = factById.get(r.ref);
      return f
        ? [
            {
              kind: r.kind,
              label: `${f.id} · ${clip(f.fact, 90)}`,
              href: `/facts/${f.id}`,
              down: r.down,
              up: r.up,
              reasons,
            },
          ]
        : [];
    }
    const [qid] = String(r.ref).split(':'),
      m = mcqById.get(qid);
    return m
      ? [
          {
            kind: r.kind,
            label: clip(m.stem, 100),
            href: `/practice/mcq?q=${encodeURIComponent(qid)}`,
            down: r.down,
            up: r.up,
            reasons,
          },
        ]
      : [];
  });
  return { days, byKind, disliked };
}
