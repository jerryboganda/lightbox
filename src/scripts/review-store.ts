// Flashcard reviews waiting to sync, and the last session's cards, kept on this device separately for each member.
import { del, get, set, update } from 'idb-keyval';

export interface Review {
  factId: string;
  rating: number;
  reviewedAt: number;
  clientId: string;
}
type Card = { due: string | Date; [k: string]: unknown };
export interface SavedQueue {
  due: { factId: string; card: Card }[];
  fresh: string[];
  [k: string]: unknown;
}
/** What a session needs to run with no connection: the deck and the server's queue. */
export interface SavedSession<A = unknown> {
  anki: A;
  queue: SavedQueue;
}
export interface KV {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  update<T>(key: string, change: (value: T | undefined) => T): Promise<void>;
  del(key: string): Promise<void>;
}

const SHARED = 'lb-srs-outbox'; // before outboxes were kept per member
const CHUNK = 100;
const LEARN_AHEAD = 15 * 60_000;

export const postReviews = (batch: Review[]) =>
  fetch('/api/srs/review', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(batch),
  });

export function reviewStore(uid: number, kv: KV = { get, set, update, del }, post = postReviews) {
  const outbox = `lb-srs-outbox:${uid}`,
    session = `lb-srs-session:${uid}`;
  const pending = async () => (await kv.get<Review[]>(outbox)) ?? [];
  const adopt = async () => {
    const old = await kv.get<Review[]>(SHARED);
    if (!old) return;
    await kv.update<Review[]>(outbox, (box = []) => [...box, ...old]);
    await kv.del(SHARED);
  };
  const send = async () => {
    await adopt();
    for (;;) {
      const batch = (await pending()).slice(0, CHUNK);
      if (!batch.length) return 0;
      let acked: Set<string>;
      try {
        const r = await post(batch);
        if (!r.ok) break;
        acked = new Set((await r.json()).acked);
      } catch {
        break; // offline
      }
      await kv.update<Review[]>(outbox, (box = []) => box.filter((x) => !acked.has(x.clientId)));
      if (!batch.some((x) => acked.has(x.clientId))) break;
    }
    return (await pending()).length;
  };
  let sending = Promise.resolve(0);
  return {
    pending,
    add: (r: Review) => kv.update<Review[]>(outbox, (box = []) => [...box, r]),
    /** Sends what waits, a chunk at a time, removing only reviews the server acknowledges. Returns how many remain. */
    flush: () => (sending = sending.then(send, send)), // one at a time; each pass sees everything added before it
    save: (s: SavedSession) => kv.set(session, s),
    /** Files a card's new schedule in the saved session, so studying offline does not repeat it early. */
    reviewed: (factId: string, card: Card) =>
      kv.update<SavedSession | undefined>(
        session,
        (s) =>
          s && {
            ...s,
            queue: {
              ...s.queue,
              fresh: s.queue.fresh.filter((id) => id !== factId),
              due: [...s.queue.due.filter((d) => d.factId !== factId), { factId, card }],
            },
          },
      ),
    /** The last saved session, with only the cards due now or within the next 15 minutes. */
    async saved<A>(t = Date.now()) {
      const s = await kv.get<SavedSession<A>>(session);
      return (
        s && {
          ...s,
          queue: { ...s.queue, due: s.queue.due.filter((d) => new Date(d.card.due).getTime() <= t + LEARN_AHEAD) },
        }
      );
    },
    forget: () => kv.del(session),
  };
}
