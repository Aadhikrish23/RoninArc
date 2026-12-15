# RoninArc MongoDB to PostgreSQL Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace MongoDB/Mongoose with PostgreSQL/Prisma in RoninArc (PGlite inside the PC app, a hosted Postgres for RoninArc Cloud), keep every API response, the sync wire format and the phone app unchanged, and move existing data with a one-time importer. Ships as 3.0.0.

**Architecture:** One data layer in `backend/src/db/` gives the rest of the backend a single shared `PrismaClient`, built on PGlite (PC, `PGLITE_DIR`) or `pg` (cloud, `DATABASE_URL`). Schema changes are plain SQL files applied at boot by our own runner (Prisma's `migrate` CLI cannot reach PGlite). During the port the backend connects to both Mongo and Postgres, and modules move one at a time, so most of the e2e suite stays runnable throughout. A one-time importer copies Mongo into Postgres on the PC's first 3.0.0 start and, as a command, for the cloud cutover.

**Tech Stack:** Prisma 7.10.1 (`prisma-client` generator), `@prisma/adapter-pg`, `@electric-sql/pglite` 0.6.3, `pglite-prisma-adapter` 0.7.2, Express 5, Electron 39 (backend runs as Node 22 via `ELECTRON_RUN_AS_NODE`), esbuild bundle, Playwright e2e, `embedded-postgres` for the e2e cloud, `tsx --test` for backend unit tests.

**Spec:** `docs/postgres-migration-plan.md` (why, spike results, gates, decisions). Spike code that the tasks reuse: `docs/postgres-spike/`.

## Global Constraints

- Work on branch `postgres-migration`. Nothing merges to `main` until Gate C passes and the owner says yes.
- Pinned versions: `prisma` and `@prisma/client` 7.10.1, `@electric-sql/pglite` 0.6.3, `pglite-prisma-adapter` 0.7.2. Exact pins, no `^`.
- Ids stay **24-character lowercase hex strings** (`VARCHAR(24)`), never UUID. Existing ids are copied unchanged.
- API JSON keeps today's shape: `_id` on every document (plus `id` wherever Mongoose sent it, which is every model with `virtuals: true`, and `imageURL` on games), same field names, dates as ISO strings. The e2e contract helper (`e2e/helpers/contract.ts`) is the judge.
- Sync wire format (`{$oid}` / `{$date}` EJSON), cloud routes and the phone app stay unchanged. No phone code change.
- All tables live in Postgres schema **`roninarc`**. Table names are snake_case plurals, columns snake_case (`@map`/`@@map`); Prisma field names stay the camelCase names the code uses today.
- Every user-owned table has `user_id` and `workspace_id` (`VARCHAR(24)`, NOT NULL, indexed). `workspace_id` is the owning user's personal workspace. Queries keep filtering by `user_id` as today; `workspace_id` is stored only.
- Timestamps are `TIMESTAMPTZ(3)` (`@db.Timestamptz(3)`).
- Synced models do **not** use `@updatedAt`. User edits set `updatedAt` through `touch()`; sync code writes `updatedAt` explicitly (spike finding 3).
- One `PrismaClient` per process. On the PC there is exactly one PGlite connection: never hold a `$transaction` open across a network call (cloud, IGDB, Steam, Epic, AI).
- Bulk writes over ~500 rows use raw batched `INSERT ... VALUES` (spike finding 4), not `createMany`.
- Never change or delete the old `mongodb-data` folder, and never write to the owner's live database (127.0.0.1:27018). Backup at `E:\RoninArc-backups\2026-12-15\` is read-only and never committed.
- Never kill processes by port. The owner runs Kaizen on :5000, their own mongod on 27017, and the installed RoninArc on 27018. Stop only processes you started, by PID.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Checks before every commit: `cd backend && npx tsc --noEmit -p .` and `npm test`; the e2e specs named in the task.

## Review Focus

1. **The owner's real data has a duplicate**: one user has two games with the same `igdbId` (found in the 15 Dec backup). The importer must copy both; no unique index on games. Test in Task 12.
2. **Second start after a successful import** must not import again or duplicate rows, and **an app killed mid-import** must leave Postgres empty of imported rows and retry cleanly next start. Tests in Task 12.
3. **Many requests at once on the single PGlite connection** (the UI's parallel GETs while the sync scheduler and metadata enrichment run) must not deadlock or time out. Test in Task 3.
4. **The legacy account with an empty email** (`packagedverifyuser`, `email: ""`) must import and must not block a second empty-email account or a real email. Test in Task 5.
5. **Dates around midnight and DST** must give the same per-day dashboard totals as Mongo (timestamptz vs local-day grouping in `dashboardOverviewService`). Test in Task 7: the spike's byte-identical dashboard comparison, extended with sessions at 23:30 and 00:30 local time.

---

## File Structure

```
backend/
  prisma/schema.prisma                 all models (Task 1)
  prisma/migrations/0001_init/migration.sql   generated, then hand-edited for partial/expression indexes (Task 1)
  prisma.config.ts
  scripts/gen-migrations.mjs           SQL files -> src/db/migrations.generated.ts (Task 1)
  scripts/import-mongo.ts              importer command for the cloud and rehearsals (Task 12)
  src/db/client.ts                     initDb / db / closeDb, engine by env (Task 2)
  src/db/migrate.ts                    boot-time SQL runner (Task 2)
  src/db/migrations.generated.ts       generated, committed (Task 1)
  src/db/ids.ts                        newId / isId (Task 2)
  src/db/shape.ts                      toApi / gameToApi (Task 2)
  src/db/touch.ts                      touch() for updatedAt (Task 2)
  src/db/tombstones.ts                 Prisma extension recording deletes (Task 2)
  src/db/cleanup.ts                    replaces Mongo TTL indexes (Task 2)
  src/db/workspace.ts                  personal workspace per user (Task 5)
  src/db/importMongo.ts                one-time importer (Task 12)
  src/db/e2eHook.ts                    test-only SQL route for the PC backend (Task 3)
  src/generated/prisma/                Prisma client output (gitignored, generated in build)
  test/*.test.ts                       backend unit tests (tsx --test)
desktop/main.js                        PGLITE_DIR, user-data override, import-time mongod (Tasks 4, 13)
desktop/scripts/bundle-backend.js      PGlite external + copied next to server.js (Task 4)
e2e/servers/start-postgres.mjs         embedded Postgres for the e2e cloud (Task 3)
e2e/helpers/db.ts                      helpers rewritten table by table
```

---

### Task 1: Schema, generated migration and backend test runner

**Files:**
- Create: `backend/prisma/schema.prisma`, `backend/prisma.config.ts`, `backend/prisma/migrations/0001_init/migration.sql`, `backend/scripts/gen-migrations.mjs`, `backend/src/db/migrations.generated.ts`, `backend/test/schema.test.ts`
- Modify: `backend/package.json`, `backend/.gitignore`, `.github/workflows/ci.yml`

**Interfaces:**
- Produces: Prisma models `User, Workspace, RefreshToken, PasswordReset, Game, EpicOwnership, PlaySession, Note, Review, Collection, Activity, RecommendationFeedback, Tombstone, SyncLink, SyncIntent, LinkCode, DailyUsage, Meta`; `MIGRATIONS: { name: string; sql: string }[]` from `src/db/migrations.generated.ts`; npm scripts `db:generate` (prisma generate), `db:migrations` (gen-migrations), `test` (`tsx --test test/*.test.ts`).

Model contents (fields as in today's Mongoose models; listed here are the decisions the models don't make):
- Nested objects become `Json`: `Game.artwork`, `Game.providers`, `Game.metadataState`, `User.providers`. String arrays stay `String[]`: `tags, styleTags, screenshots, trailers, developers, series, publishers`, `Collection.gameIds`. `User.providers.steam.extraAppIds` stays inside the JSON.
- Enums (`progressStatus`, `precision`, activity `type`, artwork/provider names) are `String`; validation stays in code.
- Synced models (Game, Collection, Review, Note, PlaySession, Activity, RecommendationFeedback) get `changedAt`, `appliedAt`, `syncedUpdatedAt` (all nullable timestamptz).
- `Workspace { id, name, ownerUserId, createdAt }`; `User.personalWorkspaceId` (nullable until Task 5 fills it).
- `Meta { key String @id, value Json, updatedAt }` (import marker, Task 12).
- Indexes, copied from Mongo: users `username` unique; refresh_tokens `token` unique, `user_id`, `expires_at`; password_resets `token_hash` unique, `expires_at`; games `(user_id, updated_at)`, `(user_id, igdb_id)`; collections unique `(user_id, name)`; reviews unique `(user_id, game_id)`; notes `(user_id, game_id)`; play_sessions `(user_id, game_id)`, `(user_id, started_at DESC)`; activities `(user_id, created_at DESC)`; epic_ownerships unique `(user_id, catalog_item_id)`; tombstones `(user_id, deleted_at)`, `(user_id, pushed)`; sync_links, sync_intents, link_codes unique `user_id`; link_codes unique `code_hash`; daily_usages unique `(user_id, kind, day)`; every synced table `(user_id, updated_at)`; every user-owned table `(workspace_id)`.
- Added by hand to `0001_init/migration.sql` (Prisma cannot declare them): `CREATE UNIQUE INDEX users_email_unique_ci ON roninarc.users (lower(email)) WHERE email IS NOT NULL AND email <> '';` and on recommendation_feedbacks `UNIQUE (user_id, igdb_id) WHERE igdb_id IS NOT NULL` and `UNIQUE (user_id, rawg_id) WHERE rawg_id IS NOT NULL`.
- **No** unique index on games (the owner's data has a duplicate `igdbId`).

- [ ] **Step 1:** Add pinned deps to `backend/package.json` (`@prisma/client`, `@prisma/adapter-pg`, `pg`, `@electric-sql/pglite`, `pglite-prisma-adapter`; dev: `prisma`, `tsx`), the three scripts, and `src/generated/` to `backend/.gitignore`. Run `npm install`. Expected: installs, lockfile updated.
- [ ] **Step 2: Write the failing test** `backend/test/schema.test.ts`:

```ts
test("0001_init creates every table in schema roninarc", async () => {
  const pg = await PGlite.create();
  for (const m of MIGRATIONS) await pg.exec(m.sql);
  const { rows } = await pg.query(`select table_name from information_schema.tables where table_schema='roninarc' order by 1`);
  assert.deepEqual(rows.map((r: any) => r.table_name), [
    "activities","collections","daily_usages","epic_ownerships","games","link_codes","meta","notes",
    "password_resets","play_sessions","recommendation_feedbacks","refresh_tokens","reviews",
    "sync_intents","sync_links","tombstones","users","workspaces",
  ]);
});
test("email is unique ignoring case, empty and missing emails are not", async () => { /* insert 'A@x.com' then 'a@x.com' -> rejects; two users with '' and two with null -> both succeed */ });
test("feedback is unique per igdbId only when igdbId is set", async () => { /* two rows igdb null ok; same user+igdb 5 twice -> rejects */ });
test("games allow two rows with the same user and igdbId", async () => { /* both insert */ });
```

- [ ] **Step 3:** Run `cd backend && npm test`. Expected: FAIL, `migrations.generated` not found.
- [ ] **Step 4:** Write `schema.prisma` (`provider = "prisma-client"`, `output = "../src/generated/prisma"`, `schemas = ["roninarc"]`, every model `@@schema("roninarc")`). Generate the SQL with `npx prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script > prisma/migrations/0001_init/migration.sql`, prepend `CREATE SCHEMA IF NOT EXISTS roninarc;`, append the three hand-written indexes. Write `scripts/gen-migrations.mjs` (reads `prisma/migrations/*/migration.sql` in name order, writes the TS array with a "generated, do not edit" header). Run `npm run db:migrations && npm run db:generate`.
- [ ] **Step 5:** Run `npm test`. Expected: 4 passed.
- [ ] **Step 6:** Add `npm run db:generate` before `npm run build` and `npm test` after it to the backend job in `.github/workflows/ci.yml`; make `build` run `db:generate` first.
- [ ] **Step 7:** Commit: `feat(db): Prisma schema for all RoninArc models, first SQL migration, backend unit tests`.

---

### Task 2: Data layer runtime

**Files:**
- Create: `backend/src/db/client.ts`, `migrate.ts`, `ids.ts`, `shape.ts`, `touch.ts`, `tombstones.ts`, `cleanup.ts`; tests `backend/test/{migrate,ids,shape,tombstones,cleanup}.test.ts`

**Interfaces:**
- Consumes: `MIGRATIONS` (Task 1), generated `PrismaClient`.
- Produces:
  - `initDb(env?: NodeJS.ProcessEnv): Promise<Db>`: `DATABASE_URL` set -> `PrismaPg` adapter; else `PGLITE_DIR` set -> `PGlite.create(dir)` + `PrismaPGlite`; else throws `"No database configured: set DATABASE_URL or PGLITE_DIR"`. Runs `runMigrations`, then returns the client extended with `withTombstones`. `db(): Db` returns it (throws if not initialised). `closeDb(): Promise<void>`. `type Db` = the extended client type.
  - `runMigrations(client, migrations = MIGRATIONS): Promise<string[]>`: creates `roninarc._migrations(name text primary key, applied_at timestamptz not null default now())`, applies each missing migration in its own transaction in name order, takes `pg_advisory_xact_lock(727274)` first (cloud instances), returns the names applied.
  - `newId(): string` (8 hex of Unix seconds + 16 random hex, like ObjectId ordering); `isId(v: unknown): v is string` (`/^[0-9a-f]{24}$/`).
  - `toApi<T extends { id: string }>(row: T): Omit<T, "id"> & { _id: string; id: string }`; `gameToApi(row)` = `toApi` plus `imageURL = artwork?.sources?.[artwork?.selectedSource] || ""`; both drop `workspaceId`, `syncedUpdatedAt`.
  - `touch<T>(data: T): T & { updatedAt: Date }`.
  - `withTombstones(client)`: on `delete`/`deleteMany` of the models in `TOMBSTONED = { game: "games", collection: "collections", review: "reviews", note: "notes", playSession: "playSessions", activity: "activities", recommendationFeedback: "feedback" }`, reads the matching ids first, deletes, then inserts `Tombstone { coll, docId, userId, deletedAt: now, pushed: false }` in the same transaction (port of `docs/postgres-spike/tombstone-ext.ts`).
  - `purgeExpired(client, now = new Date()): Promise<Record<string, number>>`: deletes refresh_tokens, password_resets, link_codes with `expires_at < now`, and tombstones with `deleted_at < now - 90 days`. `startCleanup(client): NodeJS.Timeout` runs it at once and hourly.

- [ ] **Step 1: Write the failing tests** (all against in-memory PGlite):
  - `migrate.test.ts`: first run returns `["0001_init"]`; second run returns `[]`; a broken second migration rolls back and leaves `_migrations` with only `0001_init`.
  - `ids.test.ts`: `newId()` matches `/^[0-9a-f]{24}$/`; 10,000 ids unique; ids made a second apart sort in time order; `isId("6aeeb1c97db4dbb2660dd350") === true`, `isId("xyz") === false`.
  - `shape.test.ts`: `toApi({ id: "a".repeat(24), title: "x", workspaceId: "w" })` deep-equals `{ _id: "aaa…", id: "aaa…", title: "x" }`; `gameToApi` with `artwork: { selectedSource: "igdb", sources: { igdb: "u" } }` has `imageURL: "u"`, and `""` when the source is missing.
  - `tombstones.test.ts`: `deleteMany` of 2 notes writes 2 tombstones with `coll: "notes"`; deleting a `User` writes none; a failing delete writes none.
  - `cleanup.test.ts`: expired token removed, unexpired kept, tombstone 91 days old removed, 89 days kept.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL (modules missing).
- [ ] **Step 3:** Implement the seven files to the interfaces above.
- [ ] **Step 4:** Run `npm test`. Expected: all pass.
- [ ] **Step 5:** Commit: `feat(db): client, migration runner, ids, API shape, tombstones, expiry cleanup`.

---

### Task 3: Both databases at boot, and the e2e suite on Postgres

The backend connects to Mongo **and** Postgres from here until Task 11. Nothing reads Postgres yet; this task proves the harness.

**Files:**
- Modify: `backend/src/server.ts` (call `initDb()` and `startCleanup(db())` after `connectDB()`; log engine and data dir, never a password), `e2e/playwright.config.ts`, `e2e/env.ts`, `e2e/package.json`
- Create: `e2e/servers/start-postgres.mjs`, `backend/src/db/e2eHook.ts`, `e2e/helpers/sql.ts`, `e2e/tests/api/db-engine.spec.ts`

**Interfaces:**
- Produces: e2e env `PG_PORT = 54329` and `CLOUD_DATABASE_URL = postgres://postgres:postgres@127.0.0.1:54329/roninarc_cloud_e2e`; PC backend env `PGLITE_DIR = <e2e/.tmp/pc-pg>` (start script empties it before each run); `pcSql(sql: string, params?: unknown[]): Promise<any[]>` (posts to the PC backend's `POST /__e2e/sql`) and `cloudSql(sql, params?)` (direct `pg` connection) in `e2e/helpers/sql.ts`.
- `mountE2eHook(app)`: mounts `POST /__e2e/sql` **only** when `process.env.E2E_SQL_HOOK === "1"` and `!isCloud()`; runs `db().$queryRawUnsafe(sql, ...params)` and returns rows. Never set in the packaged app or the cloud.

- [ ] **Step 1: Write the failing test** `e2e/tests/api/db-engine.spec.ts`:

```ts
test("the PC backend runs on PGlite with the roninarc schema migrated", async () => {
  const rows = await pcSql(`select name from roninarc._migrations`);
  expect(rows.map((r) => r.name)).toContain("0001_init");
});
test("the cloud backend runs on Postgres with the roninarc schema migrated", async () => {
  expect((await cloudSql(`select name from roninarc._migrations`)).map((r) => r.name)).toContain("0001_init");
});
// Passes trivially while Mongo still serves the data; it becomes the real single-connection check from Task 5 on and is part of Gate B.
test("30 parallel requests while sync and enrichment run all answer within 10 s @negative", async ({ request }) => {
  // sign up + link to cloud (existing api helpers), add 20 games, then fire 30 mixed GETs (/game, /dashboard/overview, /collection, /notes/:id) at once
  // every response status < 500 and total time < 10_000 ms
});
test("the SQL hook does not exist on the cloud backend @negative", async ({ request }) => {
  expect((await request.post(`${CLOUD_API_URL}/__e2e/sql`, { data: { sql: "select 1" } })).status()).toBe(404);
});
```

- [ ] **Step 2:** Run `cd e2e && npx playwright test tests/api/db-engine.spec.ts`. Expected: FAIL.
- [ ] **Step 3:** Add `embedded-postgres` to `e2e/package.json` devDependencies; write `start-postgres.mjs` (fresh cluster in `e2e/.tmp/pg` on `PG_PORT`, creates `roninarc_cloud_e2e`, stops on exit, same pattern as `start-mongod.mjs`); add it as a `webServer` entry; set `PGLITE_DIR` + `E2E_SQL_HOOK=1` on the PC backend and `DATABASE_URL` on the cloud backend; implement `e2eHook.ts`, `sql.ts`, the `server.ts` change. If `embedded-postgres` does not start on this Windows machine, use Docker Desktop's `postgres:17` image in the same script and note it in the commit.
- [ ] **Step 4:** Run the spec, then the whole suite: `npx playwright test`. Expected: the 4 new tests pass; the rest as on `main` (914 passed; known flake: one `game-details` UI test, passes on rerun).
- [ ] **Step 5:** Commit: `test(e2e): PC backend on PGlite, cloud on Postgres, test-only SQL hook`.

---

### Task 4: Gate A, the packaged app on PGlite

**Files:**
- Modify: `desktop/main.js` (pass `PGLITE_DIR = <userData>/pgdata` to the backend; honour `RONINARC_USER_DATA` before `app.ready` via `app.setPath("userData", …)`), `desktop/scripts/bundle-backend.js` (`external: [..., "@electric-sql/pglite"]`, then copy `backend/node_modules/@electric-sql/pglite` to `desktop/backend-bundle/node_modules/@electric-sql/pglite`), `desktop/package.json` (`asarUnpack` for `backend-bundle/node_modules/@electric-sql/pglite/**` if the bundle is inside the asar)
- Create: `docs/postgres-gate-a.md` (results)

- [ ] **Step 1:** Measure today's baseline on this PC from the running installed 2.3.0: RSS of its backend process plus its `mongod` (PIDs from `Get-Process`; read only). Write the numbers into `docs/postgres-gate-a.md`.
- [ ] **Step 2:** `cd desktop && npm run predist && npm run dist`. Expected: installer builds.
- [ ] **Step 3:** Install the build to a new folder (not `D:\games\RoninArc`) and start it with `RONINARC_USER_DATA=E:\RoninArc-gate-a\userdata`. Expected: window opens, `startup.log` shows the backend up, `E:\RoninArc-gate-a\userdata\pgdata` exists, `/health` answers.
- [ ] **Step 4:** Record, three runs each: first start (empty `pgdata`) to `/health`, warm start, backend RSS idle and after opening Library and Dashboard; installer size vs 2.3.0's 116 MB; a `dumpDataDir` backup and restore into a new folder that then starts; any antivirus prompt.
- [ ] **Step 5: Gate A decision.** Pass when: first start under 10 s; warm start no more than 1 s slower than 2.3.0; backend RSS no more than 2.3.0's backend + mongod; backup round-trip works; no antivirus prompt. **Stop and ask the owner** on any fail; the fallback to propose is a bundled real Postgres (`embedded-postgres` binaries) with the same Prisma code.
- [ ] **Step 6:** Commit: `build(desktop): backend on PGlite in the packaged app; Gate A results`.

---

### Task 5: Port auth and add workspaces

**Files:**
- Modify: `backend/src/modules/auth/authService.ts`, `auth/tokenCutoff.ts`, the auth middleware and controllers that use `User`/`RefreshToken`/`PasswordReset`, `server.ts` (drop `ensureEmailIndex`)
- Create: `backend/src/db/workspace.ts`, `backend/test/workspace.test.ts`
- Remove (later, Task 11): `auth/models/*.ts`
- Modify tests: `e2e/helpers/db.ts` (`makeLegacyPcAccount`, `storedRefreshTokens`, `insertLegacyRefreshToken` on `pcSql`/`cloudSql`); `e2e/tests/api/security-hardening.spec.ts` (index-name assertions become Postgres index names, e.g. `users_email_unique_ci`)

**Interfaces:**
- Produces: `createPersonalWorkspace(tx, userId: string, name: string): Promise<string>`; `workspaceIdFor(userId: string): Promise<string>` (cached per process); every insert into a user-owned table from here on sets `workspaceId: await workspaceIdFor(userId)`.
- Users created by sign-up get a workspace in the same transaction and `personalWorkspaceId` set.

- [ ] **Step 1: Write the failing tests:** `workspace.test.ts` (creating a user creates one workspace owned by them; `workspaceIdFor` returns it; a user with no workspace gets one created on first call). In `e2e/tests/api/auth.spec.ts` add: "two accounts with an empty email both exist and a third signs up with a real email @negative" (insert two empty-email users via `pcSql`, then sign-up succeeds); "email sign-in is case-insensitive" (exists today, must stay green).
- [ ] **Step 2:** Run `npm test` and `npx playwright test tests/api/auth.spec.ts tests/api/security-hardening.spec.ts`. Expected: new tests FAIL.
- [ ] **Step 3:** Port the auth files to `db()`; API responses through `toApi`; drop the Mongo TTL reliance (cleanup from Task 2 covers it).
- [ ] **Step 4:** Run `npm test`, then `npx playwright test --project=api tests/api/auth.spec.ts tests/api/security-hardening.spec.ts tests/api/account*.spec.ts`. Expected: pass. Then the full suite; expected red only in `sync*.spec.ts` (sync still on Mongo; fixed in Task 10). List every other red test in the commit message and fix it before committing.
- [ ] **Step 5:** Commit: `feat(db): accounts, tokens and password resets on Postgres; personal workspaces`.

---

### Task 6: Port the library and Epic ownership

**Files:**
- Modify: `modules/library/{libraryServices,librarycontroller,mergeGames,backlog,metadataEnrichmentService}.ts`, `modules/providers/syncService.ts` and the Steam/Epic import code that writes games, `modules/providers/epic/*` users of `EpicOwnership`
- Modify tests: `e2e/helpers/db.ts` `ageGame` (games + activities by SQL)

- [ ] **Step 1: Write the failing test** in `e2e/tests/api/library.spec.ts` (or the existing library spec): "a game's JSON keeps `_id`, `id` and `imageURL`" asserting all three keys and that `_id === id` and `/^[0-9a-f]{24}$/`. Add to `backend/test/`: "merging two duplicate games keeps the older id and moves notes, reviews and sessions" (port of `mergeGames`).
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Port. Game writes set `workspaceId` and use `touch()`; reads return `gameToApi`; the 14 `.populate()` calls become `include`/explicit lookups; Steam/Epic bulk imports of more than 500 rows use raw batched insert.
- [ ] **Step 4:** Run `npx playwright test --project=api tests/api/library* tests/api/steam* tests/api/epic* tests/api/merge*` and the UI library specs. Expected: pass. Full suite: red only in `sync*`.
- [ ] **Step 5:** Commit: `feat(db): library, Steam and Epic imports on Postgres`.

---

### Task 7: Port play sessions and the dashboard

**Files:**
- Modify: `modules/playSession/{playSessionService,playSessionController}.ts`, `playTotal.ts` (types only), `modules/dashboard/dashboardOverviewService.ts`
- Create: `backend/test/dashboard.test.ts` (from `docs/postgres-spike/run-dashboard.ts` + `fixture.mjs`)

- [ ] **Step 1: Write the failing test:** the spike's comparison as a unit test against a stored expected output (`backend/test/fixtures/dashboard-expected.json`, produced once from the Mongo version on `main` with the spike fixture plus two extra sessions at 23:30 and 00:30 local time on a DST-change day). Assertion: `deepEqual(await overview(userId), expected)`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Port; only the database reads change (spike: 5 reads, the logic untouched). Dated earlier play (`manual`, `precision`) keeps today's rules.
- [ ] **Step 4:** Run `npm test`, `npx playwright test tests/api/playtime.spec.ts tests/api/past-play.spec.ts tests/api/activity-dashboard.spec.ts tests/ui/playtime-search.spec.ts`. Expected: pass.
- [ ] **Step 5:** Commit: `feat(db): play sessions and dashboard on Postgres`.

---

### Task 8: Port notes, reviews, collections and activity

**Files:**
- Modify: `modules/notes/{noteService,noteController}.ts`, `modules/review/{reviewService,reviewController}.ts`, `modules/collection/{collectionService,collectionController}.ts`, `modules/activity/{activityService,activityController}.ts`

- [ ] **Step 1: Write the failing test** in the collections API spec: "a collection name used twice by one user is refused with today's message, by two users is allowed @negative" (unique `(user_id, name)` maps to the same 400 as Mongo's E11000 today). Same for a second review of one game.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Port. Map Prisma `P2002` to the AppError each service raises today for duplicates.
- [ ] **Step 4:** Run the notes, reviews, collections and activity API specs and `tests/ui/game-details.spec.ts`. Expected: pass.
- [ ] **Step 5:** Commit: `feat(db): notes, reviews, collections and activity on Postgres`.

---

### Task 9: Port recommendations and the AI tools

**Files:**
- Modify: `modules/recommendation/{recommendationService,RecommendationFeedback}.ts` (drop `syncFeedbackIndexes`; `server.ts` stops calling it), the 8 AI files: `ai/domains/games/actions/library/LibraryQuestionTool.ts`, `context/loadLibrarySnapshot.ts`, `conversation/DirectActions.ts`, `conversation/DirectAnswers.ts`, `entity/LibraryGame.ts`, `pipeline/PageContext.ts`, `pipeline/PreRoute.ts`, `pipeline/UndoLog.ts`

- [ ] **Step 1: Write the failing test:** "dismissing two IGDB-only recommendations both stick" and "dismissing the same game twice keeps one entry @negative" in the recommendations API spec.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Port. AI undo keeps its current behaviour; tool reads go through the same services as the routes where they exist.
- [ ] **Step 4:** Run the recommendations, `ai*` and library-tools API specs. Expected: pass.
- [ ] **Step 5:** Commit: `feat(db): recommendations and assistant tools on Postgres`.

---

### Task 10: Port sync (Gate B)

**Files:**
- Modify: `modules/sync/{syncCollections,cloudSync,localSync,aiQuota,syncModels}.ts`; remove `tombstonePlugin.ts` use
- Source to follow: `docs/postgres-spike/{sync.ts,localSync.ts,common.ts}` (passed 11 cloud and 8 two-sided scenarios)

**Interfaces:**
- `SyncedCollection` keeps `name`, `naturalKeys`, `localOnly`, `refs`, `merge`; `model` becomes the Prisma delegate name (`"game"`, `"note"`, …). Wire stays EJSON: ids out as `{$oid}`, dates as `{$date}`, via the spike's `common.ts` converters.

- [ ] **Step 1:** Run `npx playwright test tests/api/sync.spec.ts tests/api/sync-deletes.spec.ts`. Expected: FAIL (they have been red since Task 5).
- [ ] **Step 2:** Port from the spike: explicit twin lookup instead of the E11000 fallback, `updatedAt` written explicitly, `changedAt`/`appliedAt` kept on the wire, `exePath` (localOnly) kept on merge and on the duplicate-key twin path, link codes / intents / daily usage on Prisma, tombstones from Task 2.
- [ ] **Step 3:** Add the test the 2.3.0 fix lacked: "a pulled twin that merges into a local game keeps this PC's .exe path (applyRemote twin path) @negative".
- [ ] **Step 4: Gate B.** Run the **whole** suite: `cd e2e && npx playwright test`. Expected: everything passes (allowing the known `game-details` UI flake, which must pass on a single rerun). Stop and report if anything else is red.
- [ ] **Step 5:** Commit: `feat(db): PC and cloud sync on Postgres (Gate B: full e2e suite green)`.

---

### Task 11: Remove Mongoose from the app

**Files:**
- Modify: `backend/src/server.ts` (no `mongoose.connect`; boot = `initDb()`, `startCleanup`, sync scheduler, listen), `backend/package.json` (drop `mongoose`; keep `mongodb` + `bson` as dependencies only because the importer needs them), `e2e/playwright.config.ts` (no `MONGO_URI` for the backends; the `mongo` web server stays only for Task 12's tests), `e2e/helpers/db.ts` (no Mongo left except importer fixtures)
- Delete: every `*Model.ts`/`models/*.ts` Mongoose file, `sync/tombstonePlugin.ts`, `src/e2e_verify.ts`, `src/e2e_verify_full.ts`

- [ ] **Step 1:** Run `cd backend && grep -rl "mongoose" src` (expected after the edits: no output) and `npx tsc --noEmit -p .` (expected: clean).
- [ ] **Step 2:** Full suite. Expected: as Gate B.
- [ ] **Step 3:** Commit: `refactor(db): remove Mongoose; the backend runs on Postgres only`.

---

### Task 12: One-time importer (PC and cloud)

**Files:**
- Create: `backend/src/db/importMongo.ts`, `backend/scripts/import-mongo.ts`, `backend/test/importMongo.test.ts`, `backend/test/fixtures/mongo-dump/` (small EJSON fixture: 2 users incl. one with `email: ""`, 5 games incl. two with the same `igdbId`, one of everything else, one game with `exePath` and `_syncedUpdatedAt`)

**Interfaces:**
- `type MongoSource = { kind: "uri"; uri: string; dbName: string } | { kind: "dump"; dir: string }`
- `importFromMongo(source: MongoSource, client: Db, opts?: { now?: Date }): Promise<ImportReport>`; `ImportReport = { counts: Record<string, { source: number; imported: number }>; durationMs: number }`.
- `importStatus(client): Promise<"none" | "done">` reads `roninarc.meta` key `mongo_import`.
- Behaviour: refuses with `"already imported"` when the marker exists; one transaction for all rows; raw batched inserts; ObjectIds to hex, nested to JSON, `_syncedUpdatedAt` to `synced_updated_at`, `workspace_id` from a personal workspace created per imported user; source collection names `users, refreshtokens, passwordresets, gamelibraries, epicownerships, playsessions, notes, reviews, collections, activities, recommendationfeedbacks, synctombstones, synclinks, syncintents, linkcodes, dailyusages`; counts compared before commit, any mismatch throws and rolls back; marker written last in the same transaction.
- Command: `npx tsx scripts/import-mongo.ts --from-uri <uri> --db <name> | --from-dump <dir>` with `DATABASE_URL` or `PGLITE_DIR` for the target; prints the report; exit code 1 on failure. Never prints the URI.

- [ ] **Step 1: Write the failing tests** in `importMongo.test.ts` (target: in-memory PGlite):
  - "imports every collection of the fixture with matching counts"
  - "keeps ids, the empty email, both duplicate-igdbId games, the exePath and the synced mark"
  - "a second run refuses and changes nothing @negative"
  - "a failure halfway leaves no imported rows and no marker, and a rerun succeeds @negative" (inject a bad row via an option `failAfter: number` used only by tests)
  - "the imported user can sign in with the same password" (bcrypt hash copied as is; check with `authService.login`)
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement the importer and the command.
- [ ] **Step 4:** Run `npm test`. Expected: pass.
- [ ] **Step 5: Rehearsal on the owner's backup:** `PGLITE_DIR=E:\RoninArc-gate-c\pg npx tsx scripts/import-mongo.ts --from-dump E:\RoninArc-backups\2026-12-15\mongo-dump\RoninArc`. Expected: report shows 1,009 source documents and the same number imported (users 2, games 314, activities 400, epic 269, sessions 11, collections 3, feedback 2, refresh tokens 6, sync link 1, tombstone 1). Then start a dev backend on that folder and check, through the API, the game count, the six games that have an `.exe` path, and one collection's games.
- [ ] **Step 6:** Commit: `feat(db): one-time Mongo importer for the PC and the cloud, rehearsed on the 15 Dec backup`.

---

### Task 13: First start of 3.0.0 on a PC (Gate C)

**Files:**
- Modify: `desktop/main.js`, `backend/src/server.ts`

Behaviour:
- `main.js`: if `<userData>/mongodb-data` exists and `<userData>/pgdata/.imported` does not, start the bundled `mongod` on 27018 against the old folder (as 2.3.0 does), pass `MONGO_IMPORT_URI=mongodb://127.0.0.1:27018` and `MONGO_IMPORT_DB=RoninArc` to the backend, show the splash text "Moving your library to the new database…", and stop `mongod` once the backend reports `import done`. Write `.imported` after success. On failure, show a dialog: "RoninArc couldn't move your library to the new database. Nothing was changed. Reinstall RoninArc 2.3.0 to keep using your library, and send a problem report." and quit.
- `server.ts`: before listening, if `MONGO_IMPORT_URI` is set and `importStatus` is `"none"`, run `importFromMongo`; log the report; print `import done` or exit 1.

- [ ] **Step 1: Write the failing e2e test** (`e2e/tests/api/first-start-import.spec.ts`, using the e2e mongod): a PC backend started with `MONGO_IMPORT_URI` pointing at a database seeded from the importer fixture serves those games at `GET /game` after sign-in; started a second time, it does not import again (row count unchanged).
- [ ] **Step 2:** Run. Expected: FAIL. Then implement; run; expected: pass.
- [ ] **Step 3: Gate C rehearsal on real data.** Restore the 15 Dec dump into a scratch mongod you start yourself (port 27999, data in `E:\RoninArc-gate-c\mongo`), copy that data folder to `E:\RoninArc-gate-c\userdata\mongodb-data`, start the packaged 3.0.0 build with `RONINARC_USER_DATA=E:\RoninArc-gate-c\userdata`. Expected: it imports, opens, shows 314 games, the 6 `.exe` paths launch-ready, dashboard and collections match 2.3.0; the copied `mongodb-data` folder is byte-for-byte unchanged (compare file hashes before and after); a second start skips the import. Stop the scratch mongod by its PID.
- [ ] **Step 4:** Write the results into `docs/postgres-gate-a.md` (rename section "Gate C"). **Stop and ask the owner** before Task 14.
- [ ] **Step 5:** Commit: `feat(desktop): move the library to Postgres on the first start of 3.0.0 (Gate C)`.

---

### Task 14: Cloud cutover

**Before starting:** the owner picks the cloud Postgres host and records it here. (Render's free Postgres plan expires after a limited time; check its current terms. Alternatives: Render's smallest paid Postgres, or another hosted Postgres with a free tier.)

**Files:**
- Modify: `render.yaml` if present (else the Render dashboard, done by the owner), `docs/postgres-migration-plan.md` (cutover log)

- [ ] **Step 1:** Owner creates the database and gives the backend service `DATABASE_URL` (the owner enters secrets; never paste them into chat or commit them).
- [ ] **Step 2:** Deploy branch build to a **second** Render service (same env plus `DATABASE_URL`), so the live cloud keeps running on Atlas. Run the importer command from this PC against Atlas (owner runs it with the Atlas URI in their own terminal, `--from-uri`), target the new database. Expected: counts match.
- [ ] **Step 3:** Point the e2e sync suite's cloud URL at the second service with a test account; run `tests/api/sync.spec.ts`. Expected: pass.
- [ ] **Step 4:** Step 2's import went into a throwaway database (the import marker makes a second run into the same database refuse). Now the owner creates or empties the real database, switches the live service to the branch build with its `DATABASE_URL` in a short maintenance window, and runs the importer once into it. `/health` shows the new version; the phone signs in and sees its library.
- [ ] **Step 5:** Keep Atlas untouched for 4 weeks as the rollback. Log the cutover in `docs/postgres-migration-plan.md`. Commit: `docs: cloud cutover to Postgres`.

---

### Task 15: Release 3.0.0

- [ ] **Step 1:** Version bump to 3.0.0 everywhere the 2.3.0 release touched (desktop/backend/mobile `package.json` and lockfiles, `mobile/app.config.ts` version and `versionCode: 21`, `docs/PRODUCT.md`, `docs/roadmap.md` with a "Done in 3.0.0" section), `release/notes-3.0.0.md` ("RoninArc now stores your library in a new database. The first start moves it over, takes a few seconds, and keeps your old data untouched.").
- [ ] **Step 2:** Full e2e suite; build installer and APK; stage release.
- [ ] **Step 3:** **Owner installs 3.0.0 over 2.3.0 on this PC first** (the real first-start import on the owner's data). Owner checks library, dashboard, launching a game with an `.exe` path, and phone sync. Only on their yes: merge `postgres-migration` into `main`, push, publish the GitHub release, check CI, update the Hina map and the Yosai note (ask first).

### After this plan (not in it)

- 3.1.0: remove the bundled `mongod`, the importer and the `mongodb`/`bson` dependencies.
- Kaizen and Shiori follow the same pattern.
