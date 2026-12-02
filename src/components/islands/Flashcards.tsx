import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useMotionValue, useTransform } from 'motion/react';
import { createEmptyCard, default_w, fsrs, Rating, type Card as FCard, type FSRS, type Grade } from 'ts-fsrs';
import {
  ArrowLeft,
  ArrowRight,
  CloudOff,
  Clock,
  ExternalLink,
  Flag,
  MessageCircleQuestionMark,
  PenLine,
  RotateCcw,
  Sparkles,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import '../../scripts/marks';
import { reviewStore } from '../../scripts/review-store';
import { keepPage } from '../../scripts/offline';
import { fetchJson } from '../../lib/fetch-json';
import { toast } from '../../scripts/toast';
import NextStep from './NextStep';
import LoadError from './LoadError';
import { safePath } from '../../lib/safe-path';
import { calm } from './calm';

type Anki = {
  factId: string;
  front: string;
  back: string;
  sourceFile: string;
  page: number;
  evidence: string;
  own?: { factId: string | null; path: string | null };
};
type Item = { factId: string; card: FCard; isNew: boolean; topic?: string; again?: string };
/** A rating given this session, so Back can take it back. */
type Rated = { item: Item; clientId: string; rating: Grade };
// The server sends the student's fitted timing (FSRS w[0..3]) so previews match what it will schedule.
const makeScheduler = (r = 0.9, w4?: number[]) =>
  fsrs({ request_retention: r, enable_fuzz: false, ...(w4?.length === 4 && { w: [...w4, ...default_w.slice(4)] }) });
const RATINGS: [Grade, string, string, string][] = [
  [Rating.Again, 'Again', '1', 'bad'],
  [Rating.Hard, 'Hard', '2', 'signal'],
  [Rating.Good, 'Good', '3', 'accent'],
  [Rating.Easy, 'Easy', '4', 'ok'],
];
const revive = (c: any): FCard => ({
  ...c,
  due: new Date(c.due),
  last_review: c.last_review ? new Date(c.last_review) : undefined,
});
const fmt = (ms: number) => {
  const m = ms / 60000;
  if (m < 60) return `${Math.max(1, Math.round(m))}m`;
  const h = m / 60;
  if (h < 24) return `${Math.round(h)}h`;
  const d = h / 24;
  if (d < 30) return `${Math.round(d)}d`;
  const mo = d / 30;
  return mo < 12 ? `${Math.round(mo)}mo` : `${(mo / 12).toFixed(1)}y`;
};

function Flashcards({ uid }: { uid: number }) {
  const [store] = useState(() => reviewStore(uid));
  const [failed, setFailed] = useState(false);
  const [offline, setOffline] = useState(false);
  const [deck, setDeck] = useState<Map<string, Anki>>(new Map());
  const [queue, setQueue] = useState<Item[] | null>(null);
  const [flipped, setFlipped] = useState(false);
  const [done, setDone] = useState({ n: 0, again: 0 });
  const [pending, setPending] = useState(0);
  const [focus, setFocus] = useState<string | null>(null);
  const [remainingNew, setRemainingNew] = useState(0);
  const [leech, setLeech] = useState(4);
  const [pace, setPace] = useState<{ status: string; message: string } | null>(null);
  const [back, setBack] = useState<string | null>(null);
  const scheduler = useRef<FSRS>(makeScheduler());
  const x = useMotionValue(0);
  const tilt = useTransform(x, [-200, 200], [-8, 8]);
  const tint = useTransform(
    x,
    [-140, 0, 140],
    [
      'color-mix(in oklab, var(--bad) 22%, var(--panel))',
      'var(--panel)',
      'color-mix(in oklab, var(--ok) 22%, var(--panel))',
    ],
  );
  const startedAt = useRef(Date.now());
  const rated = useRef<Rated[]>([]);
  const [canBack, setCanBack] = useState(false);
  // Memory hooks for leech cards, from the class's shared AI explanation (read from the cache, never a request).
  const [hooks, setHooks] = useState<Record<string, string | null>>({});

  const load = useCallback(async () => {
    setQueue(null);
    setFailed(false);
    await store.flush().catch(() => {});
    const p = new URLSearchParams(location.search);
    const qs = new URLSearchParams();
    for (const k of ['topic', 'sys', 'col']) {
      const v = p.get(k);
      if (v) qs.set(k, v);
    }
    // Online, the session is saved on this device; with no connection the saved one is used.
    let a: Anki[], q: any;
    try {
      [a, q] = await Promise.all([
        fetchJson<Anki[]>('/api/data/anki'),
        fetchJson<any>('/api/srs/queue' + (String(qs) ? '?' + qs : '')),
      ]);
      store.save({ anki: a, queue: q }).catch(() => {});
      keepPage('/practice/cards').catch(() => {});
      setOffline(false);
    } catch {
      const saved = await store.saved<Anki[]>().catch(() => undefined);
      if (!saved) {
        setFailed(true);
        return;
      }
      ({ anki: a, queue: q } = saved);
      setOffline(true);
    }
    const d = new Map<string, Anki>(a.map((c: Anki) => [c.factId, c]));
    // The user's own cards ('U<id>') travel with the queue.
    for (const [id, c] of Object.entries(
      (q.custom ?? {}) as Record<string, { front: string; back: string; factId: string | null; path: string | null }>,
    ))
      d.set(id, {
        factId: id,
        front: c.front,
        back: c.back,
        sourceFile: '',
        page: 0,
        evidence: '',
        own: { factId: c.factId, path: c.path },
      });
    setDeck(d);
    setRemainingNew(q.remainingNew);
    // Previews and in-session repeats follow the same desired retention as the server.
    if (typeof q.retention === 'number') scheduler.current = makeScheduler(q.retention, q.memory);
    if (typeof q.leech === 'number') setLeech(q.leech);
    setPace(q.pace ?? null);
    const b = p.get('back');
    setBack(safePath(b));
    const f = p.get('focus');
    setFocus(f && d.has(f) ? f : null);
    // Planner sessions: ?only=due|new and ?limit=N keep a session to the size the plan promised.
    const only = p.get('only'),
      limit = Math.max(0, Math.min(500, Number(p.get('limit')) || 0));
    let items: Item[] = [
      ...(only === 'new'
        ? []
        : q.due.map((x: any) => ({ factId: x.factId, card: revive(x.card), isNew: false, topic: x.topic }))),
      ...(only === 'due'
        ? []
        : q.fresh.map((id: string) => ({ factId: id, card: createEmptyCard(new Date()), isNew: true }))),
    ].filter((it) => d.has(it.factId));
    if (limit) items = items.slice(0, limit);
    if (f && d.has(f)) {
      const k = items.findIndex((it) => it.factId === f);
      if (k > 0) items.unshift(items.splice(k, 1)[0]);
      else if (k < 0) items.unshift({ factId: f, card: createEmptyCard(new Date()), isNew: true });
    }
    setQueue(items);
    setPending((await store.pending()).length);
  }, [store]);

  useEffect(() => {
    load();
    const on = () => store.flush().then(setPending);
    window.addEventListener('online', on);
    return () => window.removeEventListener('online', on);
  }, [load, store]);

  const cur = queue?.[0];
  const info = cur && deck.get(cur.factId);
  // When the card on screen first showed: its time counts as study time.
  const shownAt = useRef(Date.now());
  useEffect(() => {
    shownAt.current = Date.now();
  }, [cur]);
  const leechId = cur && !cur.isNew && cur.card.lapses >= leech ? cur.factId : null;
  useEffect(() => {
    if (!leechId || leechId in hooks || leechId.startsWith('U')) return;
    fetch(`/api/ai/hook?fact=${encodeURIComponent(leechId)}`)
      .then((r) => (r.ok ? r.json() : { hook: null }))
      .then((j) => setHooks((h) => ({ ...h, [leechId]: j.hook ?? null })))
      .catch(() => {});
  }, [leechId, hooks]);

  // Read aloud: when on, each card's question is spoken, then its answer once shown.
  const [canSpeak, setCanSpeak] = useState(false);
  const [aloud, setAloud] = useState(false);
  useEffect(() => {
    if (!('speechSynthesis' in window)) return;
    setCanSpeak(true);
    setAloud(localStorage.getItem('lb-aloud') === '1');
    return () => speechSynthesis.cancel();
  }, []);
  const say = info ? (flipped ? info.back : info.front) : '';
  useEffect(() => {
    if (!aloud || !say) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(say);
    u.lang = 'en-GB';
    speechSynthesis.speak(u);
  }, [aloud, say, done.n]);
  const toggleAloud = () => {
    const on = !aloud;
    setAloud(on);
    localStorage.setItem('lb-aloud', on ? '1' : '0');
    if (!on) speechSynthesis.cancel();
  };
  const preview = useMemo(() => {
    if (!cur) return null;
    const now = new Date(),
      log = scheduler.current.repeat(cur.card, now);
    return Object.fromEntries(RATINGS.map(([g]) => [g, fmt(log[g].card.due.getTime() - now.getTime())]));
  }, [cur]);

  const rate = useCallback(
    async (g: Grade) => {
      if (!cur || !flipped) return;
      const now = new Date();
      const next = scheduler.current.next(cur.card, now, g).card;
      const clientId = crypto.randomUUID();
      await store.add({
        factId: cur.factId,
        rating: g,
        reviewedAt: now.getTime(),
        clientId,
        ms: now.getTime() - shownAt.current,
      });
      rated.current.push({ item: cur, clientId, rating: g });
      setCanBack(true);
      store.reviewed(cur.factId, { ...next }).catch(() => {});
      navigator.vibrate?.(8);
      setDone((d) => ({ n: d.n + 1, again: d.again + (g === Rating.Again ? 1 : 0) }));
      setFlipped(false);
      x.set(0);
      // Cards due again within this session go back in the queue.
      setQueue((q) => {
        const rest = q!.slice(1);
        if (next.due.getTime() - now.getTime() < 15 * 60_000)
          rest.splice(Math.min(rest.length, g === Rating.Again ? 3 : 6), 0, {
            ...cur,
            card: next,
            isNew: false,
            again: clientId,
          });
        return rest;
      });
      store.flush().then(setPending);
    },
    [cur, flipped, x, store],
  );

  // Back: the last card returns, answer showing, and its rating is taken back so it can be rated again.
  const goBack = useCallback(() => {
    const last = rated.current.pop();
    setCanBack(rated.current.length > 0);
    if (!last) return;
    store.undo(last.clientId).then(() => store.pending().then((p) => setPending(p.length)));
    store.reviewed(last.item.factId, { ...last.item.card }).catch(() => {});
    setDone((d) => ({ n: Math.max(0, d.n - 1), again: d.again - (last.rating === Rating.Again ? 1 : 0) }));
    setQueue((q) => [last.item, ...(q ?? []).filter((it) => it.again !== last.clientId)]);
    x.set(0);
    setFlipped(true);
  }, [store, x]);
  // Not now: the card waits until tomorrow (due cards keep their schedule). Undo brings it straight back.
  const notNow = useCallback(async () => {
    if (!cur) return;
    const item = cur,
      body = JSON.stringify({ factId: item.factId }),
      headers = { 'content-type': 'application/json' };
    const ok = await fetch('/api/srs/snooze', { method: 'POST', headers, body })
      .then((r) => r.ok)
      .catch(() => false);
    if (!ok) return toast('Could not move this card to tomorrow. Check your connection.', 'bad');
    setQueue((q) => (q ?? []).filter((it) => it.factId !== item.factId));
    x.set(0);
    setFlipped(false);
    toast('Moved to tomorrow', 'ok', {
      label: 'Undo',
      run: () => {
        fetch('/api/srs/snooze', { method: 'DELETE', headers, body }).catch(() => {});
        setQueue((q) => [item, ...(q ?? [])]);
      },
    });
  }, [cur, x]);
  // Skip: the card waits at the end of this session, unrated.
  const skip = useCallback(() => {
    setQueue((q) => (q && q.length > 1 ? [...q.slice(1), q[0]] : q));
    x.set(0);
    setFlipped(false);
  }, [x]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      // Buttons and links keep their own Enter/Space; the card face (role=button) and the page body drive the session.
      // With no card left, Enter belongs to the end screen (the next step of today's plan).
      if (
        !cur ||
        /input|textarea|select/i.test(t.tagName) ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        t.closest?.('[role="dialog"], dialog')
      )
        return;
      if ((e.key === ' ' || e.key === 'Enter') && !t.closest?.('button, a')) {
        e.preventDefault();
        if (!flipped) setFlipped(true);
        else rate(Rating.Good);
      }
      const r = RATINGS.find(([, , k]) => k === e.key);
      if (r && flipped) rate(r[0]);
      else if (e.key === 'ArrowLeft' || e.key.toLowerCase() === 'z') goBack();
      else if (e.key === 'ArrowRight' || e.key.toLowerCase() === 's') skip();
      else if (e.key.toLowerCase() === 'n') notNow();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cur, flipped, rate, goBack, skip, notNow]);

  if (failed) return <LoadError what="your flashcards" onRetry={load} />;

  const offlineNote = offline && (
    <p className="flex items-center gap-1.5 text-xs text-signal" role="status">
      <CloudOff size={14} aria-hidden="true" />
      Offline: these are the cards saved on this device. Reviews sync when you reconnect.
    </p>
  );

  if (!queue)
    return (
      <div className="mx-auto max-w-2xl space-y-4">
        <div className="skeleton h-6 w-40" />
        <div className="skeleton h-80" />
      </div>
    );

  if (!cur) {
    const mins = Math.max(1, Math.round((Date.now() - startedAt.current) / 60000));
    return (
      <motion.div
        initial={{ opacity: 0, scale: 0.98 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
        className="panel mx-auto grid max-w-xl place-items-center gap-3 px-6 py-14 text-center"
      >
        <svg width="64" height="64" viewBox="0 0 64 64" aria-hidden="true">
          <circle cx="32" cy="32" r="28" fill="none" stroke="var(--line)" strokeWidth="4" />
          <motion.path
            d="M20 33l8 8 16-17"
            fill="none"
            stroke="var(--accent)"
            strokeWidth="4.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            initial={{ pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 0.6, delay: 0.15, ease: [0.16, 1, 0.3, 1] }}
          />
        </svg>
        <h2 className="text-xl font-medium">{done.n ? 'Session complete' : 'Nothing due right now'}</h2>
        {offlineNote}
        <p className="max-w-sm text-sm text-muted">
          {done.n ? (
            <>
              You reviewed <span className="num text-ink">{done.n}</span> cards in about {mins} min
              {done.again ? (
                <>
                  , and <span className="num">{done.again}</span> will come back sooner
                </>
              ) : (
                ''
              )}
              .
            </>
          ) : (
            <>
              New cards unlock tomorrow ({remainingNew} left to learn). Due reviews appear here when their interval
              ends.
            </>
          )}
        </p>
        {pace && pace.status !== 'none' && (
          <p className={`max-w-sm text-xs ${pace.status === 'behind' ? 'text-signal' : 'text-faint'}`}>
            {pace.message}
          </p>
        )}
        {pending > 0 && (
          <p className="flex items-center gap-1.5 text-xs text-signal">
            <CloudOff size={14} />
            {pending} reviews will sync when you're back online.
          </p>
        )}
        <div className="mt-2 flex gap-2">
          {back ? (
            <a href={back} className="btn btn-primary">
              <ArrowLeft size={15} />
              Back to Fix-it
            </a>
          ) : (
            <a href="/practice/mcq" className="btn">
              Practise MCQs
            </a>
          )}
          {canBack && (
            <button className="btn btn-ghost" onClick={goBack} title="Back to the last card and take back its rating">
              <ArrowLeft size={15} />
              Back
            </button>
          )}
          <button className="btn btn-ghost" onClick={load}>
            <RotateCcw size={15} />
            Check again
          </button>
        </div>
        <NextStep className="mt-3 w-full max-w-md" />
      </motion.div>
    );
  }

  const total = done.n + queue.length;
  const isLeech = !cur.isNew && cur.card.lapses >= leech;
  const hook = isLeech ? hooks[cur.factId] : undefined;
  return (
    <div className="mx-auto max-w-2xl">
      {offlineNote && <div className="mb-3">{offlineNote}</div>}
      <div className="flex items-center gap-3 text-sm text-muted">
        <span className="num">
          <span className="text-ink">{done.n}</span> / {total}
        </span>
        <div className="h-1 flex-1 overflow-hidden rounded-full bg-sunk">
          <motion.div
            className="h-full rounded-full bg-accent"
            animate={{ width: `${(done.n / total) * 100}%` }}
            transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
          />
        </div>
        {info?.own && <span className="badge s-edition">your card</span>}
        {cur.isNew ? <span className="badge s-agreed">new</span> : <span className="badge s-neutral">review</span>}
        {isLeech && (
          <span
            className="badge s-disputed inline-flex items-center gap-1"
            title={`Forgotten ${cur.card.lapses} times. It is now on your weak spots.`}
          >
            <Zap size={11} aria-hidden="true" />
            leech
          </span>
        )}
        {/* Keyed per card: a fresh node gets painted by the marks script instead of keeping the last card's state. */}
        <button
          key={cur.factId}
          type="button"
          className="btn btn-sm btn-ghost mk !h-7 !px-1.5"
          data-mark="weak"
          data-type={info?.own ? 'card' : 'fact'}
          data-id={cur.factId}
          aria-pressed="false"
          aria-label={`Mark ${cur.factId} as a weak spot`}
          title="Mark as a weak spot"
        >
          <Flag size={15} aria-hidden="true" />
        </button>
        {canSpeak && (
          <button
            type="button"
            className="btn btn-sm btn-ghost !h-7 !px-1.5"
            aria-pressed={aloud}
            onClick={toggleAloud}
            aria-label={aloud ? 'Stop reading cards aloud' : 'Read cards aloud'}
            title={aloud ? 'Stop reading aloud' : 'Read aloud'}
          >
            {aloud ? (
              <Volume2 size={15} className="text-accent" aria-hidden="true" />
            ) : (
              <VolumeX size={15} aria-hidden="true" />
            )}
          </button>
        )}
        {pending > 0 && (
          <span className="flex items-center gap-1 text-xs text-signal" title="Saved on this device; will sync">
            <CloudOff size={13} />
            {pending}
          </span>
        )}
      </div>
      {focus === cur.factId && (
        <p className="mt-3 flex items-center gap-1.5 text-xs text-accent">
          <Sparkles size={13} />
          Opened from a topic note
        </p>
      )}
      {isLeech && flipped && hook && (
        <p className="mt-3 rounded-lg border border-line px-3 py-2 text-sm">
          <span className="badge s-edition mr-2">AI memory hook</span>
          {hook}
        </p>
      )}
      {isLeech && flipped && (
        <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
          <span>Keeps slipping. Rebuild it from the source rather than drilling harder:</span>
          <a
            href={`/facts/${info?.own?.factId ?? cur.factId}`}
            className="inline-flex items-center gap-1 text-accent hover:underline"
          >
            <ExternalLink size={12} aria-hidden="true" />
            Open the fact
          </a>
          {cur.topic && (
            <a
              href={`/tutor?topic=${encodeURIComponent(cur.topic)}`}
              className="inline-flex items-center gap-1 text-accent hover:underline"
            >
              <MessageCircleQuestionMark size={12} aria-hidden="true" />
              Ask the tutor
            </a>
          )}
          {cur.topic && (
            <a
              href={`/fix/${encodeURIComponent(cur.topic)}`}
              className="inline-flex items-center gap-1 text-accent hover:underline"
            >
              <Zap size={12} aria-hidden="true" />
              Fix this topic
            </a>
          )}
        </p>
      )}

      <div className="relative mt-5" style={{ perspective: 1400 }}>
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.div
            key={cur.factId + done.n}
            initial={{ opacity: 0, y: 18, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{
              opacity: 0,
              x: x.get() > 60 ? 300 : x.get() < -60 ? -300 : 0,
              y: -10,
              transition: { duration: 0.2 },
            }}
            transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1] }}
            drag={flipped ? 'x' : false}
            dragSnapToOrigin
            style={{ x, rotate: tilt }}
            onDragEnd={(_, i) => {
              if (i.offset.x > 110) rate(Rating.Good);
              else if (i.offset.x < -110) rate(Rating.Again);
            }}
          >
            <motion.div
              className="flip"
              animate={{ rotateY: flipped ? 180 : 0 }}
              transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
              onClick={() => !flipped && setFlipped(true)}
              role="button"
              tabIndex={0}
              aria-label={flipped ? 'Answer shown' : 'Show answer'}
            >
              <motion.div className="face panel" style={{ background: tint }}>
                <span className="text-xs text-faint">Question</span>
                <p className="mt-3 text-[1.2rem] leading-relaxed sm:text-[1.35rem]">{info!.front}</p>
                <span className="mt-auto pt-6 text-xs text-faint">
                  Tap, or press <span className="kbd">Space</span>, to show the answer
                </span>
              </motion.div>
              <motion.div className="face back panel" style={{ background: tint }}>
                <span className="text-xs text-faint">Answer</span>
                <p className="mt-3 text-[1.1rem] leading-relaxed">{info!.back}</p>
                {info!.own ? (
                  <div className="mt-auto flex flex-wrap items-center gap-2 pt-6 text-xs text-faint">
                    <span className="inline-flex items-center gap-1">
                      <PenLine size={12} aria-hidden="true" />
                      Written by you
                    </span>
                    {info!.own.factId && (
                      <a
                        href={`/facts/${info!.own.factId}`}
                        className="num hover:text-accent"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {info!.own.factId}
                      </a>
                    )}
                    {info!.own.path && (
                      <a href={info!.own.path} className="hover:text-accent" onClick={(e) => e.stopPropagation()}>
                        where you made it
                      </a>
                    )}
                    <a href="/library?tab=cards" className="hover:text-accent" onClick={(e) => e.stopPropagation()}>
                      edit
                    </a>
                  </div>
                ) : (
                  <div className="mt-auto flex flex-wrap items-center gap-2 pt-6 text-xs text-faint">
                    <span className="truncate">
                      {info!.sourceFile} p{info!.page}
                    </span>
                    <a
                      href={`/facts/${cur.factId}`}
                      className="num hover:text-accent"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {cur.factId}
                    </a>
                    {(info!.evidence.match(/https?:\/\/\S+/g) || []).slice(0, 1).map((u) => (
                      <a
                        key={u}
                        href={u}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="inline-flex items-center gap-1 hover:text-accent"
                      >
                        <ExternalLink size={12} />
                        source
                      </a>
                    ))}
                  </div>
                )}
              </motion.div>
            </motion.div>
          </motion.div>
        </AnimatePresence>
      </div>

      <div className="mt-5 grid grid-cols-4 gap-2" aria-hidden={!flipped}>
        {RATINGS.map(([g, label, key, c]) => (
          <button key={g} type="button" disabled={!flipped} onClick={() => rate(g)} className={`rate rate-${c}`}>
            <span className="font-medium">{label}</span>
            <span className="num text-xs opacity-75">{preview?.[g]}</span>
            <span className="kbd absolute right-2 top-2 max-sm:hidden">{key}</span>
          </button>
        ))}
      </div>
      <div className="mt-3 flex items-center justify-between gap-2">
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          onClick={goBack}
          disabled={!canBack}
          title="Back to the last card and take back its rating (← or Z)"
        >
          <ArrowLeft size={15} aria-hidden="true" />
          Back
          <span className="kbd max-sm:hidden">←</span>
        </button>
        <p className="text-center text-xs text-faint sm:hidden">Swipe right for Good, left for Again.</p>
        <span className="flex gap-1">
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={notNow}
            title="Not now: this card waits until tomorrow (N)"
          >
            <Clock size={15} aria-hidden="true" />
            Not now
            <span className="kbd max-sm:hidden">N</span>
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={skip}
            disabled={queue.length < 2}
            title="Skip for now; it comes back at the end of this session (→ or S)"
          >
            Skip
            <span className="kbd max-sm:hidden">→</span>
            <ArrowRight size={15} aria-hidden="true" />
          </button>
        </span>
      </div>
    </div>
  );
}

export default calm(Flashcards);
