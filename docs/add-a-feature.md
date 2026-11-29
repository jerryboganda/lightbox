# Add a feature

Conventions behind each step are in [architecture.md](architecture.md).

1. **Test first.** Add a failing test: `tests/unit/<area>.test.ts` for server behaviour, `tests/e2e/<area>.spec.ts` for what a student sees.
2. **Data.** For a new table or column, append a migration to `MIGRATIONS` in `src/server/db.ts`, cascade it from `users`, and add the member's rows to `src/server/exports.ts`.
3. **Server.** Put the logic in `src/server/`, with the user id in every query that touches personal data.
4. **API.** Add a route under `src/pages/api/` using `readBody`, `intId`, `fail` and `reply`; admin routes go under `api/admin/`.
5. **Page.** Add `src/pages/…astro` with the `App` layout. Interactive parts are islands in `src/components/islands/`, exported through `calm()` if they animate, with a loading state, `LoadError` on failure and an empty state. Check it at phone width in light and dark.
6. **Offline and caching.** Decide what happens with no signal, then bump `V` in `public/sw.js`.
7. **Docs.** Update the student or admin guide and the feature tour in `README.md`.

Done when `npm run lint`, `npm run format:check`, `npm run check`, `npm test`, `npm run build` and `npm run e2e` all pass.
