# Architecture

## Data flow

The verification pipeline's output is exported by `scripts/export-content.mjs` into `src/data/*.json` and `src/assets/atlas/`. The app only reads it, through `src/lib/data.ts` (and `src/lib/sources.ts` for page text). Everything a person makes (reviews, answers, notes, comments, AI text) lives in SQLite beside it.

## Request flow

Cloudflare and Nginx Proxy Manager → the Node standalone server (request bodies capped at 1 MB in `astro.config.mjs`) → `src/middleware.ts` → a page or an API route → `src/server/*` → SQLite.

The middleware reads the session cookie, redirects (pages) or answers 401/403 (APIs) when access is missing, gates `/admin` and `/api/admin`, adds security headers, records "last seen" for page views and logs errors and timings.

- Pages (`src/pages/**/*.astro`) call server modules directly and pass plain data to islands.
- API routes (`src/pages/api/**`) validate input and use the helpers in `src/server/http.ts`.
- Astro's origin check protects form posts. A bodiless `DELETE` from a script needs a JSON content type to pass it.

## Module map

| Folder | Holds |
|---|---|
| `src/lib` | Pure helpers shared by server and browser: `time`, `text`, `safe-path`, `page-key`, `quiz`, `streak`, `grounding`, `synonyms`. `data` and `sources` load content; `sources` is server-only. |
| `src/server` | One module per area. Study: `progress` (flashcards, attempts, Home), `exams` (quizzes, exams, TOACS, weekly challenge), `mistakes`, `planner` (today's plan, kept per day in `plans`), `daily` (goals that follow the plan), `learner` (mastery per topic, weak list, backlog, exam roadmap), `activity` (study time merged from every source), `pacing`, `analytics`, `streaks`, `visits`, `study`, `highyield`. People: `auth`, `profile`, `personal`, `class`, `notify`, `push`, `admin`. AI: `ai` (gateway, prompts, grounding, shared answers, tutor), `viva`, `prewarm` (pre-generating shared answers), `ai-practice`. Platform: `db`, `http`, `log`, `exports`, `anki`, `gaps`. |
| `src/pages` | Routes and API routes. |
| `src/components` | Astro components; React islands in `islands/`. |
| `src/scripts` | Browser code shared by pages and islands (offline packs, review and answer queues, marks, toasts, motion). |
| `public/sw.js` | Service worker. |
| `deploy` | Compose file and the nightly backup. |

## Database

SQLite in WAL mode, one connection per process (`src/server/db.ts`). On start, every entry of `MIGRATIONS` after `PRAGMA user_version` runs in a transaction. Append a new entry for any change; shipped entries are history that live databases have already run.

| Migration | Tables added or changed |
|---|---|
| 1 | `users`, `sessions`, `mcq_attempts`, `srs_cards`, `srs_log`, `visits`, `announcements`, `audit_log` |
| 2 | `marks`, `collections`, `collection_items`, `notes`, `highlights`, `user_cards`, `goals`, `study_sessions`, `exams`, `exam_answers` |
| 3 | `comments`, `votes`, `reports`, `notifications`, `polls`, `poll_votes`, `ai_cache`, `ai_usage`, `ai_chats`, `ai_messages`, `ai_mcqs` |
| 4 | `profiles`, `mistakes`, `app_log` |
| 5 | `push_subs`; answer confidence and reading position |
| 6 | `ai_events`, `ai_feedback` |
| 7 | `challenges`; `exams.challenge` |
| 8 | `srs_log.prev` and `srs_log.leeched` (flashcard Back) |
| 9 | `active_time`, `snoozes`, `plans`; `srs_log.ms`, `goals.auto` |
| 10 | `ai_feedback.reason` and `ai_feedback.answer` (which version of a shared answer a vote was on) |
| 11 | `self_tests` |
| 12 | `announcements.expires_at`; indexes on mistakes, notes, highlights and exam answers |

User data references `users(id)` with `ON DELETE CASCADE`, and belongs in `/api/export/me.json` (`src/server/exports.ts`).

## Shared definitions

- **Time:** a Lightbox day is a Pakistan day. Use `dayStart`, `dayKey`, `weekStart` and `sqlDayKey` from `src/lib/time.ts`.
- **Study day and streak:** `activeDays` in `src/server/streaks.ts` (reviews, answers, focus sessions of a minute or more). Home saves the freezes it spends (`liveStreak`); other views use `peekStreak`.
- **Visits:** a page marked `data-visit` reports itself to `/api/visit` once shown, so prefetches never count.
- **Contested keys:** `isContested` in `src/lib/quiz.ts`.
- **Mastery and weak topics:** `topicMastery` and `weakFromModel` in `src/server/learner.ts` (`weakOnly` in analytics reads it). Nothing else ranks weak topics.
- **Study minutes:** `studyMinutes` in `src/server/activity.ts` (cards, answers, reading and focus sessions merged).

## Browser conventions

- The app uses Astro's `ClientRouter`: module scripts run once per session. Bind on `astro:after-swap` or `astro:page-load`, or delegate from `document` behind a `window` flag.
- Hydration: `client:load` for what a page is for, `client:visible` or `client:idle` for the rest.
- Islands that use `motion` export `calm(Component)` so the motion setting applies.
- A load that can fail uses `fetchJson` and `LoadError`. Work that must survive a reload or lost signal goes through a stored queue (`answer-queue.ts`, `review-store.ts`), keyed per exam or per member.
- Display settings go through `window.lbSetPref` (`Base.astro`), which applies them and saves theme, text size and note view to the account.

## CSS conventions

- Colour, motion and font tokens are in `src/styles/global.css`; use them through Tailwind utilities or `var(--…)`. Page-only rules live in the page's `<style>`.
- Long-form text (notes, facts, page text, AI answers) uses `.longform` or the same measure: at least 16px, at most 70 characters a line (`tests/e2e/reading.spec.ts` checks it).
- Status is `badge s-<label>` or a dot. A reading line is an element with `data-line`, starting with `LineDot`, its badges and fact chips in `.line-meta`; the quiet view hides routine ones until tapped.
- Touch targets are about 44px on coarse pointers.

## Tests

- **Unit** (`tests/unit`, Vitest): server modules against an in-memory database. Each file creates its own users. AI tests replace `fetch` and set `OPENCODE_API_KEY` with `vi.stubEnv`.
- **Browser** (`tests/e2e`, Playwright): the desktop and mobile projects run one after the other against the same database, so a test makes its own data, uses different items per project when state persists, and restores any account setting it changes. `ai.spec.ts` also runs against its own mock gateway.
- CI (`.github/workflows/ci.yml`) runs every check on each pull request, and again before a deploy.

## Service worker

`public/sw.js`: hashed assets cache-first; pages network-first, giving up on a slow network only when a saved copy exists; `/api/data/*` and the search index stale-while-revalidate; other APIs untouched. The `lb-packs` cache (offline packs and the flashcard page) survives versions; signing out clears everything.

Bump `V` whenever browser code, the precache list, a cached response's shape or the worker's own rules change.
