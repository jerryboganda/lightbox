// Exam answers waiting to be saved, kept on the device until the server has them, so a reload or a dead connection
// loses nothing. One queue per exam for the whole page, so moving between pages never sends an answer twice.
export interface Save {
  item: string;
  choice?: string | null;
  flagged?: boolean;
  ms?: number;
  pos?: number;
  confidence?: 'sure' | 'unsure' | 'guess' | null;
}
export type SaveState = 'saved' | 'saving' | 'offline';
export interface QueueEvents {
  state?: (s: SaveState) => void;
  /** The server has settled the session (time ran out, or it was finished elsewhere). */
  closed?: () => void;
  /** The last question was checked, so the practice quiz finished itself. */
  complete?: () => void;
  /** The server's reply to one save: in a practice quiz it carries the mark and the key. */
  result?: (s: Save, body: any) => void;
}
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
interface Options {
  store?: Store;
  post?: (s: Save) => Promise<Response>;
  retryMs?: number;
}

export function createAnswerQueue(exam: number, o: Options = {}) {
  const key = `lb-answers-${exam}`,
    store = o.store ?? localStorage,
    retryMs = o.retryMs ?? 4000;
  const post =
    o.post ??
    ((s: Save) =>
      fetch(`/api/exams/${exam}/answer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(s),
        keepalive: true,
      }));
  let items: Save[] = [];
  try {
    items = JSON.parse(store.getItem(key) ?? '[]');
  } catch {}
  let events: QueueEvents = {};
  let running: Promise<void> | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const keep = () => {
    try {
      if (items.length) store.setItem(key, JSON.stringify(items));
      else store.removeItem(key);
    } catch {} // storage full or blocked: the queue still lives in memory
  };
  const send = async () => {
    while (items.length) {
      events.state?.('saving');
      let r: Response;
      try {
        r = await post(items[0]);
        // Signed out (401) or the server is down: keep the answer and try again.
        if (r.status >= 500 || r.status === 401) throw new Error(String(r.status));
      } catch {
        events.state?.('offline');
        clearTimeout(retry);
        retry = setTimeout(flush, retryMs);
        return;
      }
      const j = await r.json().catch(() => null);
      if (r.status === 409 && j?.finished) {
        items = [];
        keep();
        events.closed?.();
        return;
      }
      const sent = items.shift()!; // saved, or refused for good (e.g. already checked)
      keep();
      if (j) events.result?.(sent, j);
      if (j?.done) events.complete?.();
    }
    events.state?.('saved');
  };
  const flush = (): Promise<void> => (running ??= send().finally(() => (running = null)));
  return {
    pending: () => items.map((s) => ({ ...s })),
    push(s: Save) {
      items.push({ ...s });
      keep();
      return flush();
    },
    flush,
    on(e: QueueEvents) {
      events = e;
    },
  };
}

const queues = new Map<number, ReturnType<typeof createAnswerQueue>>();
export function answerQueue(exam: number) {
  let q = queues.get(exam);
  if (!q) queues.set(exam, (q = createAnswerQueue(exam)));
  return q;
}
