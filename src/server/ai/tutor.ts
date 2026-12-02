import { db, now } from '../db';
import { dayKey, daysUntil } from '../../lib/time';
import { text } from '../../lib/text';
import { factById, facts, topicBySlug, type Fact } from '../../lib/data';
import { type Checks, type Grounded } from '../../lib/grounding';
import { getGoals, weakOnly } from '../analytics';
import { getProfile } from '../profile';
import { dueMistakes } from '../mistakes';
import { LIMITS } from '../personal';
import { AI, AiError, callModel, type Chunk, type Cite, type Msg, type Quota } from './core';
import { ID_RE, RULES, citeIds, citeInfo, factLine, judge, outcome, retrieveRelevant, topicFacts } from './grounding';

// ---- tutor chats ----
export const CHAT = { title: 80, text: 2000, chats: 200, messages: 200 };
export interface Chat {
  id: number;
  title: string;
  context: string | null;
  createdAt: number;
  updatedAt: number;
}
export interface ChatMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  cites: Cite[];
  at: number;
  grounded?: Grounded;
  vote?: -1 | 1;
}
const CHAT_COLS = 'id, title, context, created_at createdAt, updated_at updatedAt';
export const listChats = (uid: number) =>
  db
    .prepare(
      `SELECT ${CHAT_COLS} FROM ai_chats WHERE user_id = ? ORDER BY updated_at DESC, id DESC LIMIT ${CHAT.chats}`,
    )
    .all(uid) as Chat[];
export const getChat = (uid: number, id: number) =>
  db.prepare(`SELECT ${CHAT_COLS} FROM ai_chats WHERE id = ? AND user_id = ?`).get(id, uid) as Chat | undefined;
export const chatTopic = (c: Pick<Chat, 'context'>) =>
  c.context?.startsWith('topic:') ? topicBySlug.get(c.context.slice(6)) : undefined;

