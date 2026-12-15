# Gate A: the packaged app on PGlite (2026-12-15)

Task 4 of `docs/postgres-migration-plan.md`. The built app (`desktop/dist/win-unpacked/RoninArc.exe`, version 2.3.0 code on branch
`postgres-migration`) was run beside the owner's installed 2.3.0, with its own data folder (`E:\RoninArc-gate-a\userdata-*`), backend
port 5201 and mongod port 27218. The NSIS installer was built but never run. In this build Mongo is still started (the modules have not moved
yet), so the app currently carries both databases; the numbers below say which parts are which.

## Verdict: FAIL on one criterion (backend memory). Stop and ask the owner.

| Criterion | Limit | Measured | Result |
|---|---|---|---|
| First start (empty `pgdata`) to `/health` | under 10 s | whole app 8.8 / 6.4 / 5.9 s (mean 7.0 s); backend alone 5.1 / 4.8 / 4.8 s | pass |
| Warm start vs 2.3.0 | no more than 1 s slower | backend alone 1.61 / 1.33 / 1.30 s (mean 1.42) vs 2.3.0 0.82 / 0.59 / 0.63 s (mean 0.68): +0.74 s on the mean (+1.03 s worst pair) | pass, narrowly |
| Backend memory (RSS) | no more than 2.3.0 backend + mongod = 167 MB | backend 303 to 374 MB (see below), a further 119 to 131 MB for the mongod still running | **FAIL** |
| Backup round trip | works | `dumpDataDir` then restore into a new folder, which then starts | pass |
| Antivirus prompt | none | none seen (Defender real-time protection on, no detections or events in the 3 hours of testing) | pass, with a caveat |

