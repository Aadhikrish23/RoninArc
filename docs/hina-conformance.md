# RoninArc as a Hina module: report

Date: 2026-12-19. Branch `feat/hina-module` (not pushed, not merged). Guide: `E:\Hina\docs\module-guides\roninarc.md`.
Hina repo at `2dec4fa`, read only; nothing in `E:\Hina` was changed.

## 1. What is done

| Guide task | State |
|---|---|
| 1. Clean-PC install test of 3.0.0 | **Not done** (owner's item; no spare PC). The friend's install stands in for it. |
| 2. Schema | Done: `backend/hina/migrations/` (uuid `user_id`/`workspace_id`, per-workspace indexes, profile table, once-only import marker). No shared tables (RoninArc has no IGDB cache table). |
| 3. `createModule(ctx)` | Done: `backend/src/hina.ts`, `backend/src/hina/`. Config through `ctx.config`. No Sentry DSN key: the host owns error reporting. |
| 4. One-time import | Done, with no Hina database credentials: the module takes the library in batches (`backend/src/hina/import.ts`, routes under `/m/roninarc/import`, migration 003) and the standalone side sends it (`sendLibrary()` in `backend/src/hina/sendLibrary.ts`, developer CLI `importCli.ts`). **No trigger or Hina sign-in yet**: the launcher will ask once, sign in, then run it in the background (owner's decision). |
| 4b. Phone | Deferred: needs a cloud Hina the phone can reach. |
| 5. Tools | Done: the eight tools. `launch_game` is declared desktop-only and only refuses. |
| 6. Background work | Done: store resync is a `ctx.jobs` job per workspace. PC scan stays outside the router. |
| 7. Frontend plugin and fixture | Done: every screen, built by `npm run build:hina` in `frontend/` into `backend/web/dist/` (not committed). |

Standalone differences are injected by the entry point (config source, database client, profile store, workspace, sync hooks,
sign-in check, frontend host). Module code does not ask whether it runs inside Hina.

A real bug was found and fixed: Prisma merges `findUnique` calls made in the same tick into one query, which under
row-level security could hand one workspace's row to another (`backend/src/hina/noBatching.ts`).

## 2. Conformance results

Run from a scratchpad folder against a scratch Postgres on 55432:
`node <RoninArc>\backend\node_modules\tsx\dist\cli.mjs E:\Hina\packages\conformance\src\cli.ts E:\RoninArc\backend`
(`E:\Hina\node_modules\tsx` is not installed, so the backend's copy was used.)

**21 passed, 0 failed, 11 skipped.**

```
Passed:  C1 C2 C3 C4 C5 C7 C11 C12 C13 C14 C16 C17 C18 C19 C20 C21 C24 C25 C26 C27 C28
Skipped: C6 C8 (lint rules not shipped yet)  C9 C22 C23 (manual)  C10 (host leak report)
         C15 (needs a copy of real data)  C29 C30 (standalone shell/auth, later)  C31 C32 (frontend)
```

Manual items, my own answers (a person still has to review them):
- **C9:** the module router adds no helmet, CORS, rate limit or global middleware, and builds its pool only from `ctx.db.createPool`.
- **C22:** `search_games` returns IGDB text; it is marked untrusted. Please check the list of fields in `hina.module.json`.
- **C23:** no write is `auto`; adds and edits are `confirm`, removing is `secure`.
- **C31:** React and the router come from the shell; Chakra is bundled and scoped to `#roninarc-root`. Its `--chakra-*` variables and colour-mode attributes still reach `html`/`body`; no visible shell style changed.
- **C32:** 21 open/close cycles of Home: JS heap 6.9 to 9.2 MB and flattening, DOM and listener counts flat, no live WebGL context left.

Other checks: backend and frontend type checks clean; backend tests 281 passed, 0 failed, 5 skipped (with the scratch Postgres);
desktop backend bundle builds (10.6 MB); plugin 1,355 KB (420 KB gzip), CSS 36 KB, fonts 81 KB.
Browser end-to-end suite: 1024 passed, 1 failed out of 1025 (a keyboard-shortcut test; it passed 3 of 3 runs on its own, so a load flake).

## 3. Not verified
- A real running Hina host loading the module (the screens were checked in a harness that uses the built shell).
- A successful AI answer, live IGDB images, resync against a real connected store, Epic resync end to end.
- The import on real data, on a real Hina role, from Neon, from the PC's bundled Postgres, or from a PGlite folder another process holds.
- The packaged desktop app and installer built from this branch; phone widths; process memory inside the shell.

## 4. Local launch (report only; nothing built, `packages/local-launch` does not exist)

### 4.1 What starts the backend today, and where the check goes
- The launcher is `desktop/main.js`. In `app.whenReady()` it starts the bundled Postgres (`startEmbeddedPostgres`), then `startBackend`
  spawns `backend/dist/server.js` (built from `backend/src/server.ts`) on port 5000. The window loads `index.html` from disk.
- **The Hina check goes in `app.whenReady()`, before `startEmbeddedPostgres`.** In Hina mode: skip both, and load the Hina shell at
  the RoninArc screen instead of `index.html`.
- Order matters for one case: a person still on 2.x has their library in MongoDB. The move to Postgres must finish before any import into Hina.
- Also needed in the launcher: `will-navigate` currently blocks leaving the app's own pages, and `desktop/services/ipcGuards.js`
  accepts desktop calls only from the packaged page or the dev server. A Hina-served page would get **no** desktop features until
  the Hina origin is deliberately trusted. That is a security decision, to make in L5.

### 4.2 Base path `/m/<id>`
- Already handled. The plugin takes `basePath` for links (shell route `/roninarc`) and `api.baseUrl` + `api.fetch` for calls
  (`/m/roninarc`), through `frontend/src/shared/runtime/`. The standalone app keeps an empty base path.
- Electron would load the Hina shell, not RoninArc's own `index.html`.

### 4.3 Works only with RoninArc's own server or desktop app
| Feature | Why | In Hina mode today |
|---|---|---|
| Launch a game, pick or find an `.exe`, "installed on this PC", playtime tracking on exit | Electron IPC | Hidden |
| Scan PC games (Steam and Epic folders) | Electron IPC | Hidden |
| Connect Steam or Epic (sign-in windows) | Electron windows and OAuth callbacks | Hidden; resync works for connections that were imported |
| Phone and cloud sync (`/sync`, 60-second scheduler) | Standalone sync engine | Absent; **the phone stops following a switched library** |
| Own login, password reset, account deletion | Own `users` table | Hina's sign-in |
| Metadata enrichment at start-up, hourly database clean-up | `server.ts` timers | Not run; enrichment is not yet a `ctx.jobs` job |
| AI chat history | Kept in memory per process | Not kept across restarts, as standalone |
| Problem reports and auto-update | Desktop app | Unchanged in the desktop shell |

No WebSockets are used anywhere.

### 4.4 Importing an existing user's library, once
- **How it runs:** `sendLibrary({source, account?, baseUrl, getToken, fetch?, dryRun?, onProgress?})` reads the standalone database
  read only and pushes it to the module with the person's Hina access token. The launcher needs no database password of Hina's;
  Hina's sign-in (OAuth) is the launcher's job and is not built.
- **Routes** (signed-in person only; identity comes from the host, never from the body):
  `GET /import/status[?runId]` (imported or not, workspace empty or not, batches held, expected columns),
  `POST /import/batch {runId, seq, table, rows}` (`rows` is a JSON array as text; a repeat changes nothing),
  `POST /import/commit {runId, batches, tables:[{table, rows, checksum}], sourceKind, dryRun?}`,
  `DELETE /import` (abandon).
- **Source:** the PC's bundled Postgres (preferred, it alone has the `.exe` paths); for a phone-only person, their RoninArc Cloud account.
- **What moves:** games, store ownership, play sessions, notes, reviews, collections, activity, recommendation feedback, display name and
  store connections (including Epic tokens). Not moved: sync records, sessions, password data, quotas, deleted rows.
- **Removed games:** every reference must point inside the run, so play sessions, notes and reviews whose game was removed **stay
  behind**, and dead references in activity and collections are cleared. The result counts each. Standalone keeps the play sessions of
  a removed game, so total playtime in Hina can be lower.
- **Safety:** staged, then written in one transaction under row-level security; row counts and checksums; refuses a second import and a
  non-empty target; keeps ids. Fixed tables and columns, types checked, 1,000 rows and 950,000 characters per batch, 500,000 rows and
  128 MB per run. Staged rows are cleared on commit, on abandon and after a day (hourly job). No row value is logged or echoed.
- **Network:** resumes after a dropped connection (only missing batches are sent), waits out 429, asks for a new token once after a 401,
  refuses a plain-http address that is not this machine.
- **Size and time** (synthetic libraries, module and sender on this PC; no network delay, no rate limit):

@@SIZES@@

- **Risks:**
  1. Epic rotates refresh tokens: after a resync on one side, the other may need reconnecting.
  2. Changes made standalone after the import never follow. If Hina fails to start and the app falls back, the two libraries drift.
  3. The PC database only runs while RoninArc runs, so the launcher must start it to read it.
  4. The host's limit of 600 requests a minute per client is shared with the person's other requests; a very large library may be slowed.
  5. Row ids are unique across the whole Hina database (ours are random 64-bit plus time). An import that reuses an id already stored
     is refused without saying whose; a caller who already knew an id could learn that it exists.
  6. Store tokens sit in the staging table (unencrypted, as in the profile table) until the commit, at most a day.

## 5. Questions for Hina
1. Game covers: **answered** while this was being built (`MODULE_IMAGE_HOSTS` in `apps/host/src/host.ts` now allows `images.igdb.com` and `shared.akamai.steamstatic.com`). Other Steam image hosts are not listed; not checked in a running host.
2. `apps/host/src/db.ts` (about line 70): the pool picks the workspace at checkout, so an ORM that merges queries can cross workspaces. Please document this or test it in the kit.
3. `apps/host/src/db.ts` (about line 257): can a job run for one workspace instead of looping over all?
4. `apps/host/src/jobs.ts` (about line 86): an enqueued job inherits the request's context. Is that guaranteed for a cloud runner?
5. `apps/host/src/db.ts` (about line 267): should pools default to UTC? The module sets it itself.
6. `apps/shell/src/modules.ts` (lines 13 to 23): modules get no user name. Can one be passed?
7. `apps/shell/src/main.tsx` (line 13): `HinaShared.ReactDOM` has no `createRoot`. Intended?
8. Should the MCP server list desktop-only tools such as `launch_game`?
9. When will `@hina/contract` be published? A copy is in `backend/src/hina/contract.ts`.
10. Local launch: (settled for RoninArc) the product sends its library to module routes with a Hina token. Is that the pattern you want for every product, and is a module-owned staging table acceptable?
11. Local launch: the plan says data moves only after a yes; the owner wants one yes and then a silent move. Please keep both in step.
