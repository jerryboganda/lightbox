import { createHash } from 'node:crypto';
import { db, now } from '../db';
import { log } from '../log';
import { factById, mcqById, topicBySlug } from '../../lib/data';
import { aidPrompt, isAidKind } from './aids';
import { AiError, cacheKey, callModel, type Kind, type Msg } from './core';
import { explainPrompt, mistakePrompt } from './explain';

// ---- thumbs up/down on AI answers: one vote per person per answer; 0 clears it ----
export const FEEDBACK_KINDS = ['tutor', 'explain', 'mistake', 'aid', 'coach'] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
const refOk: Record<FeedbackKind, (uid: number, ref: string) => boolean> = {
  tutor: (uid, ref) =>
    /^\d+$/.test(ref) &&
    !!db
      .prepare(
        "SELECT 1 FROM ai_messages m JOIN ai_chats c ON c.id = m.chat_id WHERE m.id = ? AND m.role = 'assistant' AND c.user_id = ?",
      )
      .get(Number(ref), uid),
  explain: (_, ref) => factById.has(ref),
  mistake: (_, ref) => {
    const [q, c] = ref.split(':');
    return !!mcqById.get(q) && Object.hasOwn(mcqById.get(q)!.options, c ?? '');
  },
  aid: (_, ref) => {
    const [s, k] = ref.split(':');
    return topicBySlug.has(s) && isAidKind(k);
  },
  coach: (_, ref) => /^\d+:.{1,150}$/.test(ref),
};
/** Why an answer was marked down; asked after a thumbs-down. */
export const DOWN_REASONS = ['wrong', 'unclear', 'unsourced', 'long', 'other'] as const;
/** At this net score (votes on the current version only) a shared answer is dropped and made again on next open. */
const REGENERATE_AT = -2;
const bodyHash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

export type SharedKind = 'explain' | 'aid' | 'mistake';
/** The prompt behind a shared answer: a fact id, "slug:aid kind" or "qid:chosen option". */
function sharedPrompt(kind: string, ref: string): { messages: Msg[] } | undefined {
  if (kind === 'explain') {
    const f = factById.get(ref);
    return f ? explainPrompt(f) : undefined;
  }
  if (kind === 'aid') {
    const [s, k] = ref.split(':');
    return isAidKind(k) ? aidPrompt(s, k) : undefined;
  }
  if (kind === 'mistake') {
    const [q, c] = ref.split(':');
    return mistakePrompt(q, c ?? '');
  }
}
/** True when the class already has this shared answer. */
export const isShared = (kind: SharedKind, ref: string) => sharedAnswer(kind, ref) !== null;
/** Makes one shared answer for the class as part of an admin's pre-generation job. True when it was kept. */
export async function prewarmOne(uid: number, kind: SharedKind, ref: string) {
  const p = sharedPrompt(kind, ref);
  if (!p) throw new AiError(404, 'Unknown item.');
  const g = callModel({
    kind,
    userId: uid,
    session: 'lightbox-prewarm',
    messages: p.messages,
    stream: true,
    maxTokens: kind === 'explain' ? 1400 : 1600,
    temperature: kind === 'aid' ? 0.3 : 0.2,
    job: true,
  });
  let r = await g.next();
  while (!r.done) r = await g.next();
  return !r.value.cut;
}

/** The cache entry behind a shared answer (explain, aid, mistake) and a hash of its current text. */
function sharedAnswer(kind: string, ref: string): { key: string; hash: string } | null {
  try {
    const p = sharedPrompt(kind, ref);
    if (!p) return null;
    const key = cacheKey(kind as Kind, p.messages);
    const hit = db.prepare('SELECT body FROM ai_cache WHERE key = ?').get(key) as { body: string } | undefined;
    return hit ? { key, hash: bodyHash(hit.body) } : null;
  } catch {
    return null;
  }
}

export function setFeedback(uid: number, kind: unknown, ref: unknown, vote: unknown, reason?: unknown): string | null {
  if (typeof kind !== 'string' || !(FEEDBACK_KINDS as readonly string[]).includes(kind)) return 'Unknown kind.';
  if (typeof ref !== 'string' || !ref || ref.length > 160 || !refOk[kind as FeedbackKind](uid, ref))
    return 'Unknown answer.';
  if (reason !== undefined && reason !== null && !(DOWN_REASONS as readonly unknown[]).includes(reason))
    return 'Unknown reason.';
  if (vote === 0) {
    db.prepare('DELETE FROM ai_feedback WHERE user_id = ? AND kind = ? AND ref = ?').run(uid, kind, ref);
    return null;
  }
  if (vote !== 1 && vote !== -1) return 'Vote must be 1, -1 or 0.';
  const shared = sharedAnswer(kind, ref);
  db.prepare(
    `INSERT INTO ai_feedback (user_id, kind, ref, vote, created_at, reason, answer) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, kind, ref) DO UPDATE SET vote = excluded.vote, created_at = excluded.created_at,
       reason = COALESCE(excluded.reason, CASE WHEN excluded.vote = -1 THEN reason END), answer = excluded.answer`,
  ).run(
    uid,
    kind,
    ref,
    vote,
    now(),
    vote === -1 ? ((reason as string | undefined) ?? null) : null,
    shared?.hash ?? null,
  );
  if (shared) {
    // Votes cast before versions were kept count for the answer that was current then.
    db.prepare('UPDATE ai_feedback SET answer = ? WHERE kind = ? AND ref = ? AND answer IS NULL').run(
      shared.hash,
      kind,
      ref,
    );
    const net = (
      db
        .prepare('SELECT COALESCE(SUM(vote), 0) n FROM ai_feedback WHERE kind = ? AND ref = ? AND answer = ?')
        .get(kind, ref, shared.hash) as { n: number }
    ).n;
    if (net <= REGENERATE_AT) {
      db.prepare('DELETE FROM ai_cache WHERE key = ?').run(shared.key);
      log('info', 'ai', {
        message: `shared ${kind} answer ${ref} dropped at net ${net}; the next reader gets a new one`,
      });
    }
  }
  return null;
}
/** The member's vote on an answer; for a shared answer, only a vote on its current version counts. */
export function myVote(uid: number, kind: FeedbackKind, ref: string) {
  const r = db
    .prepare('SELECT vote, answer FROM ai_feedback WHERE user_id = ? AND kind = ? AND ref = ?')
    .get(uid, kind, ref) as { vote: -1 | 1; answer: string | null } | undefined;
  if (!r) return 0;
  if (r.answer && (kind === 'explain' || kind === 'aid' || kind === 'mistake')) {
    const cur = sharedAnswer(kind, ref);
    if (!cur || cur.hash !== r.answer) return 0;
  }
  return r.vote;
}