export function createChat(uid: number, title: unknown, topic: unknown) {
  const t =
    topic === undefined || topic === null || topic === ''
      ? null
      : typeof topic === 'string'
        ? topicBySlug.get(topic)
        : undefined;
  if (t === undefined) return { error: 'Unknown topic.' } as const;
  const name =
    title === undefined || title === ''
      ? (t?.title ?? 'New chat')
      : text(typeof title === 'string' ? title.trim().slice(0, CHAT.title) : title, CHAT.title);
  if (!name) return { error: 'Chat titles can be up to 80 characters.' } as const;
  if ((db.prepare('SELECT COUNT(*) n FROM ai_chats WHERE user_id = ?').get(uid) as { n: number }).n >= CHAT.chats)
    return { error: 'You have 200 chats. Delete some old ones first.' } as const;
  const ts = now();
  return {
    id: Number(
      db
        .prepare('INSERT INTO ai_chats (user_id, title, context, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(uid, name, t ? `topic:${t.slug}` : null, ts, ts).lastInsertRowid,
    ),
  } as const;
}
export function renameChat(uid: number, id: number, title: unknown) {
  const name = text(title, CHAT.title);
  return (
    !!name && db.prepare('UPDATE ai_chats SET title = ? WHERE id = ? AND user_id = ?').run(name, id, uid).changes > 0
  );
}
export const deleteChat = (uid: number, id: number) =>
  db.prepare('DELETE FROM ai_chats WHERE id = ? AND user_id = ?').run(id, uid).changes > 0;
export const parseIds = (s: string) => {
  try {
    const a = JSON.parse(s);
    return Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};
export function chatMessages(uid: number, id: number): ChatMessage[] | null {
  if (!getChat(uid, id)) return null;
  return (
    db
      .prepare(
        `SELECT m.id, m.role, m.content, m.cites, m.created_at at, f.vote FROM ai_messages m
      LEFT JOIN ai_feedback f ON f.user_id = ? AND f.kind = 'tutor' AND f.ref = CAST(m.id AS TEXT)
      WHERE m.chat_id = ? ORDER BY m.id`,
      )
      .all(uid, id) as {
      id: number;
      role: 'user' | 'assistant';
      content: string;
      cites: string;
      at: number;
      vote: -1 | 1 | null;
    }[]
  ).map(({ vote, ...m }) => {
    const ids = parseIds(m.cites);
    if (m.role !== 'assistant') return { ...m, cites: citeInfo(ids) };
    const j = judge(m.content, ids.map((id) => factById.get(id)!).filter(Boolean));
    return { ...m, ...j, ...(vote ? { vote } : {}) };
  });
}

/** A few lines about the student for the tutor's prompt, from data already on the server (no extra request). */
function learnerCard(uid: number) {
  const g = getGoals(uid),
    days = daysUntil(g.examDate);
  const weak = weakOnly(uid)
    .slice(0, 4)
    .map((w) => w.title);
  const forgets = [
    ...new Set(
      (
        db
          .prepare(
            "SELECT fact_id FROM srs_cards WHERE user_id = ? AND json_extract(card, '$.lapses') >= 4 ORDER BY json_extract(card, '$.lapses') DESC LIMIT 6",
          )
          .all(uid) as { fact_id: string }[]
      ).flatMap((r) => (factById.get(r.fact_id)?.topics ?? []).map((s) => topicBySlug.get(s)?.title ?? '')),
    ),
  ]
    .filter(Boolean)
    .slice(0, 3);
  const due = (
    db.prepare('SELECT COUNT(*) n FROM srs_cards WHERE user_id = ? AND due <= ?').get(uid, now()) as {
      n: number;
    }
  ).n;
  const parts = [
    days !== null && days >= 0 ? `exam in ${days} days` : 'no exam date set',
    `studies about ${getProfile(uid).minutes} minutes a day`,
    weak.length ? `weak topics: ${weak.join('; ')}` : '',
    forgets.length ? `keeps forgetting cards on ${forgets.join('; ')}` : '',
    `${due} cards and ${dueMistakes(uid).length} past mistakes due`,
  ].filter(Boolean);
  return `\nAbout the student (pitch the answer to them; do not repeat this back): ${parts.join('; ')}.`;
}

// A short question, or one that starts like a follow-up, keeps the facts the last answer cited in view.
const FOLLOW_UP =
  /^(and|but|so|then|also|why|how|what about|what if|what else|and if|is it|is that|does it|does that|it|this|that|they|these|those|more|explain|elaborate|example|give|tell me more)\b/i;

/** Streams the tutor's answer to a new question, or answers the last question again (`retry`). Saves both turns; a stopped answer keeps what was shown. */
export async function* tutorReply(
  uid: number,
  chatId: number,
  input: { text?: unknown; retry?: unknown },
  signal?: AbortSignal,
): AsyncGenerator<
  Chunk,
  { id: number; cites: Cite[]; quota: Quota; grounded: Grounded; checks: Checks; cut?: boolean }
> {
  const chat = getChat(uid, chatId);
  if (!chat) throw new AiError(404, 'Chat not found.');
  // The question is saved before any AI check, so { retry: true } can always answer it later (after a cap, outage or stop).
  const last = db.prepare('SELECT id, role FROM ai_messages WHERE chat_id = ? ORDER BY id DESC LIMIT 1').get(chatId) as
    { id: number; role: string } | undefined;
  let stale = 0; // a retried answer is replaced only once a new one is saved, so a cap or outage cannot lose it
  if (input.retry === true) {
    if (!last) throw new AiError(400, 'There is nothing to answer yet.');
    if (last.role === 'assistant') stale = last.id;
  } else {
    const q = text(input.text, CHAT.text);
    if (!q) throw new AiError(400, `Write a question of up to ${CHAT.text} characters.`);
    if (
      (db.prepare('SELECT COUNT(*) n FROM ai_messages WHERE chat_id = ?').get(chatId) as { n: number }).n >=
      CHAT.messages
    )
      throw new AiError(400, 'This chat is full. Start a new one.');
    db.prepare("INSERT INTO ai_messages (chat_id, role, content, created_at) VALUES (?, 'user', ?, ?)").run(
      chatId,
      q,
      now(),
    );
  }
  const turns = (
    db
      .prepare('SELECT role, content FROM ai_messages WHERE chat_id = ? AND id != ? ORDER BY id DESC LIMIT ?')
      .all(chatId, stale, AI.history + 1) as Msg[]
  ).reverse();
  const question = turns.pop();
  if (question?.role !== 'user') throw new AiError(400, 'There is nothing to answer yet.');
  const topic = chatTopic(chat);
  const prev = [...turns].reverse().find((m) => m.role === 'user')?.content ?? '';
  // Fact ids named in the question (the "Ask AI" button on a highlight adds them) are pinned first, with their source page.
  const pinned = [...new Set(question.content.match(ID_RE) ?? [])]
    .map((id) => factById.get(id))
    .filter((f): f is Fact => !!f)
    .slice(0, 3);
  const pool = new Map<string, Fact>();
  for (const f of pinned) pool.set(f.id, f);
  for (const f of pinned)
    for (const x of facts) if (x.file === f.file && x.unit === f.unit && pool.size < 8) pool.set(x.id, x);
  const ask = question.content.trim();
  // What the last answer cited stays in view: a few facts always, more for a short or follow-up question.
  const before = db
    .prepare(
      "SELECT cites FROM ai_messages WHERE chat_id = ? AND role = 'assistant' AND id != ? ORDER BY id DESC LIMIT 1",
    )
    .get(chatId, stale) as { cites: string | null } | undefined;
  for (const id of parseIds(before?.cites ?? '[]').slice(0, ask.length < 60 || FOLLOW_UP.test(ask) ? 6 : 3)) {
    const f = factById.get(id);
    if (f && pool.size < 12) pool.set(f.id, f);
  }
  for (const f of topic ? topicFacts(topic).slice(0, 10) : []) if (pool.size < 18) pool.set(f.id, f);
  // The question and the one before it, searched together; only the facts that really match go in.
  for (const f of retrieveRelevant(`${question.content} ${prev}`)) if (pool.size < 22) pool.set(f.id, f);
  const line = (f: Fact) =>
    factLine(f) +
    (pinned.includes(f)
      ? `\n  Source: ${f.file} p${f.unit}${f.sources.length ? `; ${f.sources.join('; ')}` : ''}`
      : '');
  const messages: Msg[] = [
    {
      role: 'system',
      content:
        RULES +
        learnerCard(uid) +
        (topic ? `\nThis chat is about the Lightbox topic "${topic.title}".` : '') +
        (pinned.length
          ? `\nThe student selected ${pinned.map((f) => `[${f.id}]`).join(', ')} in their notes: answer about that passage first and use the other facts only as support.`
          : ''),
    },
    ...turns,
    {
      role: 'user',
      content: `Lightbox facts for this question:\n${[...pool.values()].map(line).join('\n') || '(none found)'}\n\nQuestion: ${question.content}`,
    },
  ];
  const save = (body: string) => {
    const ids = citeIds(body, pool.keys());
    if (stale) db.prepare('DELETE FROM ai_messages WHERE id = ?').run(stale);
    db.prepare('UPDATE ai_chats SET updated_at = ? WHERE id = ?').run(now(), chatId);
    return {
      id: Number(
        db
          .prepare(
            "INSERT INTO ai_messages (chat_id, role, content, cites, created_at) VALUES (?, 'assistant', ?, ?, ?)",
          )
          .run(chatId, body, JSON.stringify(ids), now()).lastInsertRowid,
      ),
      cites: citeInfo(ids),
    };
  };
  const it = callModel({
    kind: 'tutor',
    userId: uid,
    session: `lightbox-u${uid}-c${chatId}`,
    messages,
    stream: true,
    maxTokens: 2600,
    temperature: 0.3,
    signal,
  });
  let answer = '',
    saved = false;
  try {
    let r = await it.next();
    while (!r.done) {
      if (typeof r.value === 'string') answer += r.value;
      yield r.value;
      r = await it.next();
    }
    saved = true;
    // A cut-off answer is saved like a stopped one, so it reads as incomplete after a reload too.
    const s = save(r.value.cut ? `${answer.trimEnd()} …` : answer);
    return { ...outcome(r.value), ...judge(answer, [...pool.values()], r.value.event), ...s };
  } finally {
    await it.return(undefined as never); // frees the gateway slot if the student pressed stop
    if (!saved && answer.trim()) save(`${answer.trimEnd()} …`);
  }
}

/**
 * "Save to my notes": appends a tutor answer, labelled as unverified AI, to the member's note on the chat's topic, or
 * on the first fact it cited. Returns where it went, or an error.
 */
export function saveAnswerToNotes(
  uid: number,
  messageId: number,
): { type: 'topic' | 'fact'; id: string; href: string } | { error: string } {
  const m = db
    .prepare(
      "SELECT m.content, m.cites, c.context FROM ai_messages m JOIN ai_chats c ON c.id = m.chat_id WHERE m.id = ? AND m.role = 'assistant' AND c.user_id = ?",
    )
    .get(messageId, uid) as { content: string; cites: string | null; context: string | null } | undefined;
  if (!m) return { error: 'Answer not found.' };
  const topic = m.context?.startsWith('topic:') ? topicBySlug.get(m.context.slice(6)) : undefined;
  const fact = topic
    ? undefined
    : parseIds(m.cites ?? '[]')
        .map((id) => factById.get(id))
        .find(Boolean);
  const target = topic
    ? { type: 'topic' as const, id: topic.slug, href: `/study/${topic.system}/${topic.slug}` }
    : fact
      ? { type: 'fact' as const, id: fact.id, href: `/facts/${fact.id}` }
      : null;
  if (!target) return { error: 'This answer is not about a topic or a cited fact, so copy it instead.' };
  const old = (
    db
      .prepare('SELECT body FROM notes WHERE user_id = ? AND item_type = ? AND item_id = ?')
      .get(uid, target.type, target.id) as { body: string } | undefined
  )?.body;
  const add = `AI tutor (not verified), ${dayKey(now())}:\n${m.content.replace(/\*\*/g, '').trim()}`;
  const body = old ? `${old.trimEnd()}\n\n${add}` : add;
  if (body.length > LIMITS.note)
    return { error: `Your note there is full (${LIMITS.note} characters). Make room first.` };
  const t = now();
  db.prepare(
    `INSERT INTO notes (user_id, item_type, item_id, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, item_type, item_id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at`,
  ).run(uid, target.type, target.id, body, t, t);
  return target;
}
