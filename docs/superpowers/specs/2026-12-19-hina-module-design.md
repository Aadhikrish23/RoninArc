# RoninArc as a Hina module: design (draft for the owner's review)

Status: draft, 2026-12-19, branch `feat/hina-module` (off `main` 33091afa). Nothing is built. Written from `E:\Hina\docs\module-contract.md`,
`conformance-kit.md`, the "Hina module guide: RoninArc" (Part A shared rules, Part B RoninArc) and a read of RoninArc 3.0.3.
Sections marked **Proposed** are my calls, not decisions; section 9 lists what only the owner can decide.

## 1. Intent and why

RoninArc is one of the products that will plug into Hina: one local Hina server (backend, AI service, one Postgres) shared by all modules, each
module in its own schema (decision note "Hina architecture decisions (15 Dec 2026)"). The owner wants RoninArc's library, play history, notes, reviews and
collections to live in that shared database, to be reachable by Hina's assistant through tools (search, add, set status, log playtime, suggest what to play), and
to have RoninArc's screens inside the Hina shell. Moving in is **opt-in** ("Use Hina"); everyone else keeps today's RoninArc.

## 2. Goals, non-goals, anti-goals

**Goals**
1. RoninArc passes the Hina conformance kit (C1 to C28 for the server; C29 to C32 for standalone and frontend) as module id `roninarc`.
2. Standalone RoninArc (desktop, phone, cloud) is unchanged for users: same login, own database, own sync. Its e2e suite (about 1,020 specs) stays green.
3. An owner who opts in can move an existing library into Hina once, with nothing lost and the standalone data left untouched.
4. Eight tools declared and implemented, with propose / confirm / undo for writes.

**Non-goals (this design)**
- Sync between standalone and Hina. In Hina mode there is one database; the sync engine is standalone-only.
- The Android app in Hina mode (stays standalone, cloud only).
- Desktop-only abilities inside Hina (launching games, "scan this PC", Steam/Epic sign-in windows) until Hina offers a `desktop` capability. `launch_game` is declared with `requires: ["desktop"]` and is simply hidden.
- Moving the AI assistant to Hina's Python service. RoninArc's own Node assistant stays inside the module first.
- Sign in with Hina for standalone clients (guide section A8): optional, later.

**Anti-goals (a failure even if the kit passes)**
- A change that makes the desktop installer, the bundled Postgres start-up, crash-report scrubbing, sync or the phone app behave differently.
- Two copies of business logic (one for standalone, one for Hina). Both modes run the same services.
- Touching `E:\Hina`, pushing, or merging without the owner's yes.

## 3. What exists today (relevant facts, checked in the code)

- **Layout:** Express app in `backend/src/app.ts` mounting `/auth /game /igdb /dashboard /review /collection /activity /play-session /notes /recommendations /provider /ai /sync /logs`, with helmet, CORS, rate limits, body parser, 404 and error handler inline. Prisma 7 + `pg`, schema `roninarc`, generated client in `backend/src/generated/prisma` (already its own folder).
- **Ids:** every row id and every `user_id` and `workspace_id` is a 24-hex string, `varchar(24)`. `isId()` (24-hex check) guards 37 `userId` uses.
- **Workspaces already exist** (added in the Postgres move): `workspace_id` is on every user table and always filled through one function, `workspaceIdFor(userId)` (`db/workspace.ts`). It is not on the sync wire, so it is purely local.
- **User-owned tables:** games, epic_ownerships, play_sessions, notes, reviews, collections, activities, recommendation_feedbacks (plus daily_usages, the cloud AI quota). **Standalone-only tables:** users, workspaces, refresh_tokens, password_resets, link_codes, tombstones, sync_links, sync_intents, meta. There is **no IGDB cache table** (IGDB is read live), so `sharedTables` is empty.
- **The `users` table carries more than login:** display name, email, the Steam/Epic connection data (`providers` JSON), `personalWorkspaceId`, `tokensValidAfter`, `phoneLinkedAt`. Six files read or write it (`authService`, `passwordReset`, `tokenCutoff`, `userStore`, `workspace`, `localSync`).
- **Config:** 69 `process.env` reads in 25 files (AI keys, IGDB, Steam, Resend, Sentry, runtime mode flags). The kit forbids them in module code (C8).
- **Identity:** `authMiddleware` verifies RoninArc's own JWT and sets `req.user = {id, name}`; every route file reads `req.user.id`.
- **Frontend:** React 19 + Chakra v2, `HashRouter`, 54 hard-coded navigation sites, Electron-only calls behind `canLaunchGames()`, a three.js Home ("Hall").
- **Migrations:** hand-written SQL, bundled into `migrations.generated.ts`, creating the `roninarc` schema and using qualified names.
- **Reference:** Akiba's branch (`E:\Akiba-hina`, `feat/hina-module`) already passes the kit (21 passed, 0 failed) with: `hina.module.json` at the repo root, `apps/api/src/hina.ts` + `hina/` folder, Prisma-style migrations that add `workspace_id uuid`, a **trigger that pins `workspace_id` on insert** so standalone inserts needed no change, a mirror user row, a plugin build (`plugin.js` + scoped `plugin.css`), and a one-time account importer. I copy that shape where it fits.

