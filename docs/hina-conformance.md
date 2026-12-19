# RoninArc as a Hina module: report

Date: 2026-12-19. Branch `feat/hina-module` (not pushed, not merged). Guide: `E:\Hina\docs\module-guides\roninarc.md`.
Hina repo at `2dec4fa`, read only; nothing in `E:\Hina` was changed.

## 1. What is done

| Guide task | State |
|---|---|
| 1. Clean-PC install test of 3.0.0 | **Not done** (owner's item; no spare PC). The friend's install stands in for it. |
| 2. Schema | Done: `backend/hina/migrations/` (uuid `user_id`/`workspace_id`, per-workspace indexes, profile table, once-only import marker). No shared tables (RoninArc has no IGDB cache table). |
| 3. `createModule(ctx)` | Done: `backend/src/hina.ts`, `backend/src/hina/`. Config through `ctx.config`. No Sentry DSN key: the host owns error reporting. |
| 4. One-time import | Engine and developer CLI done (`backend/src/hina/importLibrary.ts`, `importCli.ts`). **No trigger yet**: the launcher will ask once, then run it in the background (owner's decision). |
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
- **Source:** the PC's bundled Postgres (preferred, it alone has the `.exe` paths); for a phone-only person, their RoninArc Cloud account.
  The source is read only.
- **What moves:** games, store ownership, play sessions, notes, reviews, collections, activity, recommendation feedback, display name and
  store connections (including Epic tokens). Not moved: sync records, sessions, password data, quotas, deleted rows.
- **Safety:** one transaction, row counts and checksums, refuses a second run and a non-empty target, keeps ids.
- **Size and time** (synthetic libraries):

| Games / sessions | From Postgres | From PGlite | Data moved | Stored in Hina |
|---|---|---|---|---|
| 100 / 2,000 | 0.6 s | 2.9 s | 1 MB | 1.2 MB |
| 500 / 20,000 | 2 s | 8 s | 9 MB | 7 MB |
| 2,000 / 100,000 | 7 s | 111 s | 44 MB | 33 MB |

- **Risks:**
  1. The engine writes straight into Hina's database, so the launcher needs database credentials it should not have. **Decide before L5:**
     Hina runs the import for the product, or the product pushes through module routes.
  2. Epic rotates refresh tokens: after a resync on one side, the other may need reconnecting.
  3. Changes made standalone after the import never follow. If Hina fails to start and the app falls back, the two libraries drift.
  4. The PC database only runs while RoninArc runs, so the launcher must start it to read it.

## 5. Questions for Hina
1. `apps/host/src/host.ts` (about line 244): the default `helmet()` content policy (`img-src 'self' data:`) blocks every IGDB cover. Can `https://images.igdb.com` be allowed, or can a module declare its image hosts?
2. `apps/host/src/db.ts` (about line 70): the pool picks the workspace at checkout, so an ORM that merges queries can cross workspaces. Please document this or test it in the kit.
3. `apps/host/src/db.ts` (about line 257): can a job run for one workspace instead of looping over all?
4. `apps/host/src/jobs.ts` (about line 86): an enqueued job inherits the request's context. Is that guaranteed for a cloud runner?
5. `apps/host/src/db.ts` (about line 267): should pools default to UTC? The module sets it itself.
6. `apps/shell/src/modules.ts` (lines 13 to 23): modules get no user name. Can one be passed?
7. `apps/shell/src/main.tsx` (line 13): `HinaShared.ReactDOM` has no `createRoot`. Intended?
8. Should the MCP server list desktop-only tools such as `launch_game`?
9. When will `@hina/contract` be published? A copy is in `backend/src/hina/contract.ts`.
10. Local launch: how should a product run its one-time import without database credentials (risk 1 above)?
11. Local launch: the plan says data moves only after a yes; the owner wants one yes and then a silent move. Please keep both in step.
