# RoninArc: MongoDB to PostgreSQL migration plan

Status: plan, 15 Dec 2026. Nothing in the app has changed yet. Spike code is in `docs/postgres-spike/` (not part of the build).

## Why now

RoninArc has not been advertised; the only data in it is the developer's and a few friends'. A storage change costs the least it will ever cost, and the Hina plan wants one engine across modules (Akiba, Sensei and Bunko already use PostgreSQL with Prisma). Prevention over cure: do it before strangers have data.

## Decision

| | Choice |
|---|---|
| ORM | **Prisma 7** (the developer knows it; the other Hina modules use it) |
| PC app database | **PGlite** (PostgreSQL in WebAssembly, inside the app) through `pglite-prisma-adapter` |
| Cloud database | **Render PostgreSQL**, same Prisma schema, normal `pg` driver |
| Ids | Stay **24-character hex text** (not UUID), so phones and PCs already out there keep syncing |
| Sync wire format | Unchanged (`{$oid}` / `{$date}` JSON), cloud API unchanged, **no APK release needed** for this change |
| Multi-user prep | `workspace_id` added to every user table during the migration, not after |

## What the spike proved (15 Dec 2026)

All checks ran on Node 24 and on Electron 39's own Node (how the backend runs).

- **PGlite is fast enough**: 100,000 sessions inserted in ~3 s, per-day totals over all of them in 68 ms, 50 parallel queries in 50 ms, reopen of a 91 MB database in 0.2 s, first start of a new database 3.7 s.
- **Crash safe**: process hard-killed mid-write after 6,356 inserts; reopened with every committed row.
- **Backup/restore works** (`dumpDataDir`, 24.5 MB for a 91 MB database).
- **Prisma 7.10 works on PGlite**: relations, JSON filters, arrays, `groupBy`, 50 concurrent calls, interactive transactions and rollback, cascade.
- **Dashboard**: the real Mongo-based service and a Prisma copy gave a byte-identical result on the same fixture (25,907 bytes). Only the 5 database reads changed; ~250 lines of logic untouched.
- **Cloud sync** (`applyPush`, `pull`, reference rewriting): 11 scenarios pass on Prisma.
- **PC sync** (`localSync`) against the cloud port, two separate databases: 8 scenarios pass (push, pull, both-edited, same game on both devices, deletes both ways, delete racing a pull, late phone edit).
- **Tombstones**: the Mongoose delete plugin has a working Prisma-extension equivalent.

### Things the spike found that the plan must respect

1. **PGlite takes one connection.** Over a socket only 1 of 5 clients connected. The PC backend must share a single Prisma client (no pool). Fine for one user; do not design anything that needs two connections to the PC database.
2. **Memory**: process RSS went from 57 MB (bare Node) to ~330 MB with PGlite loaded. mongod's memory was not measured. Measure before committing (Gate A).
3. **`@updatedAt` bumps on every update**, including sync bookkeeping. Sync code must write `updatedAt` explicitly or use raw SQL for rewrites (a reference rewrite is not an edit). Easy to get wrong; covered by the two-sided tests.
4. **Prisma `createMany` is slower on PGlite** (50,000 rows ~9–10 s vs ~3 s raw). Normal use is fine; big first syncs and the importer should use raw batched SQL.
5. **Cloud `updatedAt` is the cloud's pull clock**; the author's time travels in `changedAt`/`appliedAt`. The wire must keep both (an early version of the port dropped them; the two-sided test caught it).
6. **Existing bug found (also in 2.2.0)**: when the same game exists on the phone and the PC, the PC loses the game's per-PC `exePath` after sync, so it cannot be launched. Confirmed with a test against the real app. Fix in the current code first (a task was filed); the port already keeps the path.
7. The Mongoose pre-save `unique` index merge path (`E11000` fallback) becomes an explicit twin lookup plus partial unique indexes (raw SQL, Prisma cannot declare partial uniques).

## What has not been tested

- The full model set (spike covers 6 synced models with ~20 of ~40 game fields; the rest is mechanical).
- Auth models (User, RefreshToken, PasswordReset), SyncLink/SyncIntent/LinkCode/DailyUsage, Epic ownership, recommendation feedback.
- Controllers, the AI tools, and every other route.
- PGlite inside a **packaged** installer on a clean machine; antivirus/long-path behavior; memory against mongod.
- The Mongo-to-Postgres importer.
- Prisma migrations on PGlite (the `migrate` CLI cannot target it; the app needs its own small migration runner).

## Work breakdown (one developer, working days)