## 4. The hard parts, and the options

### 4.1 `user_id` and `workspace_id` are 24-hex text; Hina's are uuids

The kit needs `workspace_id uuid not null`. Hina's `userId` is a uuid too.

| Option | What | Trade-off |
|---|---|---|
| **A. Two migration sets, one Prisma schema** | Standalone migrations stay as they are. A separate Hina migration set creates the same tables with `user_id uuid` / `workspace_id uuid` (ids of rows stay 24-hex text). Prisma types are `String` either way, so one client and one set of services serve both. | No change for standalone users. Two SQL files to keep in step (a test compares the columns). Needs a spike: does Prisma 7 with the `pg` adapter accept uuid columns declared `VarChar(24)` in the schema? |
| B. Change standalone to uuid too | Convert 24-hex ids and workspace ids to uuid in the standalone databases (PC, cloud, phone sync). | Touches every installed database and the sync format. Rejected: too much risk for no user benefit. |
| C. Separate Prisma schema and client for Hina | Hina's own `schema.prisma`. | Duplicates every service query or forks the code. Rejected: breaks the "one copy of logic" anti-goal. |

**Proposed: A**, after a half-day spike that proves the Prisma/uuid point on the real Hina scratch database. If the spike fails, fall back to generating the Hina client from a second schema file that differs only in native types (still one service layer).

### 4.2 Where the user's profile and store connections live

Hina owns users, passwords and tokens. RoninArc's `users` row also holds the Steam/Epic connection and display name.