Caveat on the last row: the unsigned installer was not run (ruling: it could replace the owner's install), so any SmartScreen or
installer-time scan prompt is untested. The unpacked exe, the bundled `pglite.wasm` and the new files raised nothing.

## Step 1: baseline (installed 2.3.0 at `D:\games\RoninArc`, read only)

Windows working set (what Task Manager calls memory) of the running processes, read with `Get-Process` / `Get-CimInstance`:

| Process | Working set | Private bytes |
|---|---|---|
| Backend (`RoninArc.exe ... resources\backend\dist\server.js`, PID 11124) | 118.1 MB | 137.5 MB |
| Its `mongod` (port 27018, PID 21084) | 49.3 MB | 146.1 MB |
| Together | **167.4 MB** | |

Backend start time of 2.3.0, measured the same way as the new one (the installed exe as Node, `server.js`, my own mongod on 27118 with an empty
database, 3 runs): `/health` after 815 / 586 / 632 ms; idle RSS 135.7 / 135.3 / 135.6 MB; 142 MB after the Library and Dashboard requests.
(That backend runs a little larger when started fresh than the owner's long-running one measured above.)

## Steps 3 and 4: the new build

All numbers are three runs; RSS is working set read 8 s after `/health` (idle) and 2 s after a sign-up plus the requests the UI makes for
Library and Dashboard (`/game`, `/collection`, `/dashboard/overview`, `/recommendations`).

Whole app (Electron + mongod + backend), time from process start to `/health`, and the backend process inside it:

| Run | `/health` | Backend idle | Backend after Library + Dashboard | mongod idle |
|---|---|---|---|---|
| First start 1 (empty folder) | 8,791 ms | 371.8 MB | 373.7 MB | 128.9 MB |
| First start 2 | 6,399 ms | 370.1 MB | 371.9 MB | 127.7 MB |
| First start 3 | 5,919 ms | 371.0 MB | 373.1 MB | 129.3 MB |
| Warm start 1 | 4,408 ms | 335.6 MB | 339.9 MB | 121.0 MB |
| Warm start 2 | 3,407 ms | 338.9 MB | 339.3 MB | 119.4 MB |
| Warm start 3 | 3,774 ms | 336.0 MB | 337.0 MB | 118.8 MB |

The first of the first starts (8.8 s) was also the first launch of the freshly built exe; it is the one to watch against the 10 s limit.
There is no whole-app 2.3.0 figure: 2.3.0 cannot be started beside the owner's copy (it has no data-folder override), so the warm-start comparison
uses the backend alone, which is the only part that changed (Electron start and mongod are the same code).

Backend alone (new bundle, exe as Node, my own mongod on 27119):

| Run | `/health` | RSS idle | RSS after Library + Dashboard |
|---|---|---|---|
| First start 1 / 2 / 3 (empty `pgdata`) | 5,120 / 4,819 / 4,779 ms | 326.8 / 335.7 / 328.2 MB | 327.5 / 336.5 / 328.4 MB |
| Warm start 1 / 2 / 3 | 1,614 / 1,334 / 1,303 ms | 303.4 / 303.6 / 303.7 MB | 302.4 / 305.1 / 304.8 MB |

Where the memory is: a bare Node process with only PGlite started and one `select 1` goes from 37 MB to 256 MB RSS. PGlite (Postgres compiled to
WebAssembly, in process) costs about 220 MB by itself, so the backend cannot fit in 167 MB while it hosts the database. Even after the mongod is removed
(Task 13), the backend with PGlite is 1.8 to 2.2 times the 2.3.0 backend + mongod. Library and Dashboard add only 1 to 5 MB; the cost is the engine, not the data.
The app's total today is about 450 to 500 MB for backend + mongod, until Mongo is removed.

Request times on the new backend were the same as on 2.3.0 (all 6 requests 5 to 70 ms).

Installer size (`desktop/dist/RoninArc-Setup-2.3.0.exe`, built, not run): **127,025,954 bytes (121.1 MiB)**. 2.2.0's installer is 121,948,699 bytes (116.3 MiB),
the "116 MB" in the plan: +5.1 MB (+4.2 %). The unpacked app is 421 MB. PGlite adds 16 MB on disk to the install (`resources/backend/dist/node_modules/@electric-sql/pglite`:
`pglite.wasm` 9.5 MB, `pglite.data` 6.3 MB, `initdb.wasm`, the CommonJS entry); `server.js` is 11.6 MB.

Backup round trip (PGlite `dumpDataDir("gzip")` on the 40 MB `pgdata` folder after a marker row was added): dump 0.9 s, 4,714,400 bytes; restore into a new
folder 2.2 s, with both migrations and the marker row intact; the backend then started on the restored folder (`/health` in 1.2 s) and left the data unchanged.

## What the build needed

- `@electric-sql/pglite` is external to the esbuild bundle and copied (6 files, 16 MB) to `desktop/backend-bundle/node_modules/@electric-sql/pglite`; an
  `extraResources` entry puts it at `resources/backend/dist/node_modules/...` next to `server.js`. The bundle is in `extraResources`, not in the asar, so no
  `asarUnpack` is needed. Only `dist/index.cjs`, the two wasm files, `pglite.data`, `package.json` and the licence are shipped (the ESM copies, source maps, types and
  about 20 optional extension archives are left out).
- Prisma 7's generated client needs no runtime file: its query-compiler wasm is a base64 module that esbuild inlines into `server.js`.
- `main.js` passes `PGLITE_DIR=<userData>\pgdata` (and an empty `DATABASE_URL`, which would otherwise win over it).
- Test-only overrides, all unset in normal use: `RONINARC_USER_DATA` (set before the single-instance lock, which is per data folder),
  `RONINARC_BACKEND_PORT`, `RONINARC_MONGO_PORT`. The UI is built for `http://localhost:5000`, so the main window passes the port to the preload, which exposes
  `electronAPI.backendUrl`; `frontend/src/shared/api/config.ts` uses it when present. Checked on the running build through the debugger: the UI's sign-in call
  went to `http://localhost:5201/auth/login` and showed the backend's real "Wrong email or password".
- `backend/src/db/e2eHook.ts` refuses the test-only SQL route when `ELECTRON_EMBEDDED=1`; a unit test and an e2e check (the embedded-mode backend is started
  with `E2E_SQL_HOOK=1` and still answers 404) cover it.

## Proposed next step

Backend memory fails the gate. Per the plan, the fallback to propose is a bundled real Postgres (`embedded-postgres` binaries, started as a child process like mongod
today) with the same Prisma code. Its memory and installer cost have not been measured here and would need the same three-run test before the owner decides. The alternative
is to accept PGlite's cost: once Task 13 removes mongod, the app would be about 340 to 375 MB against 2.3.0's 167 MB (170 to 205 MB more). That is the owner's call.
