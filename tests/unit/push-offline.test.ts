import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createUser } from '../../src/server/auth';
import { db } from '../../src/server/db';
import { pushCount, pushTo, subscribe } from '../../src/server/push';
import { POST as review } from '../../src/pages/api/srs/review';
import { reviewStore, type KV, type Review } from '../../src/scripts/review-store';
import { facts } from '../../src/lib/data';

// Reminders survive bad weather, flashcards start offline and no review is lost or posted for someone else.
const user = async (name: string) => {
  await createUser(null, name, name, 'member');
  return (db.prepare('SELECT id FROM users WHERE username = ?').get(name) as { id: number }).id;
};

describe('push reminders', () => {
  let uid = 0;
  beforeAll(async () => {
    uid = await user('push-weather');
  });
  beforeEach(() => {
    const jwk = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' });
    const point = [Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')];
    vi.stubEnv('VAPID_PUBLIC_KEY', Buffer.concat(point).toString('base64url'));
    vi.stubEnv('VAPID_PRIVATE_KEY', jwk.d!);
    vi.stubEnv('VAPID_SUBJECT', 'mailto:test@example.com');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('keeps a subscription through outages and drops it only when the service says it is gone', async () => {
    subscribe(uid, { endpoint: 'https://fcm.googleapis.com/fcm/send/weather', keys: { p256dh: 'k', auth: 'a' } });
    for (const answer of [() => Promise.reject(new Error('timeout')), () => new Response('', { status: 500 })]) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => answer()),
      );
      for (let i = 0; i < 10; i++) await pushTo(uid);
    }
    expect(pushCount(uid)).toBe(1);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 410 })),
    );
    await pushTo(uid);
    expect(pushCount(uid)).toBe(0);
  });
});

describe('review sync', () => {
  const memory = (): KV => {
    const m = new Map<string, unknown>();
    return {
      get: async <T>(k: string) => m.get(k) as T | undefined,
      set: async (k, v) => void m.set(k, v),
      update: async <T>(k: string, f: (v: T | undefined) => T) => void m.set(k, f(m.get(k) as T | undefined)),
      del: async (k) => void m.delete(k),
    };
  };
  const r = (id: string): Review => ({ factId: facts[0].id, rating: 3, reviewedAt: Date.now(), clientId: id });
  const ackAll = (except: string[] = []) =>
    vi.fn(async (batch: Review[]) =>
      Response.json({ acked: batch.map((x) => x.clientId).filter((id) => !except.includes(id)) }),
    );

  it('sends in chunks and removes only what the server acknowledges', async () => {
    const post = ackAll(['c-7']);
    const s = reviewStore(1, memory(), post);
    for (let i = 0; i < 150; i++) await s.add(r(`c-${i}`));
    expect(await s.flush()).toBe(1);
    expect(Math.max(...post.mock.calls.map(([b]) => b.length))).toBe(100);
    expect((await s.pending()).map((x) => x.clientId)).toEqual(['c-7']);
  });

  it('keeps each member apart, adopts the old shared outbox once and loses nothing offline', async () => {
    const kv = memory();
    await kv.set('lb-srs-outbox', [r('old')]);
    const offline = vi.fn(async () => Promise.reject(new Error('offline')));
    const mine = reviewStore(1, kv, offline);
    await mine.add(r('mine'));
    expect(await mine.flush()).toBe(2);
    expect(await reviewStore(2, kv, offline).pending()).toEqual([]);
    expect(await kv.get('lb-srs-outbox')).toBeUndefined();
  });

  it('sends a review added while a flush is running', async () => {
    const kv = memory();
    const sent: string[] = [];
    const s = reviewStore(3, kv, async (batch) => {
      if (!sent.length) await s.add(r('late'));
      sent.push(...batch.map((x) => x.clientId));
      return Response.json({ acked: batch.map((x) => x.clientId) });
    });
    await s.add(r('first'));
    expect(await s.flush()).toBe(0);
    expect(sent).toEqual(['first', 'late']);
  });

  it('sends a review added just as a flush finds nothing left', async () => {
    const kv = memory();
    let racing: Promise<number> | undefined;
    const get = async <T>(k: string) => {
      const v = await kv.get<T>(k);
      if (!racing && k === 'lb-srs-outbox:5' && Array.isArray(v) && !v.length) {
        await s.add(r('late'));
        racing = s.flush();
      }
      return v;
    };
    const s = reviewStore(5, { ...kv, get }, ackAll());
    await s.add(r('first'));
    await s.flush();
    await racing;
    expect(await s.pending()).toEqual([]);
  });

  it('keeps the last session for offline study, without cards already reviewed', async () => {
    const s = reviewStore(4, memory(), ackAll());
    const soon = new Date(Date.now() + 5 * 60_000),
      later = new Date(Date.now() + 3 * 86_400_000);
    const card = { due: new Date().toISOString() };
    await s.save({
      anki: [],
      queue: {
        due: [
          { factId: 'a', card },
          { factId: 'b', card },
        ],
        fresh: ['c', 'd'],
      },
    });
    await s.reviewed('a', { due: later });
    await s.reviewed('c', { due: soon });
    const saved = (await s.saved())!;
    expect(saved.queue.due.map((d) => d.factId)).toEqual(['b', 'c']);
    expect(saved.queue.fresh).toEqual(['d']);
    await s.forget();
    expect(await s.saved()).toBeUndefined();
  });

  it('has the server acknowledge what it saved or can never save', async () => {
    const uid = await user('acker');
    const body = [r('good'), { ...r('unknown'), factId: 'F-NOPE-999' }, { ...r('bad-rating'), rating: 9 }];
    const res = await review({
      request: new Request('http://x/api/srs/review', { method: 'POST', body: JSON.stringify(body) }),
      locals: { user: { id: uid } },
    } as never);
    expect(await res.json()).toEqual({ ok: 1, acked: ['good', 'unknown', 'bad-rating'] });
  });
});

