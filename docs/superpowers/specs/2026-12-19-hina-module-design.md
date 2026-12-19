# RoninArc as a Hina module: design (draft for the owner's review)

Status: draft v4 (Phase 0 results in section 11), 2026-12-19, branch `feat/hina-module` (off `main` 33091afa). Nothing is built. Written from `E:\Hina\docs\module-contract.md`,
`conformance-kit.md`, `E:\Hina\docs\module-guides\roninarc.md` (Part A shared rules, Part B RoninArc, including its tasks 4 and 4b added 2026-12-19) and a read of RoninArc 3.0.3.
**Owner decisions of 2026-12-19 are applied:** separate uuid migration set (4.1), reuse every screen including three.js, measured (4.3), the library moves **automatically in the background, with no export, file or import step for the person** (4.4), PC first and the phone later through a cloud Hina (5.9). Section 9 lists what is still open.

## 1. Intent and why

RoninArc is one of the products that will plug into Hina: one local Hina server (backend, AI service, one Postgres) shared by all modules, each
module in its own schema (decision note "Hina architecture decisions (15 Dec 2026)"). The owner wants RoninArc's library, play history, notes, reviews and
collections to live in that shared database, to be reachable by Hina's assistant through tools (search, add, set status, log playtime, suggest what to play), and
to have RoninArc's screens inside the Hina shell. Moving in is **opt-in** ("Use Hina"); everyone else keeps today's RoninArc.

## 2. Goals, non-goals, anti-goals

**Goals**
1. RoninArc passes the Hina conformance kit (C1 to C28 for the server; C29 to C32 for standalone and frontend) as module id `roninarc`.
2. Standalone RoninArc (desktop, phone, cloud) is unchanged for users: same login, own database, own sync. Its e2e suite (about 1,020 specs) stays green.
3. **Any** person who switches, today's accounts (including the owner's) and any account made later, has their existing library moved into Hina **by the apps themselves, in the background**: no export button, no file, no import screen. Nothing is lost, and the standalone data is left untouched (4.4).
4. Eight tools declared and implemented, with propose / confirm / undo for writes.

**Non-goals (this design)**
- Sync between standalone and Hina. In Hina mode there is one database; the sync engine is standalone-only.
- The Android app in Hina mode in the first release (decided 2026-12-19: the phone will later talk to Hina directly as a client of the one database, never through a second sync engine; see 5.9).
- Desktop-only abilities inside Hina (launching games, "scan this PC", Steam/Epic sign-in windows) until Hina offers a `desktop` capability. `launch_game` is declared with `requires: ["desktop"]` and is simply hidden. The screens that hold these buttons are still reused; the buttons are hidden where there is no desktop.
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

**Decided (owner, 2026-12-19): A, separate uuid columns in a separate Hina migration set**, (**Phase 0 spike passed, section 11**; the fallback below is not needed). If it had failed, fall back to generating the Hina client from a second schema file that differs only in native types (still one service layer).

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

**Decided (owner, 2026-12-19): A, reuse every screen:** Home (Hall), Library, Browse, Game page, Dashboard, Collections, Notes, Reviews, Recommendations and AI chat, Settings. Built in two steps so the first plugin loads early: (1) Library, Browse, Game page, Dashboard, Collections; (2) Home (Hall), Notes, Reviews, Recommendations, AI chat, Settings. Where a screen holds a desktop-only control (Launch, Scan PC games, store sign-in window, "installed on this PC" filtering) the control is hidden or disabled in Hina mode, and the screen explains why in one line; nothing is deleted from standalone. The Hall Home brings **three.js into the plugin** (owner decision 2026-12-19: include it and measure). Phase 0 measures, and the report states: the plugin's size (raw and gzip) with and without the Hall, the time to load it in the shell, and memory (the browser tab's JS heap and GPU/process memory) with the Hall open in the shell versus the standalone Home today as the baseline. Budgets are set from those numbers with the owner, not guessed now. three.js loads only when the Home route opens, so the other screens do not pay for it.

### 4.4 Moving an existing library into Hina: automatic, in the background

**Owner decision (2026-12-19):** the person never exports a file or runs an import. It happens by itself. This replaces the earlier "export file, then import" proposal.

