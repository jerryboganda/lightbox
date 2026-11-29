# Lightbox

Study app for an FCPS-II radiology class: Astro 7 server output (Node adapter), React 19 islands, Tailwind 4, SQLite.

## Rules

- Content in `src/data/` and `src/assets/atlas/` is pipeline output. Change it only by running `npm run export-content`; derive everything new from it or store it beside it.
- AI text is labelled as AI and never presented as verified content.
- A fix starts with a failing test that reproduces it.
- Database changes are new entries appended to `MIGRATIONS` in `src/server/db.ts`. Shipped entries stay as they are.
- Days, weeks and "today" come from `src/lib/time.ts` (Pakistan time); source-page keys from `src/lib/page-key.ts`; redirect and link targets built from input go through `src/lib/safe-path.ts`.
- Commit and push only when asked. A push to `main` deploys.

## Commands

Start the dev server in background mode: `astro dev --background`, then `astro dev status`, `astro dev logs` and `astro dev stop`.

A change is done when all of these pass: `npm run lint`, `npm run format:check`, `npm run check`, `npm test`, `npm run build`, `npm run e2e`.

- The e2e server runs from `dist/`, so build first, and never build while e2e is running. It uses port 4400 (`E2E_PORT` to change it) and starts from an empty `data/e2e.db`.
- A change to browser code or to anything the service worker caches also bumps `V` in `public/sw.js`.
- AI is off in e2e unless `AI_BASE_URL` points at localhost (the mock gateway in `tests/e2e/ai.spec.ts`); a real key in the shell is blanked.

## Reach for

- [docs/architecture.md](docs/architecture.md): before changing how modules, requests, tables, hydration, styles, tests or caching fit together.
- [docs/add-a-feature.md](docs/add-a-feature.md): before adding a page, API route, island or table.
- [docs/student-guide.md](docs/student-guide.md), [docs/admin-guide.md](docs/admin-guide.md) and `README.md`: update them when behaviour they describe changes.
- Astro APIs: https://docs.astro.build