describe('service worker pages', () => {
  const origin = 'https://lb.test';
  type Listener = (e: { request: unknown; respondWith: (p: Promise<unknown>) => void }) => void;
  const res = (name: string) => ({ name, ok: true, type: 'basic', redirected: false, clone: () => res(name) });
  async function navigate(path: string, cached: Record<string, string>) {
    const on: Record<string, Listener> = {};
    const find = async (k: string | { url: string }) => {
      const url = typeof k === 'string' ? new URL(k, origin).href : k.url;
      const hit = Object.entries(cached).find(([p]) => origin + p === url);
      return hit && res(hit[1]);
    };
    const caches = { match: find, open: async () => ({ put: async () => {} }) };
    const network = () => new Promise((done) => setTimeout(() => done(res('network')), 6000));
    const self = { addEventListener: (t: string, f: Listener) => (on[t] = f), location: { origin } };
    new Function('self', 'caches', 'fetch', 'location', fs.readFileSync('public/sw.js', 'utf8'))(
      self,
      caches,
      network,
      self.location,
    );
    let answer!: Promise<unknown>;
    on.fetch({ request: { method: 'GET', url: origin + path, mode: 'navigate' }, respondWith: (p) => (answer = p) });
    await vi.advanceTimersByTimeAsync(7000);
    return ((await answer) as { name: string }).name;
  }

  it('waits for a slow network unless a cached copy exists', async () => {
    vi.useFakeTimers();
    try {
      expect(await navigate('/practice', { '/offline': 'offline' })).toBe('network');
      expect(await navigate('/practice', { '/offline': 'offline', '/practice': 'copy' })).toBe('copy');
      expect(await navigate('/practice/cards?limit=10', { '/practice/cards': 'cards' })).toBe('cards');
    } finally {
      vi.useRealTimers();
    }
  });
});