**Owner decision, later the same day (matches `local-launch-plan.md`):** the launcher **asks once** ("Move your library to Hina?"). After a yes it moves silently in the background; after a no the person stays standalone. The importer itself is trigger-agnostic, and no launcher or prompt is built yet.

**Who it applies to:** every account that switches to Hina, the owner's and any later one, using the same code. A person who starts directly in Hina has nothing to move. People who never switch are unaffected.

**What the person does, and does not do.** They sign in with Hina once (they must, so Hina knows whose library this is; the standalone app uses Hina's "Sign in with Hina" flow, guide A8, already built on the Hina side). Everything after that is automatic and needs no action. I would keep one small status line in the app ("Moving your library to Hina... done") because a silent move that can fail must be able to tell the person; it asks for nothing. If you want even that line hidden, say so.

**How it works (Option D, push from the app that holds the data):**
1. **Link.** The standalone app (desktop; the same backend code also runs in the cloud) completes Sign in with Hina and keeps the tokens next to its other private data. It records which Hina user it is linked to.
2. **Move, in the background.** A background job in the standalone backend reads its own database read-only, in a fixed order (games, play sessions, notes, reviews, collections, activities, recommendation feedback, store ownership, profile), and sends it to the module in small batches (well under the host's 1 MB body limit, about 200 rows each) with the Hina access token. Each batch has a sequence number, so a dropped connection resumes where it stopped and a repeated batch changes nothing.
3. **Stage, verify, commit.** The module keeps the batches in a staging table (user-owned, `workspace_id` like any other). When the app says it is done it sends a manifest (row counts and a checksum per table). The module checks the staged rows against it and only then writes everything into the real tables **in one transaction**, keeping ids and `.exe` paths. A mismatch changes nothing and reports why. A run record per workspace makes a second run refuse. Staging is emptied afterwards.
4. **Never touches the source.** The standalone database is only read. After success the app records "moved" and offers Hina mode; the local copy stays as a backup until the person removes it. Nothing is deleted automatically.
5. **Edge cases decided now:** (a) the move only runs into a Hina workspace whose RoninArc data is empty; if the person already added games in Hina, nothing is merged silently, the app stops and says so (a merge by IGDB id would be a separate, explicit feature). (b) A move interrupted by closing the app resumes on the next start. (c) Offline or Hina not running: the job waits and retries, the app works normally meanwhile. (d) The cloud account (phone) is not touched.

**The owner's case.** Your library is on this PC and in the cloud, kept equal by sync. The PC is the source because only it has the `.exe` paths.

**Variant for a cloud Hina (later, with the phone, 5.9):** the same module endpoints receive the data. For a person whose library only lives in RoninArc Cloud, the push comes from the RoninArc Cloud backend (same job code, same read-only read) after the person signs in with Hina once from the RoninArc app or site. Still no files.

| Option | What | Verdict |
|---|---|---|
| A. Export file, then import | Person exports, then imports in Hina. | **Rejected by the owner**: manual steps. |
| B. Hina reads the standalone database directly | Host or module connects to the PC's embedded Postgres. | Breaks isolation (a module must not read outside its schema), and the PC database only runs while the app is open. Rejected. |
| C. Reuse the sync engine | Treat Hina as a sync target. | The guide says no; two live copies. Rejected. |
| **D. App pushes in the background (chosen)** | As above. | Needs Sign in with Hina in the standalone app (exists on the Hina side) and a few import endpoints in the module. Reuses the same read code the sync uses. |

**Settled with Hina (2026-12-19, `E:\Hina\docs\roninarc-reply.md`), replacing the push approach above:** Hina runs the import.
The product tells Hina where the source is and Hina calls `backend/src/hina/importLibrary.ts`; no product gets database credentials.
The call is designed with Hina's module installer. The launcher keeps the bundled Postgres running until the import ends, and its
one question says the phone stops following the library until phase L6.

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
- **Move to Hina (4.4):** module side `backend/src/hina/import.ts` with routes under `/import` (`POST /import/batch`, `POST /import/commit`, `GET /import/status`), a staging table and a per-workspace run record in the Hina migrations, commit in one transaction with counts and checksums. App side `backend/src/hina/link.ts` (Hina sign-in, token storage, link record) and `backend/src/hina/moveToHina.ts` (read-only batched reader reusing the sync serialiser, resume by sequence number, retry with backoff). Both are used by the owner's account and by any later account. These two files live in the standalone entry, not in the module router, so the module stays free of standalone-only code.

### 5.7 Frontend plugin
Built to `web/dist/plugin.js` + `plugin.css` (Vite config as in `modules-dev/dummy/web/vite.config.ts`), exporting `nav`, `routes`, `createApiClient(baseUrl, fetcher)`. Chakra is bundled in the plugin, its provider mounted under `#roninarc-root`, all CSS scoped to that id. Links come from `useAppPath()`. The API client uses `api.baseUrl` and `api.fetch` (the host adds the auth header); the standalone app keeps its own token flow behind the same client interface.

### 5.8 Phases (each ends with a green standalone e2e run and, from phase 2, the kit)
0. **Spikes (before anything else):** (a) Prisma 7 + uuid columns declared as varchar through `ctx.db.createPool`; (b) `schemas`/`@@schema("roninarc")` with the adapter's `schema` option under Hina's role and row-level security; (c) plugin build with Chakra scoped under one id loads in the Hina shell. Outcome decides 4.1 and 4.3 without any product change.
1. **Seams, no behaviour change:** config bridge, injectable `db()`, `ProfileStore`, `workspaceIdFor` split, `syncHooks`, `isUserId`. Standalone e2e must stay at the current level.
2. **Module:** `hina.module.json`, `createModule`, router, Hina migrations, `standalone.ts`, health; kit C1 to C16, C26 to C28 green.
3. **Tools:** eight tools, fixture, kit C17 to C25 green.
4. **Link and automatic move:** Sign in with Hina in the standalone backend, the batch reader and sender, the module's staging and commit, resume and retry; rehearsed end to end on a copy of the owner's real data (never the live databases) against the scratch Hina host, with a failure test at each stage (cut connection mid-move, wrong counts, second run, non-empty target).
5. **Plugin screens:** every screen, in the two steps of 4.3.
6. **Jobs:** provider resync on `ctx.jobs`.
7. **Report:** `docs/hina-conformance.md` (command, output, manual items C9, C22, C23, C31, C32), questions for Hina.
8. **Phone (later, after 1 to 7 work on the PC, through a cloud Hina):** see 5.9.

### 5.9 The phone (guide task 4b; owner decisions 2026-12-19)
**PC first; the phone waits until the PC module is complete.** The host the phone will reach is a **cloud Hina** (owner decision), not a tunnel. After a person switches, the Android app talks to that Hina instead of RoninArc Cloud: Sign in with Hina (OAuth code + PKCE, `packages/standalone-auth`) and the module routes at `/m/roninarc`. The phone then is a client of the one database; **no second sync engine**. Until then a switched person's phone library will not follow, and the app says so on sign-in; everyone who has not switched keeps the phone as it is. Work for later: a cloud Hina deployment (a Hina-side task), the mobile client's base URL and sign-in swap behind the existing API-client interface, registering the app's redirect URI with the Hina owner (`HINA_OAUTH_CLIENTS`), and the cloud variant of the move (4.4).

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
6. The move sends batches to module routes with the person's Hina access token. Is a module allowed to define import routes that accept larger totals across many requests (each under the 1 MB limit), and may it keep a staging table in its schema?
7. Can the standalone app register as an OAuth client for a local Hina (loopback redirect), and is one registration per install, or one per product, expected?

## 9. Decisions

**Settled by the owner on 2026-12-19:**
1. Ids: separate uuid migration set (4.1).
2. Screens: reuse every screen, three.js included, measured in Phase 0 (4.3).
3. Library move: automatic in the background, no export, file or import step, for every account that switches (4.4).
4. First-release scope: all screens (two steps) plus the eight tools; Steam/Epic sign-in, PC scan and Launch stay standalone until Hina has a `desktop` capability.
5. Order: spikes and no-behaviour-change prep now; module work after the owner's go.
6. Phone: after the PC module is complete, through a cloud Hina.

**Still open:**
- Whether a small "Moving your library... done" status line is acceptable (my call: yes, it only reports) or must be hidden.
- What the standalone desktop app does after a successful move: keep working on its local copy, or switch its screens to Hina (leaning: offer to open Hina, keep the local copy as a backup, decide before phase 4).

## 10. Left to the builder
File-by-file mechanics of the seams; the exact tool input schemas and example phrases; the parity test; the plugin build config; the export format details (reuse the sync serialiser); the final shape of `useAppPath()`.

## 11. Phase 0 results (2026-12-19; scratch work only, nothing in the product repo or in `E:\Hina` changed)

**(a) + (b) Prisma 7 with uuid columns, `roninarc` schema, row-level security: PASS.** A throwaway module (id `roninarc`) used RoninArc's real Prisma setup (Prisma 7.10.1, `@prisma/adapter-pg` 7.10.1, `pg` 8.23.1, `schemas = ["roninarc"]` with `@@schema`, ids `VarChar(24)`) and **kept the Prisma model declaring `user_id`/`workspace_id` as `String @db.VarChar(24)` while the Hina-mode SQL made them `uuid`**. Pool from `ctx.db.createPool(pg.Pool)`, `PrismaPg(pool, { schema: ctx.db.schema })`. The real conformance kit gave **21 passed, 0 failed, 11 skipped** (C1 to C5, C7, C11 to C14, C16 to C21, C24 to C28 pass; C6, C8, C9, C10, C15, C22, C23, C29 to C32 skipped by the kit). So the plan in 4.1 holds: one Prisma schema and one client serve both the standalone (varchar) and Hina (uuid) databases, and the Hina migration set can use uuid columns. Not exercised by me directly: an unfiltered `findMany` and an interactive `$transaction` under row-level security (the kit's cross-workspace and forged-write checks do pass, and Hina reports verifying both for Prisma 7.10); I will add those as tests in phase 2.

**Finding for the design:** the manifest schema requires a `standalone` block (`{ "supported": true, "port": <n> }`) that the draft in 5.1 did not list. Added to the phase 2 list.

**(c) Plugin build with Chakra v2 and three.js, measured.** Built from RoninArc's real `HallHome` (the whole Home with its imports), React and the router shared from the shell as the contract requires, Chakra, emotion and framer-motion bundled:

| Build | `plugin.js` raw | gzip |
|---|---|---|
| Home with three.js | 869 KB | 254 KB |
| Home without three.js (scene stubbed out) | 343 KB | 118 KB |
| **three.js cost** | **526 KB** | **136 KB** |

CSS 6 KB. The full standalone app bundle today is 1.59 MB raw, so the whole plugin, once all screens are in, should land near that. three.js only loads when the Home route opens if the Hall is split into its own chunk (not yet built; to do in phase 5).

Memory, in a real Chromium page (Playwright), sampled with the 3D scene running for 6 seconds, in software rendering (no GPU in the test, so system memory numbers are an upper bound; real GPUs use video memory instead):

| State | JS heap | Browser process memory (all processes) |
|---|---|---|
| Page with shared React only | 4.3 MB | 260 MB |
| + plugin with scoped Chakra mounted | 5.2 MB | 276 MB |
| + 3D scene running | 16.5 MB | 486 MB |
| after `dispose()` + 1.5 s | 17.0 MB | 465 MB |

So the Hall adds about **11 MB of JavaScript heap** and, in software rendering, about **210 MB of process memory**. Disposing freed little within 1.5 s; whether it is released later or leaks needs a check on a real GPU (open item for phase 5, with a repeat-open-and-close test).

**Style scoping with Chakra: works, with two small leaks.** With `ChakraProvider resetCSS={false} disableGlobalStyle cssVarsRoot="#roninarc-root"` nothing visible in the shell changed (heading margin, button font, box sizing, body margin and font all identical before and after). Chakra still sets its `--chakra-*` variables for `[data-theme]`, which matches `<html>`, so those variables exist globally, and it marks the page's colour mode on `html`/`body`. Neither changes how any shell element looks; both must be listed in the report (C31) and the shell's own CSS must not reuse the `--chakra-` prefix.

**Not done in phase 0:** loading the plugin inside Hina's real shell (a harness page stood in for it), and measuring the shell's own memory. Both belong to phase 5 and the owner's check.
