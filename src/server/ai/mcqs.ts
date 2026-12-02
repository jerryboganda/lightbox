import { audit, db, now } from '../db';
import { notify } from '../notify';
import { factById, mcqs, topicBySlug, type Fact } from '../../lib/data';
import { questionFacts } from '../qlinks';
import { ID_RE, STOP, citeInfo, factLine, topicFacts } from './grounding';
import { AiError, callModel, quota, type Cite, type Msg } from './core';
import { parseIds } from './tutor';

// ---- generated MCQs ----
export interface GenMcq {
  stem: string;
  options: Record<string, string>;
  key: string;
  explanation: string;
  fact_ids: string[];
}
const LETTERS = ['A', 'B', 'C', 'D', 'E'];
const clean = (v: unknown) =>
  typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : typeof v === 'number' ? String(v) : '';

/** One generated question, repaired where the intent is clear (array options, "A) " prefixes, key given as text,
 *  ids only in the explanation), else null. Ids must be among the facts the model was given. */
export function validateMcq(raw: unknown, allowed: Set<string>): GenMcq | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const stem = clean(r.stem ?? r.question);
  if (stem.length < 15 || stem.length > 700) return null;
  const entries: [string, unknown][] = Array.isArray(r.options)
    ? r.options.map((v, i) => [LETTERS[i] ?? '?', v])
    : r.options && typeof r.options === 'object'
      ? Object.entries(r.options).sort(([a], [b]) => a.localeCompare(b))
      : [];
  if (entries.length < 4 || entries.length > 5) return null;
  const options: Record<string, string> = {},
    relabel = new Map<string, string>();
  for (const [i, [k, v]] of entries.entries()) {
    const t = clean(v).replace(/^\(?[A-Ea-e][).:]\s+/, '');
    if (!t || t.length > 250 || /\b(all|none) of the above\b/i.test(t)) return null;
    options[LETTERS[i]] = t;
    relabel.set(
      clean(k)
        .toUpperCase()
        .replace(/[^A-Z]/g, ''),
      LETTERS[i],
    );
  }
  if (new Set(Object.values(options).map((t) => t.toLowerCase())).size !== entries.length) return null;
  const k = clean(r.key ?? r.answer);
  const letter = k.toUpperCase().match(/^\(?([A-E])(?:$|[).:\s])/)?.[1];
  const key =
    (letter && (relabel.get(letter) ?? letter)) ||
    Object.keys(options).find((l) => options[l].toLowerCase() === k.replace(/^\(?[A-Ea-e][).:]\s+/, '').toLowerCase());
  if (!key || !(key in options)) return null;
  const explanation = clean(r.explanation ?? r.rationale);
  if (!explanation || explanation.length > 1400) return null;
  const given = Array.isArray(r.fact_ids ?? r.factIds) ? ((r.fact_ids ?? r.factIds) as unknown[]).map(clean) : [];
  const ids = [...new Set([...given, ...(explanation.match(ID_RE) ?? [])])].filter((id) => allowed.has(id));
  return ids.length ? { stem, options, key, explanation, fact_ids: ids } : null;
}

