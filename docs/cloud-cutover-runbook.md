# Cloud cutover runbook: RoninArc Cloud from MongoDB Atlas to Neon PostgreSQL

For the owner. Plain steps, in order. Nothing here touches the live cloud until Part 4, and Atlas is never changed: the importer only reads it.

**Rules for the whole job**
- Connection strings contain passwords. Type or paste them only into your own PowerShell window or into the Render and Neon dashboards. Never paste them into a chat, an issue, a commit or a file in the repo.
- Part 1 to 3 are a rehearsal and can be done on any day. Part 4 is the real switch and needs a quiet half hour.
- If a step does not give what "Good looks like" says, stop and do not go on. The rollback in Part 6 is always available until you delete Atlas.

**What you need open:** the Neon console (https://console.neon.tech), the Render dashboard (https://dashboard.render.com), a PowerShell window in `E:\RoninArc\backend`, and the Atlas connection string for the live database (the `MONGO_URI` of the live service; Render dashboard, live service, Environment).

**What was decided**
- Database: Neon, free plan (1 GB per project; the database sleeps after 5 minutes without use and wakes in a few seconds on the next request).
- Region: Singapore (`aws-ap-southeast-1`), next to the Render service (`render.yaml` says `region: singapore`).
- The backend connects with the **direct** address (the host has no `-pooler`). RoninArc's server keeps its own small pool of at most 8 connections, so Neon's pooler adds nothing and only removes features (it refuses the UTC start-up setting). The pooled address still works if you ever need it, see "Pooled address" at the end.

---

## Part 0. Get the code ready

Render builds from GitHub, so the `postgres-migration` branch has to be on GitHub. This does not change `main`.

1. In PowerShell:
   ```powershell
   cd E:\RoninArc
   git status
   git push origin postgres-migration
   ```
   Good looks like: `git status` says "nothing to commit" for tracked files (the untracked folders `.playwright-mcp`, `mockups` and so on are fine), and the push ends with `postgres-migration -> postgres-migration`.
2. Note the live cloud's version for later. Open `https://roninarc-cloud.onrender.com/health` in a browser and write down the `version`. After the switch it must show the new one (`version` in `backend/package.json` of the branch; check it says what you expect, for example 3.0.0, before you start).
3. Mark the code the live service runs today, so you can go back to it:
   ```powershell
   git tag cloud-before-postgres main
   git push origin cloud-before-postgres
   ```
   (If the live service does not run the latest `main`, use the commit shown in Render, live service, Events, instead of `main`.)

## Part 1. Check Atlas: how big is it?

The importer can read Atlas without writing anything anywhere (`--dry-run`). It also converts every document exactly like the real run, so a bad value shows up now and not on the switch day.

1. In PowerShell (`E:\RoninArc\backend`):
   ```powershell
   cd E:\RoninArc\backend
   npm ci
   $atlas = Read-Host "Atlas connection string (mongodb+srv://...)"
   $atlasDb = Read-Host "Atlas database name (the word after the last / in the string, for example roninarc)"
   npx tsx scripts/import-mongo.ts --from-uri $atlas --db $atlasDb --dry-run
   ```
   Paste the string when asked. It stays only in this window's memory.
2. Good looks like: a table with one line per collection (`users`, `gamelibraries`, `notes`, ...), a total and a size, ending with "Dry run: nothing was written". Write the **total documents** and **MB** down: that is your check list for Part 3 and Part 4.
3. Size rule: Postgres needs about twice the JSON size (indexes). The free plan has 1 GB per project, and the rehearsal branch and the real database both live in it. So the JSON size must be under about **200 MB**. The 15 December backup of your own library was 1,009 documents (well under 1 MB); even a few hundred thousand documents from other users is far below the limit.
   If the size is over 200 MB, stop and tell Claude: the options are Neon's paid plan or trimming old data first.
4. If it says "Import failed: ..." with a collection and a document `_id`, that document has a value the importer cannot read. Tell Claude the message (it never prints the content). Do not go on.

## Part 2. Create the Neon project and a rehearsal branch

1. Neon console, **New project**. Name `roninarc-cloud`, Postgres 17 (or the default), region **AWS Asia Pacific (Singapore)**. The project starts with a branch called `main` and a database `neondb`. Leave `main` empty for now: it is the real database for Part 4.
2. Make the rehearsal copy: **Branches, Create branch**. Name `rehearsal`, parent `main`, "Current data". (Branches are free and share the project's 1 GB.)
3. Get the two addresses you need. Open **Connect** (button at the top of the project page) and for each of the two branches choose: branch, database `neondb`, role `neondb_owner`:
   - Turn **Connection pooling OFF**. The address must not contain `-pooler`.
   - Copy the **connection string**. It looks like `postgresql://neondb_owner:...@ep-xxxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`.
   - Keep the `rehearsal` one and the `main` one in your password manager under clear names ("Neon rehearsal direct" and "Neon main direct").
4. Good looks like: two strings, different `ep-...` hosts, neither containing `pooler`, both ending in `sslmode=require`.

## Part 3. Rehearse: second Render service, import, sync test

### 3a. A second Render service on the branch

1. Render dashboard, **New, Web Service**, pick the RoninArc GitHub repo.
2. Settings:
   - Name `roninarc-cloud-rehearsal`
   - Region **Singapore**
   - Branch `postgres-migration`
   - Root Directory `backend`
   - Runtime Node
   - Build Command `npm ci --include=dev && npm run build`
   - Start Command `node dist/server.js`
   - Instance type Free
   - Health Check Path `/health`
   - Auto-Deploy: off (you deploy by hand)
3. Environment variables (Advanced). Add these; copy the values of the other keys from the live service's Environment tab:

   | Key | Value |
   |---|---|
   | `CLOUD_MODE` | `true` |
   | `NODE_ENV` | `production` |
   | `NODE_VERSION` | `22` |
   | `DATABASE_URL` | the **rehearsal** direct string from Part 2 |
   | `JWT_SECRET` | any long random text (make a new one; it is a separate service) |
   | `RATE_LIMIT_MULTIPLIER` | `100` (the test creates many accounts from one address; this service only) |
   | `RESEND_API_KEY`, `MAIL_FROM` | leave out (the sync test sends no mail) |
   | `IGDB_*`, `NVIDIA_*`, `STEAM_*`, `AI_*` | leave out (the sync test does not use them) |

   Do **not** add `MONGO_URI`. The new build does not use it.
4. **Create Web Service.** The first deploy takes a few minutes.
5. Good looks like: the deploy log ends with `PostgreSQL connected` and `Server is up and running`. Opening `https://roninarc-cloud-rehearsal.onrender.com/health` (the first request after a pause can take up to a minute) shows `RoninArc was healthy` and the new version.
   If the log shows `[db] the database is not ready ... retrying`, that is the Neon database waking up; it normally gives up retrying after 60 seconds, so only worry if the deploy then fails.

### 3b. Import Atlas into the rehearsal branch (from your PC)

1. In PowerShell (`E:\RoninArc\backend`; `$atlas` and `$atlasDb` may still be set from Part 1, otherwise ask again as in Part 1):
   ```powershell
   $env:DATABASE_URL = Read-Host "Neon REHEARSAL direct string"
   npx tsx scripts/import-mongo.ts --from-uri $atlas --db $atlasDb
   ```
2. Good looks like: "Import finished." and a line per collection with `read N  written N` and **no** `MISMATCH`; the totals equal the ones from Part 1. A line `note: ...` about "owner id(s) ... have no account" or "dangling" is information, not an error (old leftovers are kept as they are).
3. Check it in Neon too: console, branch `rehearsal`, **SQL Editor**:
   ```sql
   select value from roninarc.meta where key = 'mongo_import';
   select (select count(*) from roninarc.users) as users, (select count(*) from roninarc.games) as games, (select count(*) from roninarc.notes) as notes;
   ```
   The first query shows the finished import with its counts (written by the importer itself, inside the same transaction as the data). The second shows `users`, `games` and `notes` equal to the Part 1 numbers for `users`, `gamelibraries` and `notes`.
4. Clear the variable when done: `Remove-Item Env:DATABASE_URL`.
5. If the import failed or stopped halfway: nothing was written (it is one transaction) and you can run the same command again. If it ran fine and you want to run it again, the importer refuses ("already imported"); delete the `rehearsal` branch in Neon, create it again, and update the rehearsal service's `DATABASE_URL`.

### 3c. Sync test against the rehearsal service

The e2e suite can talk to a cloud that runs elsewhere: `E2E_CLOUD_URL` (set in `e2e/env.ts`). Your own PC backend in the test links to that cloud, the tests make their own throw-away test accounts there (names like `e2e_...@example.com`), and only the specs that need nothing but the cloud's public API are run.

1. In PowerShell:
   ```powershell
   cd E:\RoninArc\e2e
   $env:E2E_CLOUD_URL = "https://roninarc-cloud-rehearsal.onrender.com"
   npx playwright test --project=api tests/api/sync.spec.ts tests/api/sync-deletes.spec.ts -g "Sync with RoninArc Cloud|Sync and deletes made mid-round" --workers=2
   Remove-Item Env:E2E_CLOUD_URL
   ```
   (The suite still starts its own local servers as usual; that is normal. The first request may be slow while Render and Neon wake up; the tests wait.)
2. Good looks like: all selected tests pass. Failures with "429" or "Too many" mean `RATE_LIMIT_MULTIPLIER` was not set on the rehearsal service; set it and run again. Failures that mention `5xx` or timeouts: open the rehearsal service's Logs in Render and send Claude the first error line.
3. Also try the phone: it cannot be pointed at the rehearsal service without a new build, so skip that here. The real phone check is in Part 4.

## Part 4. The real switch (a short maintenance window)

Pick a time when nobody is using the phone app or PC sync. Allow 30 minutes. While the live service is stopped, apps show "cloud unreachable" or look offline; PCs and phones keep their data and sync again afterwards.

1. **Stop writes.** Render, live service `roninarc-cloud`, **Settings** (bottom), **Suspend Service**. Good looks like: status Suspended, `/health` no longer answers.
2. **Import into the real database** (Neon `main` branch, still empty):
   ```powershell
   cd E:\RoninArc\backend
   $env:DATABASE_URL = Read-Host "Neon MAIN direct string"
   npx tsx scripts/import-mongo.ts --from-uri $atlas --db $atlasDb
   Remove-Item Env:DATABASE_URL
   ```
   (If `$atlas` is empty, set it again as in Part 1. Do not leave PowerShell open with the strings afterwards: close the window at the end.)
   Good looks like: the same as 3b. Counts must also match a **fresh** Atlas dry run (the live service is suspended, so Atlas can no longer change):
   ```powershell
   npx tsx scripts/import-mongo.ts --from-uri $atlas --db $atlasDb --dry-run
   ```
   Same totals as the import's `read` column. If they differ, stop and go to Part 6 (nothing on the live service has changed yet except being suspended; resume it).
3. **Switch the live service**, still suspended. Render, `roninarc-cloud`:
   1. **Settings, Build & Deploy, Branch**: `postgres-migration` (or `main`, if the branch has been merged by then).
   2. **Environment**: add `DATABASE_URL` = the **main** direct string. Then **remove `MONGO_URI`** from the list (copy its value somewhere safe first; you still have it in `$atlas`). Removing it means that even if Render restarts the old build, the old code cannot reach Atlas and writes nothing. Choose **Save only** (no deploy yet) if Render asks.
   3. `JWT_SECRET` and every other key stay as they are, so everyone stays signed in and link codes keep working.
4. **Deploy.** Click **Resume** (or, if the service is already running, **Manual Deploy, Deploy latest commit**). Resuming may start a build by itself; if it does not, run **Manual Deploy, Deploy latest commit** yourself. Wait for the deploy to be "Live".
5. **Check:**
   - `https://roninarc-cloud.onrender.com/health` shows `RoninArc was healthy` and the **new version** from Part 0 (not the old one). A first request can take about a minute.
   - Render Logs show `PostgreSQL connected`, no errors.
   - Phone: open the app, sign in with your usual email and password. Good looks like: your library is there. Change something (for example a game's status), close and reopen the app: the change is still there.
   - PC: open the desktop app and click sync (Settings, RoninArc Cloud). Good looks like: "synced" with no error, and the change from the phone arrives.
6. **Tidy up.** Render: delete (or suspend) the `roninarc-cloud-rehearsal` service. Neon: delete the `rehearsal` branch (it still counts against the 1 GB). Close your PowerShell window (it held the connection strings).

If anything in step 5 does not look right, go to Part 6.

## Part 5. Keep Atlas for 4 weeks

- Do not delete, pause, change or drop anything in Atlas. It is your rollback, and the importer never wrote to it.
- Atlas also keeps running at no cost on the M0 plan. Put a reminder in your calendar for four weeks after the switch date: if the cloud has run without trouble, delete the Atlas cluster then. Keep the `MONGO_URI` string in your password manager until then.
- In those four weeks, check Neon's storage once (console, project, Storage): well under 1 GB is expected. If you get close to it, tell Claude.
- Ask Claude to add the cutover (date, counts, version) to `docs/postgres-migration-plan.md` and to commit it as `docs: cloud cutover to Postgres`.

## Part 6. Rollback

**Before the switch (Parts 1 to 3):** nothing to undo. Delete the rehearsal service and the Neon project if you want to start again.

**During or after the switch**, back to Atlas and the old code:
1. Render, `roninarc-cloud`, **Settings, Build & Deploy, Branch**: `main` (the code from before). If `main` has been merged with the new code since, use **Manual Deploy, Deploy a specific commit** with the commit you tagged in Part 0 (`cloud-before-postgres`).
2. **Environment**: put `MONGO_URI` back (from your password manager); remove `DATABASE_URL` (the old code ignores it, but remove it so nobody is confused).
3. Deploy and check `/health` shows the **old** version, then the phone signs in.

What you lose by rolling back: anything written to the new cloud after the switch (a new phone sign-up, a changed game) stays in Neon only. Rolling back within the first hour or so loses almost nothing; the longer you wait, the more phone-side changes would be lost, so decide early. Nothing in Atlas was ever modified by the switch.

---

## Pooled address (only if you ever need it)

If the cloud later runs several instances and Neon shows too many connections, you can use the pooled address (Connect, Connection pooling ON, host contains `-pooler`) as `DATABASE_URL`. Then also set `DATABASE_DIRECT_URL` to the direct address: the backend does its schema changes over the direct one, and skips the UTC start-up option that the pooler refuses; at start-up it checks that the database's own time zone is UTC (Neon computes normally report UTC or GMT, both accepted) and stops with a clear message if it is not. In that case run once in the Neon SQL editor: `ALTER ROLE neondb_owner SET timezone = 'UTC';`.

## What the backend does for Neon (for reference)

- **TLS:** the URL's `sslmode=require` is read as `verify-full`: the connection is encrypted and Neon's certificate and name are checked against Node's list of certificate authorities. Nothing turns the check off.
- **Time zone:** on the direct address the backend sets the session to UTC itself; on a pooled address it checks the server's zone at start-up (above).
- **Sleeping database:** at start-up the backend retries for up to 60 seconds while Neon wakes (`DB_CONNECT_WAIT_MS` to change it); idle connections close after 10 seconds so none is left dead when Neon sleeps after 5 minutes; waiting for a connection gives up after 30 seconds. A request that hits a connection Neon just dropped fails once and the next request opens a new one; the server does not crash.
- **Pool:** at most 8 connections (`DB_POOL_MAX`). Neon's smallest compute allows about 100.
- **Importer:** `DATABASE_DIRECT_URL`, if set, is used by the importer instead of `DATABASE_URL`, and the importer waits up to 60 seconds for a sleeping database.