**Proposed:** a small `ProfileStore` interface (`getProviders`, `setProviders`, `displayName`) with two implementations: standalone reads the `users` table as today; Hina mode uses a new `profile` table (`user_id`, `workspace_id`, `display_name`, `providers`). The six files above go through it. `workspaceIdFor(userId)` gets the same split: standalone looks it up as today; Hina mode returns the workspace of the current request (an `AsyncLocalStorage` set by the router's first middleware from `getAuth`) or, in a job, the one given by `forEachWorkspace`.

### 4.3 How the screens get into the shell

The shell loads a built `plugin.js` that shares its React and router; styles must be scoped (no global resets); every link built from `basePath`.

| Option | What | Trade-off |
|---|---|---|
| **A. Reuse the existing pages** | Build the existing library, browse, game, dashboard, collections and AI chat pages as a plugin. Replace the 54 hard-coded paths with one `useAppPath()` helper. Bundle Chakra inside the plugin with all CSS scoped under `#roninarc-root`. Drop the Electron-only parts and the 3D Home in plugin mode (land on Library). | Most of the product's UI arrives with real behaviour and its existing tests. Largest piece of work; Chakra/emotion scoping and the `HashRouter` to shell-router change are the risks. |
| B. New thin screens | A small new set of screens written for the plugin. | Fast to start, but a second UI to maintain and it looks different from RoninArc. |
| C. iframe the standalone app | Embed the whole app. | Violates C31 (links, scoping, unmount) and double sign-in. Rejected. |

**Proposed: A, in two steps:** first Library + Browse + Game page + Dashboard (read and edit), then Collections, Notes, Reviews, AI chat. The Hall Home, Settings (store sign-in) and PC scan stay standalone.

### 4.4 Moving an existing library into Hina

The guide says the sync engine is not used in Hina mode; the owner's note says the library moves in once.

| Option | What | Trade-off |
|---|---|---|
| **A. Export file, then import into Hina** | The standalone backend gets an "Export my library" function (the sync format already serialises every row). A one-time importer (modelled on Akiba's `importUser`) reads the file and inserts into the `roninarc` schema for the signed-in Hina user: keeps ids, maps `user_id`/`workspace_id`, upserts by id (safe to run twice), `--dry-run`, row counts checked, nothing in the standalone database is changed. | Simple, offline, testable on a copy. One extra step for the person. |
| B. Standalone talks to Hina directly | A "Use Hina" button that pushes rows over HTTP. | Needs Sign in with Hina on the client (not built); more moving parts. Later, on top of A. |
| C. Reuse the sync engine | Treat Hina as a sync target. | The guide says no; it would keep two copies live. Rejected. |

**Proposed: A.** B can be added once "Sign in with Hina for standalone clients" is in use.

## 5. Design (with the proposals applied)

### 5.1 Packaging
Module folder = `backend/` (like Akiba's repo root, but RoninArc's server lives in `backend/`):
```
backend/hina.module.json        id "roninarc", server.entry "dist/hina.js", database.schema "roninarc", migrations "hina/migrations", sharedTables []
backend/hina.conformance.json   fixture (read tool, write tool, list route, write route, error route, config)
backend/src/hina.ts             createModule(ctx)
backend/src/hina/*              config bridge, auth bridge, profile store, tools, jobs, importer
backend/hina/migrations/        Hina-mode SQL (section 5.3)
backend/web-plugin/             plugin build (section 5.7)
backend/src/standalone.ts       today's server.ts logic: builds a ctx from process.env and the real login, then the same createModule routes plus the standalone-only routes
```
`requires: ["jobs"]` now (`ai`, `files` only if used); `config` lists the keys the module reads (IGDB, Steam, AI keys), with `secret` flags.

### 5.2 Entry point and routes
`createModule(ctx)` builds a Prisma client from `ctx.db.createPool(pg.Pool)` and `PrismaPg(pool, { schema: ctx.db.schema })`, injects it into `db()` (today's `db()` becomes injectable, default behaviour unchanged), sets the config bridge from `ctx.config`, and returns:
- `router`: **only** game, igdb, dashboard, review, collection, activity, play-session, notes, recommendations, provider (store resync), ai. First middleware: `req.user = { id: getAuth(req).userId }` and the workspace context. Route files stay as they are.
- **Not in the module router (standalone entry only):** auth, password, sync, logs, e2e hook, docs, rate limits, helmet, CORS, `/health`, the cloud AI quota.
- `tools`, `health()` (`select 1`), `onShutdown()` (disconnect, stop timers).

**Config bridge:** a tiny `shared/config.ts` (`get(key)`), filled by `process.env` in standalone and from `ctx.config` in Hina mode. The 69 `process.env` reads move to it, so no module file reads `process.env` (C8). Runtime-mode flags (`ELECTRON_EMBEDDED`, `CLOUD_MODE`) become config values set by the standalone entry only.

### 5.3 Hina-mode schema
Plain, forward-only SQL (each file one transaction, no `CREATE SCHEMA`, unqualified names): `games`, `epic_ownerships`, `play_sessions`, `notes`, `reviews`, `collections`, `activities`, `recommendation_feedbacks`, `profile`. Each user table: `workspace_id uuid not null`, `user_id uuid not null`, row ids stay 24-hex text, an index starting `(workspace_id, ...)`, and uniques made per workspace (`unique (workspace_id, user_id, igdb_id)` is **not** added: today there is deliberately no such unique, the owner has real duplicates). Omitted: users, workspaces, refresh_tokens, password_resets, link_codes, tombstones, sync_*, meta, daily_usages. The backfill is the importer (section 5.6), because there is nothing to backfill inside a fresh schema; the kit's backfill check (C15) is answered with that (question for Hina, 8.2).

Services that record deletions for sync go through a `syncHooks` seam: standalone writes a tombstone as today, Hina mode does nothing.

### 5.4 Ids
`isId()` stays for entity ids. A new `isUserId()` accepts 24-hex or uuid and replaces the 37 `userId` guards. Entity ids keep being generated by `newId()`.

### 5.5 Tools

| Tool | effect / risk | Backed by | Notes |
|---|---|---|---|
| `roninarc.search_games` | read / auto | IGDB search + library match | text fields `untrusted` |
| `roninarc.recent_activity` | read / auto | activity module | title, kind, time |
| `roninarc.suggest_next` | read / auto | the personal recommendation engine (3.0.1) | picks with a reason built from the user's own data |
| `roninarc.add_game` | write / confirm, undoable | `addGameToLibrary` | description built by code: "Add X to your library as Plan" |
| `roninarc.set_status` | write / confirm, undoable | `updateGame` | |
| `roninarc.log_playtime` | write / confirm, undoable | past play sessions | |
| `roninarc.remove_game` | write / secure, undoable | `deleteGame` | deletes data |
| `roninarc.launch_game` | write / confirm, `requires: ["desktop"]` | none in Hina | declared only; hidden until a `desktop` capability exists |

Each has at least 3 `examples`. The library lookup uses the tolerant title match from 3.0.2 (series names, any status).

### 5.6 Jobs and the library move
- Steam/Epic resync becomes a `ctx.jobs` handler (`roninarc.provider-resync`, per workspace through `forEachWorkspace`, safe to run twice) and `POST /provider/:id/resync` enqueues it in Hina mode. **Sign-in to a store needs a desktop window**, so the first release lets Hina mode resync only stores already connected (connection data arrives with the import) and leaves connecting to the standalone app.
- `importer`: `backend/src/hina/importUser.ts` + CLI. Input: the export file; output: rows in the Hina schema for the signed-in user's workspace, ids kept, run in one transaction, upsert by id, `--dry-run`, counts compared to the file, report printed. The standalone data is read-only to it.

### 5.7 Frontend plugin
Built to `web/dist/plugin.js` + `plugin.css` (Vite config as in `modules-dev/dummy/web/vite.config.ts`), exporting `nav`, `routes`, `createApiClient(baseUrl, fetcher)`. Chakra is bundled in the plugin, its provider mounted under `#roninarc-root`, all CSS scoped to that id. Links come from `useAppPath()`. The API client uses `api.baseUrl` and `api.fetch` (the host adds the auth header); the standalone app keeps its own token flow behind the same client interface.

### 5.8 Phases (each ends with a green standalone e2e run and, from phase 2, the kit)
0. **Spikes (before anything else):** (a) Prisma 7 + uuid columns declared as varchar through `ctx.db.createPool`; (b) `schemas`/`@@schema("roninarc")` with the adapter's `schema` option under Hina's role and row-level security; (c) plugin build with Chakra scoped under one id loads in the Hina shell. Outcome decides 4.1 and 4.3 without any product change.
1. **Seams, no behaviour change:** config bridge, injectable `db()`, `ProfileStore`, `workspaceIdFor` split, `syncHooks`, `isUserId`. Standalone e2e must stay at the current level.
2. **Module:** `hina.module.json`, `createModule`, router, Hina migrations, `standalone.ts`, health; kit C1 to C16, C26 to C28 green.
3. **Tools:** eight tools, fixture, kit C17 to C25 green.
4. **Importer and export:** export button/endpoint in standalone, importer with dry run, rehearsed on a copy of the owner's real data (never the live databases).
5. **Plugin screens:** Library, Browse, Game page, Dashboard first; then Collections, Notes, Reviews, AI chat.
6. **Jobs:** provider resync on `ctx.jobs`.
7. **Report:** `docs/hina-conformance.md` (command, output, manual items C9, C22, C23, C31, C32), questions for Hina.

## 6. Testing

- Standalone e2e (`e2e/`, about 1,020 specs), backend unit tests and `test:pg` stay green at every phase.
- A new test builds `createModule` with a fake `ctx` and runs the same service logic.
- The kit: `pwsh E:\Hina\scripts\dev-db.ps1 start`, then `corepack pnpm --filter @hina/conformance check E:/RoninArc/backend`.
- A parity test compares the standalone and Hina migration column sets, so they cannot drift apart.
- Importer: unit tests with a small fixture, then a rehearsal on a copy of `E:\RoninArc-backups\2026-12-15\` data (read-only backup; secrets are never printed or committed).
- All tests that could reach the network or a real cloud use the existing stubs: nothing contacts `roninarc-cloud.onrender.com`.

## 7. Risks

| Risk | Mitigation |
|---|---|
| Prisma 7 + uuid-typed columns / multi-schema under row-level security | Phase-0 spikes; fallback in 4.1 |
| 69 `process.env` reads, 37 id guards, 6 `users`-table callers: a regression in standalone | Phase 1 changes only seams, with the full standalone suite after each |
| Chakra/emotion styles leak into the shell, or the plugin double-bundles React | Phase-0 spike (c); scope under one id; the shell's React is shared |
| Store sign-in and PC scan cannot work without a desktop | Declared standalone-only for now; the resync of connected stores works |
| The kit's C8 lint may also scan `standalone.ts` | Question 8.1 |
| The installer must keep starting its own Postgres and Sentry must keep scrubbing | Nothing in the desktop code is touched; the desktop tests and the packaged-app smoke test run at the end of every phase |

## 8. Questions for Hina (to send with the report, not to work around)
1. Does the C8 "no `process.env`" check cover only `server.entry`'s import tree, or the whole module folder? `standalone.ts` must read the environment.
2. C15 (backfill) on a fresh Hina schema: is "the importer" an acceptable answer, since a module's migrations cannot see the standalone database?
3. Where does a local Hina get the IGDB, Steam and AI keys? RoninArc's desktop app gets them per install from a key proxy ("keygate"); should the host hold them in `ctx.config`, or do we point the module at the proxy?
4. Does the host expose the request's workspace to code that runs below the router (services use an async context)? Or must every call receive `auth`?
5. Is there a plan for a `desktop` capability (launch game, PC scan, store sign-in window)?

## 9. Decisions needed from the owner
1. **Ids (4.1):** proceed with two migration sets (A), conditional on the spike?
2. **Screens (4.3):** reuse the existing pages in two steps (A), landing on Library, with the 3D Home and Settings staying standalone?
3. **Library move (4.4):** export file plus one-time importer (A)?
4. **Scope of the first mount:** is "Library, Browse, Game page, Dashboard plus the eight tools" enough for the first release into Hina, with Steam/Epic sign-in and PC scan left standalone?
5. **Order:** the guide says RoninArc mounts fifth, after Akiba proves the contract. Akiba passes the kit (21 passed, 0 failed) and runs in the real host, so I propose starting with phase 0 and 1 now (they change nothing for users), and holding phase 2 onward for your go.

## 10. Left to the builder
File-by-file mechanics of the seams; the exact tool input schemas and example phrases; the parity test; the plugin build config; the export format details (reuse the sync serialiser); the final shape of `useAppPath()`.
