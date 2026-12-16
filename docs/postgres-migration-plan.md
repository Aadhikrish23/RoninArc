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

- **Gate A, after #2**: install a packaged build on this PC with a fresh, separate app-data folder (no clean machine is available). Pass if: starts without errors, first start under ~10 s, memory acceptable next to today's mongod, backup and restore work, no antivirus or path problems. Fail means: fall back to a bundled real PostgreSQL (Prisma supports it officially) or keep SQLite-style simplicity, before any module is ported.
- **Gate B, after #4**: the whole e2e suite passes on Postgres, and the PC to cloud sync tests pass against the real two-backend setup.
- **Gate C, after #5**: the switch-over rehearsed on copies of the developer's real data and on each friend's account; row counts and spot-checked content match the cloud; the old data is untouched.

## Migrating existing installs (decided 15 Dec: one-time importer)

Decision 3 (re-sync from the cloud) was **replaced** on 15 Dec. On the owner's PC every sync round since 8 Dec times out after 20 s, so the PC has never marked anything as synced and has never pulled. The pushes do reach the cloud (a status change on the PC showed up on the phone), but the PC cannot confirm it, so re-syncing from the cloud is not something to trust with the owner's data. Copying the PC's own database does not depend on sync at all. The sync timeout is a separate task, not part of this migration.

One importer serves both sides:

1. **PC**: 3.0.0 still ships `mongod`. On the first start, if the old `mongodb-data` folder exists and the new database has no import marker, the app starts the old `mongod` once, the backend copies every collection into Postgres in one transaction, checks the row counts, writes the marker, and stops `mongod`. The old folder is never changed or deleted. If anything fails, nothing is committed, the app says so and does not start; reinstalling 2.3.0 gets the old app back with its data.
2. **Cloud**: the same importer runs as a command, Atlas to the new cloud Postgres, in a short maintenance window. Atlas stays untouched for a few weeks as the rollback.
3. **Friends' data is not important** (owner, 15 Dec): the importer only has to be proven on the owner's data. Friends' installs go through the same path, with no extra safety for them.
4. The importer also reads an EJSON dump folder, so it is rehearsed on the 15 Dec backup (`E:\RoninArc-backups\2026-12-15\`, 1,009 documents) without touching the live database.
5. 3.1.0 removes `mongod` and the importer.

**Rollback**: the old Mongo folder stays next to the new data on every PC, the 15 Dec backup is outside the repo, and the cloud keeps Atlas until the cutover is verified.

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
3. Friends' installs: ~~re-sync from the cloud~~ replaced on 15 Dec by **one-time importer** (see above). Friends' data is not important.
4. Start: **after 2.3.0 ships** (released 15 Dec). Work happens on branch `postgres-migration`.
5. Gate A has **no clean machine** (owner, 15 Dec): it runs on this PC with a fresh, separate app-data folder.
6. Backup of the owner's PC data taken 15 Dec before any work: `E:\RoninArc-backups\2026-12-15\` (never commit; holds secrets).
7. Cloud database host (owner, 16 Dec): **Neon, free plan**, region Singapore next to the Render service, reached over the direct address. The cutover steps are in `docs/cloud-cutover-runbook.md`; the cutover log goes below once it has happened.

The step-by-step build plan is `docs/superpowers/plans/2026-12-15-postgres-migration.md`.