/** Valid questions from the model's JSON, tolerating code fences and prose around it. */
export function parseMcqs(answer: string, allowed: Set<string>) {
  const s = answer.replace(/```(?:json)?/gi, '').trim();
  let j: unknown = null;
  for (const c of [
    s,
    s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1),
    s.slice(s.indexOf('['), s.lastIndexOf(']') + 1),
  ]) {
    try {
      j = JSON.parse(c);
      break;
    } catch {}
  }
  const o = j as Record<string, unknown> | null;
  const list: unknown[] = Array.isArray(j)
    ? j
    : Array.isArray(o?.mcqs)
      ? (o!.mcqs as unknown[])
      : Array.isArray(o?.questions)
        ? (o!.questions as unknown[])
        : o && typeof o === 'object' && 'stem' in o
          ? [o]
          : [];
  const items = list.map((x) => validateMcq(x, allowed)).filter((x): x is GenMcq => !!x);
  return { items, rejected: list.length - items.length };
}

export const MAX_PENDING = 30;
export const MAX_PENDING_ADMIN = 150; // admins fill whole topics in bulk

// Near-duplicate stems: the same content words, give or take a few, as a bank question or one already queued.
const stemWords = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9 ]+/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2 && !STOP.has(w)),
  );
const overlap = (a: Set<string>, b: Set<string>) => {
  let i = 0;
  for (const w of a) if (b.has(w)) i++;
  return i / (a.size + b.size - i || 1);
};
let bankStems: Set<string>[] | undefined;
export const isNearDuplicate = (stem: string, others: Set<string>[]) => {
  const w = stemWords(stem);
  return others.some((o) => overlap(w, o) > 0.8);
};

export async function generateMcqs(
  uid: number,
  o: { topicSlug?: unknown; factIds?: unknown; n?: unknown },
  signal?: AbortSignal,
) {
  const n = o.n;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 5)
    throw new AiError(400, 'Ask for 1 to 5 questions.');
  const t = typeof o.topicSlug === 'string' ? topicBySlug.get(o.topicSlug) : undefined;
  if (o.topicSlug !== undefined && !t) throw new AiError(400, 'Unknown topic.');
  const ids = t
    ? topicFacts(t).map((f) => f.id)
    : Array.isArray(o.factIds) && o.factIds.length <= 40
      ? o.factIds.filter((x): x is string => typeof x === 'string')
      : [];
  const src = ids
    .map((id) => factById.get(id))
    .filter((f): f is Fact => !!f && f.status === 'verified')
    .slice(0, 24);
  if (!src.length) throw new AiError(400, 'There are no verified facts here to write questions from.');
  const admin =
    (db.prepare('SELECT role FROM users WHERE id = ?').get(uid) as { role: string } | undefined)?.role === 'admin';
  const max = admin ? MAX_PENDING_ADMIN : MAX_PENDING;
  if (
    (db.prepare("SELECT COUNT(*) n FROM ai_mcqs WHERE created_by = ? AND status = 'pending'").get(uid) as { n: number })
      .n >= max
  )
    throw new AiError(
      429,
      `You have ${max} questions waiting for review. Generate more once an admin has reviewed them.`,
      undefined,
      'cap',
    );
  // Stems already asked on these facts (past papers and AI questions), so new ones are not repeats.
  const srcIds = new Set(src.map((f) => f.id));
  const asked = [
    ...mcqs.filter((m) => questionFacts(m.qid).some((f) => srcIds.has(f.id))).map((m) => m.stem),
    ...(
      db.prepare("SELECT stem, fact_ids FROM ai_mcqs WHERE status != 'rejected'").all() as {
        stem: string;
        fact_ids: string;
      }[]
    )
      .filter((r) => parseIds(r.fact_ids).some((id) => srcIds.has(id)))
      .map((r) => r.stem),
  ].slice(0, 12);
  const messages: Msg[] = [
    {
      role: 'system',
      content: 'You write single-best-answer MCQs for the FCPS-II radiology exam. You reply with JSON only.',
    },
    {
      role: 'user',
      content:
        `Verified Lightbox facts:\n${src.map(factLine).join('\n')}\n\n` +
        (asked.length
          ? `Questions already written on these facts (ask something different):\n${asked.map((q) => `- ${q}`).join('\n')}\n\n`
          : '') +
        `Write ${n} single-best-answer MCQ${n === 1 ? '' : 's'} using ONLY these facts.
- Each question tests one or two facts; the key must be fully supported by them. No outside knowledge.
- 4 or 5 options labelled A to E with one correct answer and plausible distractors. No "all of the above" or "none of the above".
- explanation: why the key is right, citing fact ids in square brackets, then one short clause per wrong option saying why it is wrong.
- fact_ids: the ids the question is based on.
Reply with JSON only, no prose and no code fences, in this shape:
{"mcqs":[{"stem":"...","options":{"A":"...","B":"...","C":"...","D":"..."},"key":"B","explanation":"... [F-M-001]","fact_ids":["F-M-001"]}]}`,
    },
  ];
  let answer = '';
  for await (const d of callModel({
    kind: 'generate',
    userId: uid,
    session: `lightbox-u${uid}-generate`,
    messages,
    stream: true,
    maxTokens: 900 + n * 500,
    temperature: 0.5,
    signal,
  }))
    if (typeof d === 'string') answer += d;
  const { items, rejected } = parseMcqs(answer, new Set(src.map((f) => f.id)));
  const seen = [
    ...(bankStems ??= mcqs.map((m) => stemWords(m.stem))),
    ...(db.prepare("SELECT stem FROM ai_mcqs WHERE status != 'rejected'").all() as { stem: string }[]).map((r) =>
      stemWords(r.stem),
    ),
  ];
  const fresh: GenMcq[] = [];
  for (const q of items)
    if (!isNearDuplicate(q.stem, seen)) {
      fresh.push(q);
      seen.push(stemWords(q.stem));
    }
  const dupes = items.length - fresh.length;
  const keep = fresh.slice(0, n);
  if (!keep.length && dupes)
    throw new AiError(
      409,
      'Every question the AI wrote repeats one already in the bank or the review queue. Try again or pick another topic.',
    );
  if (!keep.length) throw new AiError(502, 'The AI did not return usable questions. Try again.');
  const ins = db.prepare(
    'INSERT INTO ai_mcqs (created_by, topic_slug, fact_ids, stem, options, key, explanation, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const saved = db.transaction(() =>
    keep.map((q) => ({
      id: Number(
        ins.run(
          uid,
          t?.slug ?? null,
          JSON.stringify(q.fact_ids),
          q.stem,
          JSON.stringify(q.options),
          q.key,
          q.explanation,
          now(),
        ).lastInsertRowid,
      ),
      ...q,
    })),
  )();
  notify(
    'admins',
    {
      kind: 'ai-mcq',
      title: `${saved.length} AI MCQ${saved.length === 1 ? '' : 's'} await review`,
      body: t ? `From ${t.title}` : '',
      href: '/admin?tab=ai',
    },
    uid,
  );
  audit(uid, 'ai.generate', `${saved.length} pending${t ? ` · ${t.slug}` : ''}`);
  return {
    items: saved.map((q) => ({ ...q, facts: citeInfo(q.fact_ids) })),
    rejected: rejected + fresh.length - keep.length,
    dupes,
    quota: quota(uid),
  };
}

// ---- approved AI MCQ bank ----
export interface BankMcq {
  id: number;
  stem: string;
  options: Record<string, string>;
  key: string;
  explanation: string;
  topic: { slug: string; title: string; href: string } | null;
  system: string;
  facts: Cite[];
}
export function approvedMcqs(): BankMcq[] {
  const rows = db
    .prepare(
      "SELECT id, topic_slug, fact_ids, stem, options, key, explanation FROM ai_mcqs WHERE status = 'approved' ORDER BY id",
    )
    .all() as {
    id: number;
    topic_slug: string | null;
    fact_ids: string;
    stem: string;
    options: string;
    key: string;
    explanation: string;
  }[];
  return rows.flatMap((r) => {
    let options: Record<string, string>;
    try {
      options = JSON.parse(r.options);
    } catch {
      return [];
    }
    if (!options || typeof options !== 'object' || !(r.key in options)) return [];
    const t = r.topic_slug ? topicBySlug.get(r.topic_slug) : undefined;
    const fs = citeInfo(parseIds(r.fact_ids));
    return [
      {
        id: r.id,
        stem: r.stem,
        options,
        key: r.key,
        explanation: r.explanation,
        topic: t ? { slug: t.slug, title: t.title, href: `/study/${t.system}/${t.slug}` } : null,
        system: t?.system ?? factById.get(fs[0]?.id ?? '')?.system ?? 'other',
        facts: fs,
      },
    ];
  });
}
export const pendingCount = (uid: number) =>
  (db.prepare("SELECT COUNT(*) n FROM ai_mcqs WHERE created_by = ? AND status = 'pending'").get(uid) as { n: number })
    .n;
export const approvedCount = () =>
  (db.prepare("SELECT COUNT(*) n FROM ai_mcqs WHERE status = 'approved'").get() as { n: number }).n;
