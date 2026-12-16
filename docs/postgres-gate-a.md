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

## Spike: bundled real Postgres (2026-12-15)

Gate A failed on backend memory, so the owner asked for the alternative to be measured: the `embedded-postgres` binaries (PostgreSQL 17.12, already a devDependency of
the backend) started by the Electron main process as their own child process, like mongod, with the backend connecting over TCP through Prisma's `pg` adapter (the
cloud path). Throwaway spike, nothing in `backend/src`, `desktop/`, `frontend/` or `e2e/` changed; scripts, raw JSON and data are in `E:\RoninArc-gate-a\pg-spike\`
(not committed); the full report is `.superpowers/sdd/2026-12-15-postgres-migration/pg-spike-report.md`.

**Method.** Binaries copied out of `node_modules` (103 MB) and trimmed (51 MB); postgres.exe started directly (stderr to a log file), 127.0.0.1 only, scram password,
tuned `-c` flags (shared_buffers 16 MB, max_connections 20, work_mem 2 MB, autovacuum on with 1 worker, no parallel workers, no logical replication launcher, wal_level
minimal, wal 32 to 128 MB), stopped with `pg_ctl stop -m fast`. The real packaged bundle `desktop/backend-bundle/server.js` ran under Electron-as-Node with `DATABASE_URL`
(migrations through the backend's own `initDb`), next to my own mongod, plus owner-scale synthetic data (314 games with arrays, 400 activities, 269 epic ownerships,
11 play sessions, 2 users) and dashboard-style queries. Memory per PID from the Windows performance counters. Not admin, no service; ports 54500 to 54599 only.

| Criterion | Limit | Measured (bundled Postgres, tuned, trimmed) | Result |
|---|---|---|---|
| Backend memory | no more than 167 MB (2.3.0 backend 118.1 + mongod 49.3, working sets) | backend on the pg adapter 110 to 119 MB; postgres 5 processes: summed working set 64 to 65 MB, private bytes 15 MB, private working set 10 MB, fair (private + shared once) 22.7 MB; default settings: 89 MB WS, 33.8 MB fair, 6 processes. Total 176 to 184 MB summed WS, 133 to 142 MB fair. Under load with 4 busy connections postgres peaks at 147 MB summed WS / 45 MB fair (10 connections: 240 / 57 MB). PGlite was 303 to 374 MB. | **marginal**: passes on the fair measure, over by 9 to 17 MB on summed working sets |
| First start (empty folder) | under 10 s | initdb 5.6 s (3.3 s with `--no-sync`), postgres ready 0.22 s, `CREATE DATABASE` 0.85 s (avoidable), backend with migrations 1.05 s; Postgres side 6.4 to 8.5 s; whole app estimated 5.7 to 8.3 s with `--no-sync` and the default `postgres` database (8.8 to 11.4 s without) | pass with those two changes |
| Warm start vs 2.3.0 (0.68 s) | no more than +1 s | postgres ready 0.27 s (0.18 to 0.42, 6 runs) + backend `/health` 0.77 s (0.73 to 0.82) = +0.36 s sequential | pass |
| Backup | works | no `pg_dump` / `pg_restore` / `psql` / `pg_basebackup` in the package. Cold copy: 1.7 s downtime, restore 0.9 s, all 19 tables identical (row counts + md5). Logical dump written with `pg`: 41 ms, 69 KB gzipped, restore with initdb + migrations 5.9 s, identical. Online `pg_backup_start` is refused under wal_level=minimal | pass, with custom code |
| Installer size | PGlite build was +5.1 MB | trimmed folder 51.2 MB on disk, 13.5 MB compressed (7z LZMA2; 20.1 MB zip); untrimmed 103 MB / 22.2 MB | +13.5 MB over 2.2.0 (about +8 MB over the PGlite build) |

Robustness (Windows, normal user): 5 hard kills (`taskkill /T /F` on the postmaster) during single-row commits lost 0 acknowledged rows, no gaps, index and seq scan agree,
recovery to ready 1.0 to 1.9 s (2.1 to 4.4 s after a bulk load). A stale `postmaster.pid` does not block restart, even when it names a live unrelated PID; a second postmaster on
a running folder is refused cleanly. Port taken on 127.0.0.1: exits in 110 ms with the bind error; fix is to ask the OS for a free port at each start and retry (demonstrated).
Path with space and an ANSI letter (`pg spike\dätä`) works; a path with characters outside the ANSI code page (Japanese, Cyrillic) fails in initdb and postgres.exe, and an ASCII
directory junction to it works. `pg_ctl stop -m fast` takes 0.15 to 0.2 s (0.8 to 1.8 s right after bulk writes); Node `child.kill()`, which main.js uses on mongod, is a hard
kill on Windows, so main.js must call `pg_ctl` instead. Both a real Electron main process and Electron-as-Node spawn initdb/postgres/pg_ctl fine. A plain `spawn` child dies with its parent
(no orphan postgres).

Verdict: **conditional pass.** Start times, backup and robustness pass; installer growth is +13.5 MB compressed. Memory is the open point: about 134 to 142 MB on the fair
measure (below 167 MB) but 176 to 184 MB when working sets are simply added like the Gate A baseline, versus 303 to 374 MB for PGlite, and it needs a pool `max` of 4 and the
tuned flags to stay there. Work the app would need: free-port plumbing, `pg_ctl stop` on quit, a junction fallback for non-ANSI user-data paths, a custom backup, `--no-sync` initdb.

## Gate A (real Postgres, packaged) (2026-12-15, Task 4R)

The packaged app now runs a bundled real Postgres 17 instead of PGlite. `desktop/services/postgres.js` starts and stops `postgres.exe` from the Electron
main process like mongod (initdb on first run, a free 127.0.0.1 port at every start, `pg_ctl stop -m fast` on every quit path, scram-sha-256 with a random
per-install password in `<userData>/pg-password`); the backend connects with `DATABASE_URL` (the cloud code path) through a pool of 4. PGlite is no longer
shipped (`PGLITE_DIR` stays for unit tests and local e2e; `client.ts` imports it lazily). Same method as the PGlite run: the unpacked build
(`desktop/dist/win-unpacked/RoninArc.exe`, installer built, never run) beside the owner's install, own data folder `E:\RoninArc-gate-a\userdata-pg-*`, backend
port 5201, mongod 27118 (Postgres picks its own free port). Mongo is still started and loaded in this build, so the whole app still carries both databases.
Scripts: `E:\RoninArc-gate-a\scripts\measure-app-pg.mjs`, `time-backend-pg.cjs`, `backup-roundtrip-pg.cjs` (not committed).

### Verdict: backend memory FAILS on the like-for-like basis (summed working sets), is at the limit on the fair basis. Everything else passes.

| Criterion | Limit | Measured | Result |
|---|---|---|---|
| Backend memory, summed working sets (the basis of the 167 MB: 118.1 + 49.3) | no more than 167.4 MB | in the app: backend 144 to 150 MB + Postgres 63 to 64 MB = **207.5 to 214.2 MB** idle (one run 225.6 with a sixth process), 210 to 217.5 after Library + Dashboard. Backend alone: 109 to 113 + 63 = **172 to 176 MB** | **FAIL**: +40 to +47 MB in the app, +5 to +9 MB backend alone |
| Backend memory, fair basis (private working set + shared pages once) | no more than 167.4 MB | in the app **167.2 to 172.9 MB** idle, 170.0 to 176.2 after the workload; backend alone **132 to 136 MB** | marginal in the app (0 to +5.5 MB over), pass backend alone |
| First start (empty data folder) to `/health` | under 10 s | whole app 6.5 / 8.5 / 9.0 s (and 9.2 s on an earlier first run): mean 8.0 s, worst 9.2 s. initdb + start 4.6 / 6.1 / 6.8 s inside that | pass, narrowly (0.8 s to spare) |
| Warm start vs 2.3.0 | no more than 1 s slower | backend alone 895 / 683 / 805 ms (mean 794) vs 2.3.0 0.68 s: +0.11 s; Postgres ready 0.30 s on its own (0.64 to 0.72 s inside the app, parallel with mongod). Whole app 3,318 / 2,840 / 2,768 ms (PGlite build: 4.4 / 3.4 / 3.8 s) | pass (worst case sequential +0.83 s) |
| Backup round trip | works | cold copy: stop + copy 42.5 MB + start = 1.4 s downtime (copy 0.98 s); restore into a new folder 0.9 s, start 0.43 s, marker row and schema intact; the backend started on the restored folder, `/health` in 1.16 s | pass |
| Clean shutdown | next start shows a clean shutdown | 4 starts and 4 graceful closes on one folder: 4 x "database system is shut down", 0 x "not properly shut down" / recovery; the window close took 1.0 to 1.6 s; no child process left | pass |
| Antivirus prompt | none | none seen (Defender real-time on; no threat detections or Defender events in 3 hours). The installer was not run, so SmartScreen and the installer scan stay untested | pass, same caveat |
| Installer size | no hard limit | 138,073,478 bytes (131.7 MiB): +16.1 MB (+13.2 %) over 2.2.0 (121,948,699), +11.0 MB over the PGlite build (127,025,954). Unpacked app 458 MB (421 MB before) | recorded |

Memory in detail (MB, Windows counters, 8 s after `/health`; "fair" = private working set summed + the shared pages once; Postgres = 5 `postgres.exe` processes, 6 for a moment in one run):

| Run | Backend (WS) | Postgres summed WS | Postgres fair | Backend + Postgres, summed WS | Backend + Postgres, fair | mongod (still started) |
|---|---|---|---|---|---|---|
| First start 1 / 2 / 3 | 150.1 / 145.9 / 147.8 | 64.1 / 64.2 / 64.2 | 22.8 | 214.2 / 210.1 / 212.0 | 172.9 / 168.7 / 170.7 | 128.4 / 130.5 / 127.6 |
| Warm start 1 / 2 / 3 | 144.4 / 144.4 / 145.4 | 81.2 (6 proc) / 63.1 / 63.0 | 27.3 / 22.8 / 22.8 | 225.6 / 207.5 / 208.5 | 171.7 / 167.2 / 168.2 | 116.8 / 119.2 / 119.6 |
| Warm, after Library + Dashboard | 148.9 / 151.1 / 147.3 | 64.1 / 63.1 / 63.0 | 22.8 | 213.0 / 214.2 / 210.3 | 171.7 / 173.9 / 170.0 | 121 to 122 |
| Backend alone (exe as Node, 3 warm starts) | 112.9 / 109.3 / 109.4 | 63 | 22.8 | 176 / 172 / 172 | 136 / 132 / 132 | not running |

Other bases, for the record: private bytes 134 to 141 MB (backend) + 15 MB (Postgres) = about 150 to 156 MB, against 137.5 + 146.1 = 283.6 MB for 2.3.0's backend + mongod. Fresh 2.3.0 backend alone was
135.7 MB idle (this section's backend alone: 109 to 113), and the mongod it needs measured 119 to 131 MB when fresh (Postgres: 64 summed, 23 fair). The 118.1 + 49.3 baseline is the
owner's long-running pair, whose working sets Windows has trimmed over time, so a fresh-for-fresh comparison is more favourable to the new build than the 167.4 MB line suggests. The backend inside
the app is about 35 MB larger than the same bundle started alone (keygate, sync scheduler and the rest of the app environment), the same gap as with PGlite (327 vs 303 MB).
Pool of 4, tuned flags (the spike's) and a trimmed 51 MB binary set are what keep Postgres at 64 MB summed.

## What 4R changed

- `desktop/services/postgres.js` (new): `ensureCluster`, `startPostgres`, `stopPostgres`, `probeSelectOne` (a small scram client so the main process can run a real `select 1`; it has no database driver),
  `asciiPath`. First run: initdb `--no-sync -U postgres --auth=scram-sha-256 --encoding=UTF8 --locale-provider=builtin --locale=C --builtin-locale=C.UTF-8`, default `postgres` database. Start: the spike's `-c`
  flags verbatim, free port from the OS at each start (up to 3 tries on a bind error or early exit), ready = "ready to accept connections" in the log AND a `select 1` over scram. Stop: `pg_ctl stop -m fast -w`
  (about 0.16 s), a PID-targeted kill only if that fails. `pg-password` is limited to the current Windows user with `icacls`.
- Non-ANSI data paths: the spike's "junction to the data folder" does NOT work (measured here: postgres.exe re-reads a junction's target name in the ANSI code page and fails with "could not access directory").
  A junction to the PARENT folder with an ASCII last name works (`%LOCALAPPDATA%\RoninArc\pgjunction\<label>-<hash>\pgdata`), also for the program folder; tested with Japanese, Cyrillic and Chinese folder names.
- `desktop/main.js`: Postgres starts in parallel with mongod; `DATABASE_URL` (never logged) goes to the backend; `stopChildProcesses()` runs `stopPostgres()` on window-all-closed, before-quit and will-quit
  (the update restart quits through `app.quit()`, so it takes the same path); an unexpected exit of Postgres is reported like mongod's. A start failure uses the existing "RoninArc failed to start" dialog.
- `desktop/scripts/fetch-postgres.js` (new, in `predist`): copies the spike's keep-list (662 files, 51.2 MB, identical to the spike's `bin-min`) from `backend/node_modules/@embedded-postgres/windows-x64/native` into
  `desktop/postgres-bin` (gitignored, shipped through `extraResources`); stamped, so unchanged builds skip it.
- `desktop/scripts/bundle-backend.js`, `desktop/package.json`: the PGlite external copy and its `extraResources` entry are gone; PGlite and its Prisma adapter stay external to the bundle (lazy imports in `client.ts`).
- `backend/src/db/client.ts`: pg pool `max: 4` when `ELECTRON_EMBEDDED=1` (UTC pin kept).
- `desktop/services/pgBackup.js` (new, desktop side because it must stop and start the server): `coldBackup` (stop, copy the data folder and the password file, start on the same port) and `restoreColdBackup`.
  Tested; **not wired into any app feature**: the app has no backup feature today to switch over. The real backup (and a version-independent logical dump for upgrades) is Task 13/14's.
- Kept from Task 4: the `RONINARC_*` overrides, preload port plumbing, the e2eHook refusal in the packaged app.

## Task 11 re-measure (2026-12-16): Mongoose removed, the whole data path on Postgres

Task 11 removed Mongoose from the backend (no model files, no `mongoose.connect`; the backend no longer reads `MONGO_URI`). The packaged app was rebuilt
(`cd desktop && npm run predist && npm run dist`) and measured exactly as in the Task 4R section: `desktop/dist/win-unpacked/RoninArc.exe` (never the installer),
`RONINARC_USER_DATA=E:\RoninArc-gate-a\userdata-t11`, backend port 5201, mongod 27118, `E:\RoninArc-gate-a\scripts\measure-app-pg.mjs`, memory read 8 s after `/health`
from the Windows performance counters, "after use" = after the Library + Dashboard requests (`/game`, `/collection`, `/dashboard/overview`, `/recommendations`, `/game`,
`/dashboard/overview`, 2 s later). One fresh first start and three warm starts. Results in `E:\RoninArc-gate-a\results-t11.jsonl` (not committed).

**mongod is still started by `main.js` in this build (Task 13 changes that) and is reported separately; it is EXCLUDED from the totals below.** In 3.0.0 it runs only for the one-time import.

What differs from the 4R measurement: in 4R, Library and Dashboard still read Mongo, so Postgres held an empty schema and was idle. Now every request goes to Postgres, so the
pool's connections (max 4) are real `postgres.exe` backend processes, and they grow with use.

### Totals (MB), backend + all `postgres.exe` processes, mongod excluded

| Run | Backend WS | Postgres summed WS (processes) | **Strict total (summed WS)** | Postgres fair | **Fair total** |
|---|---|---|---|---|---|
| Idle, first start (fresh data folder) | 134.1 | 81.1 (6) | **215.2** | 27.8 | **161.8** |
| Idle, warm 1 / 2 / 3 | 132.5 / 132.5 / 133.2 | 97.5 (7) / 97.5 (7) / 97.5 (7) | **230.0 / 230.0 / 230.7** | 31.4 / 31.5 / 31.5 | **164.0 / 164.0 / 164.7** |
| After Library + Dashboard, first start | 142.1 | 134.0 (9) | **276.1** | 38.7 | **180.8** |
| After Library + Dashboard, warm 1 / 2 / 3 | 138.7 / 135.8 / 138.9 | 134.0 / 134.1 / 133.9 (9) | **272.7 / 269.9 / 272.9** | 39.1 / 39.2 / 39.3 | **177.8 / 175.0 / 178.2** |
| mongod (reported, not counted) | 118.9 first; 114.0 / 115.2 / 115.2 idle; 114.1 / 115.2 / 113.8 after use | | | | |

Against the Gate A line (167.4 MB = 2.3.0 backend 118.1 + mongod 49.3, summed working sets) and the owner's stop line (about 187 MB = 167 + 20):

| Basis | Idle | After Library + Dashboard | vs 167.4 | vs the 187 line |
|---|---|---|---|---|
| Strict (summed working sets, same as the 167) | 230.0 to 230.7 (215.2 on the fresh first start) | 269.9 to 276.1 | +63 idle, +102 to +109 after use | **over by about 43 idle and about 83 to 89 after use** |
| Fair (private working set + shared pages once) | 164.0 to 164.7 (161.8 first start) | 175.0 to 180.8 | about 3 under idle; 7.6 to 13.4 over after use | within +20 idle; within +20 after use |

Reading it honestly: **the strict total is over the owner's threshold, so the controller must stop and ask.** Nothing was tuned or redesigned.

- Backend: 132.5 to 134.1 MB idle (4R, in the app: 144 to 150), 135.8 to 142.1 after use. Removing Mongoose took about 12 to 17 MB off the backend.
- Postgres: 5 base processes (postmaster, checkpointer, background writer, WAL writer, autovacuum launcher) plus one per open pool connection. Idle it has 2 connections open (7 processes, 97.5 MB summed, 31.5 MB fair); after the workload 4 (9 processes, 134 MB summed, 39 MB fair). The pool is already capped at 4. The summed
  working-set basis counts the shared buffers and DLLs once per process, which is why it jumps with each backend (about 18 MB each) while the fair figure grows only about 2 MB each.
- On the strict basis the Postgres part alone is now 97.5 to 134 MB (4R, idle: 63 to 64). That, not the backend, is the whole increase over 4R.
- The 118.1 + 49.3 baseline is a long-running instance whose working sets Windows had trimmed, and the new numbers are fresh processes; on a like-for-like fresh basis 2.3.0 was backend 135.7 + mongod 119 to 131 = about 255 to 267 MB, versus 230 to 276 now (and 164 to 181 fair, versus 2.3.0 fair figures in the earlier sections).
- Not counted here: mongod (114 to 119 MB, goes away from the running app in Task 13, so the whole app after Task 13 is the strict totals above).

### Other numbers from the same runs

| | Task 11 | Task 4R |
|---|---|---|
| First start to `/health` | 6.2 s (one run) | 6.5 / 8.5 / 9.0 s |
| Warm start to `/health` (whole app) | 2.44 / 2.26 / 2.27 s | 3.3 / 2.8 / 2.8 s |
| Graceful close | 0.72 to 1.01 s, no child left (all four runs) | 1.0 to 1.6 s |
| Workload latency, first request `/game` | 87 to 171 ms; `/dashboard/overview` 82 to 187 ms first, 16 to 21 ms second | (Mongo path) |
| Installer | 137,690,042 bytes (131.3 MiB) | 138,073,478 |

The same `/health` 200 and 200s on `/game`, `/collection`, `/dashboard/overview`, `/recommendations` were returned in every run. The bundle's remaining "mongoose" text is Sentry's own instrumentation code, not the package.

### Task 11 tuning round (2026-12-16): connection pool and idle connections

The owner chose "tune, then remeasure". Same app build, same method (summed working sets, 8 s after `/health`; "after use" = 2 s after the Library + Dashboard requests). The tuning changed
`backend/src/db/client.ts` only: the packaged app's pool is now **1 connection** (was 4) and an idle connection is closed after **500 ms** (the driver default is 10 s).
`DB_POOL_MAX` / `DB_POOL_IDLE_MS` override both (used by the tests; the cloud keeps the driver defaults). The Postgres settings in `desktop/services/postgres.js` were measured but **not changed** (below).

What each step bought (MB, backend + all postgres.exe, mongod excluded; strict idle / strict after use; each row one to four runs):

| Step | Postgres processes idle / after use | Strict idle | Strict after use | Fair idle / after use |
|---|---|---|---|---|
| Before: pool 4, default 10 s idle close (Task 11 first measurement) | 6 to 7 / 9 | 230.0 to 230.7 (215.2 fresh) | 269.9 to 276.1 | 164.0 to 164.7 / 175.0 to 180.8 |
| Pool 2 | 7 / 7 | 233.5 to 235.4 | 240.3 to 242.4 | 166.4 to 168.3 / 172.7 to 174.8 |
| Pool 1 | 6 / 6 | 215.4 to 215.7 | 222.8 to 222.9 | 162.0 to 162.4 / 169.5 |
| Pool 1 + idle close 3000 ms | 6 / 6 | 216.2 to 216.4 | 222.8 | 162.9 to 163.0 / 169.4 |
| Pool 1 + idle close 1000 ms | 6 / 6 | 216.0 | 222.4 to 222.6 | 162.5 / 169.0 |
| **Pool 1 + idle close 500 ms (adopted)** | **5 / 5** | **194.0 to 197.8** | **200.7 to 204.0** | **153.4 to 157.9 / 160.8 to 164.1** |
| Pool 2 + idle close 500 ms (one run, not adopted) | 5 / 5 | 198.9 | 205.7 | 158.0 / 164.8 |

- The pool size alone barely moves the idle number (4 to 2 to 1 connections: the second connection is opened by the start-up work and stays for the 10 s default). What does is closing idle connections: the backend's
  sync check (a few queries, first one 5 s after start, then every minute) holds a connection open; with a close time of 1 s or more it is still open at the 8 s mark, with 500 ms it is not. The sample is therefore sensitive to
  that timing: with 1500 ms one run caught it closed and one did not (203.9 vs 222.7 after use).
- The 5 processes that remain when nothing is happening, and why: `postmaster` (the server), `checkpointer`, `background writer`, `walwriter` (all four cannot be switched off in PostgreSQL 17) and the `autovacuum launcher`.
  Already off from Task 4R: logical replication launcher and workers, WAL senders, parallel workers, extra bgworkers, archiver, stats collector (it is in the server since 15).
  One more `client backend` appears only while the app is using the database, and goes 500 ms after the last query.
- **Under sustained load** (the four Library/Dashboard requests in a loop from another process, so a connection is always busy) the app peaks at 6 processes: strict 230.8 to 233.2, fair 177.9 to 180.8 (backend 150 to 153, which also
  grows under load). That is the honest peak: the "after use" number is taken 2 s after the page loads, when the connection has already been given back.
- Postgres settings measured on pool 1 + 1.5 s idle close (not adopted): `autovacuum=off` removes the launcher process (4 processes, 51.1 MB against 63.7: about **-12.5 MB strict**, fair unchanged). It is not adopted because the
  database would never be vacuumed or re-analysed automatically; if the owner wants it, a scheduled `VACUUM (ANALYZE)` from the app would replace it. `shared_buffers=8MB`, `wal_buffers=256kB`, `max_connections=10`,
  `max_locks_per_transaction=32`, `max_worker_processes=0` together saved only about 2 MB (79.0 vs 81.4 summed): the 12 to 13 MB per process is mostly the program's own pages, which the summed basis counts once per process. Not adopted.
- Correctness with one connection: backend unit tests on a real Postgres with `DB_POOL_MAX=1 DB_POOL_IDLE_MS=500` 143 of 143; full e2e suite with `E2E_PC_ENGINE=postgres E2E_PC_POOL_MAX=1 E2E_PC_POOL_IDLE_MS=500` 950 passed. No deadlock in the tombstone extension or callback transactions.

Before and after (final build; 1 fresh start + 3 warm starts; backend + postgres.exe, mongod excluded, strict = summed working sets, fair = private working set + shared pages once):

| | Before (first Task 11 measurement) | After tuning | 167.4 baseline / 187 line |
|---|---|---|---|
| Strict, idle | 230.0 to 230.7 (215.2 fresh) | **194.0 to 197.8** (fresh 194.4) | 7 to 11 over the 187 line |
| Strict, after Library + Dashboard | 269.9 to 276.1 | **200.7 to 204.0** | 14 to 17 over the 187 line |
| Strict, sustained load (peak) | not measured (4 connections: 280.6 in a later run) | 230.8 to 233.2 | |
| Fair, idle | 164.0 to 164.7 (161.8 fresh) | **153.4 to 157.9** | under 167.4 |
| Fair, after Library + Dashboard | 175.0 to 180.8 | **160.8 to 164.1** | under 167.4 |
| Backend (WS) idle / after use | 132.5 to 134.1 / 135.8 to 142.1 | 130.8 to 135.2 / 138.1 to 141.5 | |
| Postgres processes idle / after use | 6 to 7 / 9 | 5 / 5 | |
| mongod (reported, excluded) | 114 to 119 | still started in this build | |

Result: the strict total is still 7 to 17 MB over the 187 MB line (about 27 to 37 over 167.4), the fair total is back under 167.4 at idle and after use. Reaching the strict line needs either `autovacuum=off`
(about -12.5 MB) or a smaller backend (130 to 140 MB; started alone the same bundle is 109 to 113 MB).

Method notes for these runs: the workload now signs in as an existing local test user instead of signing up (a sign-up from the packaged app also creates an account on the live RoninArc Cloud and is rate limited
there; the earlier runs of this document did that: the measurement accounts are named `gate*@example.com` on `roninarc-cloud.onrender.com`). The first-start figures of these runs: `/health` after 5.7 to 5.8 s on a fresh data folder, 2.3 to 2.4 s warm.

## Gate C: first start of the new build on the owner's real library (2026-12-16, Task 13)

**Verdict: PASS.** The packaged build (`desktop/dist/win-unpacked/RoninArc.exe`, never the installer) started on a copy of the owner's 15 Dec library,
moved it from the old MongoDB into Postgres in 0.5 s, and showed it correctly. The copied `mongodb-data` folder is byte-for-byte unchanged (104 files, SHA-256 each,
before and after both starts). A second start did not import again. The app was held to loopback only during the whole run (see "Isolation").

Setup: the 15 Dec dump (`E:\RoninArc-backups\2026-12-15\mongo-dump\RoninArc`, read only) was restored into a scratch `mongod` on port 27999 (data `E:\RoninArc-gate-c\mongo`, 1,009
documents), shut down cleanly (exit 0), and its data folder copied to `E:\RoninArc-gate-c\userdata\mongodb-data` (104 files, 302 MB, mostly journal). The app ran with
`RONINARC_USER_DATA=E:\RoninArc-gate-c\userdata`, `RONINARC_BACKEND_PORT=5311`, `RONINARC_MONGO_PORT=27998`, `RONINARC_OFFLINE=1`.

### Results (counts only; nothing personal was printed)

| What | Source (15 Dec data) | Postgres / API after the first start |
|---|---|---|
| games | 314 | 314 (`GET /game`: 314, every one with `_id` and `id`) |
| games with an exe path | 6 | 6; all 6 end in `.exe` and all 6 files exist on this PC |
| duplicate (user, igdbId) pair | 1 | both rows imported (the importer's review focus 1) |
| collections, games in each | 3: 4, 5, 6 | 3: 4, 5, 6 (UI shows "Soulslikes 6 games", "Batman Arkham 4 games", "God of War 5 games") |
| Epic ownerships / play sessions / activities | 269 / 11 / 400 | 269 / 11 / 400 |
| users / refresh tokens / sync link / tombstone / feedback | 2 / 6 / 1 / 1 / 2 | 2 / 6 / 1 / 1 / 2 |
| games by status | none 268, plan 30, playing 3, completed 9, paused 2, dropped 2 | the same (API and dashboard "backlog.byStatus") |
| dashboard: last 30 days | 493 min (from the 11 sessions) | 493 min; sessions in the last 7 days 1 (0 min); most-played game 536 min = the session sum |
| dashboard: total playtime | n/a (rebuilt by the same service the unit tests pin to the Mongo output, Task 7) | 5,051 min = 84 h 11 m in the UI |
| import marker | none | `mongo_import` row present, `<userData>/pgdata/.imported` written |

The dashboard was also checked in the window (Home, Library, Dashboard screenshots in `E:\RoninArc-gate-c\run-first\ui-*.png`); the pictures are missing only because the
image hosts were blocked on purpose (see below).

### Timings

| | First start | Second start |
|---|---|---|
| window opened to "Server is up" | 7.3 s | 1.6 s |
| of which: copy of the 302 MB old folder (async) + mongod on the copy | about 1.3 s (parallel with initdb) | none |
| of which: new Postgres folder (initdb) | 5.4 s | 0.56 s (start only) |
| of which: the import itself (read + one transaction) | 0.49 s | none, skipped |
| shutdown (close the window) | Postgres stopped cleanly in 1.1 s, no process left | same |

### The old folder is never modified

mongod was **not** run on the old folder. Before building this I tried the read-only route on a copy of the same data: `mongod --queryableBackupMode` does start and serves the 314 games,
but it still rewrites the folder: 2 files changed (`WiredTiger.turtle`, `WiredTiger.wt`), 1 journal file added and 27 `internal-*.wt` files removed. A force-killed folder (what 2.3.0 leaves
on every quit, because Node's `kill()` is `TerminateProcess` on Windows) needs journal recovery, which writes too. So the app COPIES `mongodb-data` to `<userData>\mongo-import-copy`
(skipping `mongod.lock`), runs mongod on the copy, and deletes the copy when the import is over (or at the next start if a quit left it). The old folder is never opened and never deleted
(3.1.0 decides that). Hash manifest (path, size, SHA-256) of `userdata\mongodb-data` before the first start and after each of the two starts: 104 files, 0 changed, 0 added, 0 removed.
Cost: the copy needs free disk space equal to the old folder for the length of the import.

### Isolation (nothing but loopback)

The owner's data holds a working link to RoninArc Cloud with its tokens, so `RONINARC_OFFLINE=1` (test-only, honoured only when set) is enforced in layers:
- Backend (`backend/src/shared/offline.ts`): no cloud address (no sync scheduler, no link status), no Sentry, no metadata enrichment, and every TCP connect to a non-loopback address is refused at the socket (`ENETUNREACH`, counted).
- Electron main (`desktop/services/offline.js`): no key-proxy enrollment, no update check, no crash-report address, no cloud/Sentry address handed to the backend; Chromium resolves every host except localhost to "not found" and every non-loopback request is cancelled before it is sent; a Node-level socket guard as well.
- Verified with the OS: a monitor (`Get-NetTCPConnection`, whole process tree of the app: RoninArc.exe x6, postgres, mongod, initdb, polled about every 1.4 s from before the window opened until after it closed) saw 715 loopback connections in the first run and 2,964 in the second, **0 non-loopback**. (A first monitor script had a bug, `-OwningProcess` takes one id and returned nothing; that run was discarded and redone from a clean copy. A positive control, a local listener and client, proved the fixed filter sees connections.)
- In-app counters: backend and main-process socket refusals 0. The window tried 47 image loads (images.igdb.com 31, shared.akamai.steamstatic.com 10, cdn1.epicgames.com 6) while browsing Library and Dashboard; all were cancelled.
- Every outbound call found: backend: cloud sync (scheduler every 60 s, link status), IGDB (enrichment at startup and search), Twitch token (dev only), keygate/NVIDIA/Ollama (AI), Steam Web API/OpenID, Epic API, Resend (cloud only), Sentry; main: keygate enrollment, electron-updater (GitHub), Sentry crash reporter, game-page store lookup (on click), Steam store search (on click), Epic/Steam sign-in windows (on click); window: cover art from IGDB, Steam and Epic CDNs.

### Gate C notes
- The first run was made with a fixed Chromium remote-debugging port (loopback) only so the window could be driven and photographed; the test account's session was set with a token signed by the copy's own `jwt-secret` (the owner's password is not known and was not needed).
- The packaged backend bundle grows from 9.3 to 11.0 MB: the importer's `mongodb` driver is now in it (it is loaded only when `MONGO_IMPORT_URI` is set).