| # | Work | Days |
|---|---|---|
| 0 | Prerequisites: release 2.3.0 on Mongo; fix the `exePath` merge bug; branch `postgres` | 1 |
| 1 | Full Prisma schema: 13 models, `workspace_id`, indexes, partial unique indexes, JSON columns for nested data; SQL migration files | 3–4 |
| 2 | Database runtime: PGlite manager (single shared client, boot-time migration runner with a `schema_migrations` table, backup, startup progress), cloud client; **Gate A** | 3 |
| 3 | Port modules (47 files import mongoose): library, playSession, notes, reviews, collections, activity, recommendation, dashboard, providers/Epic, auth, AI tools. Keep API responses exactly as today (`_id` in JSON) through one response mapper | 6–8 |
| 4 | Sync productionised from the spike (cloud + PC + link/intents/codes); **Gate B** | 2–3 |
| 5 | Cloud importer (Atlas to Render Postgres) with verification, and the switch-over flow on the PC (final sync, backup, full pull, PC-only fields) | 2–3 |
| 6 | Tests: e2e helpers that write Mongo directly (`insertRaw`, `makeLegacyPcAccount`, DB wipe) move to Postgres; keep all 905+ tests green; add migration fixtures | 3–4 |
| 7 | Packaging: unpack PGlite WASM/data from asar, installer size, CI build | 1–2 |
| 8 | Cloud: Render Postgres, env, cutover window, smoke test | 1–2 |
| | **Total** | **~22–30 (about 5–6 weeks)**, plus release/test days |

(The Hina report estimated 15–20 days for the storage port alone; this adds the importer, tests, packaging and cutover.)

## Gates (stop and decide)

- **Gate A, after #2**: install a packaged build on a clean Windows machine. Pass if: starts without errors, first start under ~10 s, memory acceptable next to today's mongod, backup and restore work, no antivirus or path problems. Fail means: fall back to a bundled real PostgreSQL (Prisma supports it officially) or keep SQLite-style simplicity, before any module is ported.
- **Gate B, after #4**: the whole e2e suite passes on Postgres, and the PC to cloud sync tests pass against the real two-backend setup.
- **Gate C, after #5**: the switch-over rehearsed on copies of the developer's real data and on each friend's account; row counts and spot-checked content match the cloud; the old data is untouched.

## Migrating existing installs (decided: re-sync from the cloud)

Decision 3 is **no per-PC importer**. A PC's data comes back from the cloud:

1. 3.0.0 ships PGlite. On first launch, if the old Mongo data folder exists, the app first copies it aside (a plain backup, never deleted by the app), then starts a fresh Postgres database and signs in to the cloud with the linked account and does a full pull.
2. Anything on the PC that never reached the cloud would be lost, so before the switch the app runs one last sync on the old database and **refuses to switch if that sync fails or the PC has unsynced changes** ("Connect to the internet to finish updating"). PC-only fields (each game's `.exe` path) are not in the cloud: the old Mongo copy is read once, only for those paths and the folders list, and applied to the new database.
3. Accounts that were never linked to the cloud (no sync) are the exception: for those, a small one-off read of the old Mongo data is still needed, or they link first. Friends' accounts are linked at sign-up in 2.x, so this should be rare; check each before releasing.
4. 3.1.0 removes `mongod`.

**Cloud cutover**: export Atlas into Render Postgres with a one-time script (this is the only importer), switch the env var, smoke test with the sync suite. A short maintenance window is fine at this stage. Atlas stays untouched as a rollback for a few weeks.

**Rollback**: the old Mongo folder is kept next to the new data, and the cloud keeps Atlas until the cutover is verified.

## Order of release

1. **2.3.0 now** (Mongo): dated past play, Before RoninArc line, any-period browsing, the `exePath` fix.
2. **3.0.0-beta** to friends: PGlite plus the importer, ships alongside `mongod`.
3. **3.0.0**: after friends confirm data came across.
4. **3.1.0**: drop `mongod`.

## Hina alignment

Use a `roninarc` Postgres schema from day one, `workspace_id` + `user_id` on every user table, and put all queries behind one data layer, so mounting RoninArc as a Hina module later is a wiring job, not another migration. Kaizen and Shiori move afterwards using the same pattern (Mongo to Prisma/Postgres is cheapest while they are pre-launch).

## Decisions (15 Dec 2026)

1. `workspace_id`: **add now**, during the migration.
2. Ids: **keep 24-character hex text** (sync format and phones unchanged).
3. Friends' installs: **re-sync from the cloud** (see above; no per-PC importer).
4. Start: **after 2.3.0 ships** and the current testing list is finished.
