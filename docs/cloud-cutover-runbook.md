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

The importer can read Atlas without writing anything anywhere (`--dry-run`). It also converts every document exactly like the real run, so a bad value shows up now and not on the switch day. It opens no database, so it cannot see a clash with rows that are already there; accounts that share an email (ignoring case) are handled by the import itself (the lowest account id keeps the email, the later ones are imported with none), and the dry run lists the account ids it would do that to as a `note:`.

1. In PowerShell (`E:\RoninArc\backend`):
   ```powershell
   cd E:\RoninArc\backend
   npm ci
   $atlas = Read-Host "Atlas connection string (mongodb+srv://...)"
   $atlasDb = Read-Host "Atlas database name (the word after the last / and before the ?, or test if there is none; see step 2)"
   npx tsx scripts/import-mongo.ts --from-uri $atlas --db $atlasDb --dry-run
   ```
   Paste the string when asked. It stays only in this window's memory.
2. **Which database name?** It is the word after the last `/` in the connection string and before the `?`. For `mongodb+srv://user:pass@cluster.example.net/roninarc?retryWrites=true` it is `roninarc`. If there is nothing after the last `/` (the string ends in `.net/?...` or just `.net`), MongoDB uses the database called **`test`**, so the name is `test`: that is the case for the live cloud.
   **An all-zero table means the wrong name.** MongoDB treats a database that does not exist as an empty one, so a wrong `--db` does not give an error from Mongo. The importer catches it: when the whole source holds 0 documents, the dry run prints the table and then `The database "<name>" holds no RoninArc data. Check the database name: ...`, and exits with an error. Run it again with the right name (the same applies to the real import, which refuses an empty source and writes nothing).
3. Good looks like: a table with one line per collection (`users`, `gamelibraries`, `notes`, ...), a total and a size, ending with the lines about dangling references and `note:`s, and no "The real import would fail". Write the **total documents** and **MB** down: that is your check list for Part 3 and Part 4.
   **Skipped games are a note, not an error.** The live data holds 18 games from the earliest version of the app (made 2025-12-08 to 2026-05-07, before RoninArc Cloud existed). They have no `userId`, only a lower-case `userid`, and the 2.x apps never showed them. **You chose to skip them**, so the importer leaves them out. In the table `gamelibraries` then reads `... documents, 18 would be skipped`, and there is a note: `18 game(s) in the old "userid" format were skipped (made before RoninArc Cloud; never shown by 2.x)`. The real import prints `read N  skipped 18  written N-18` and the `mongo_import` record keeps both numbers (`skipped`). Counts still have to match: read = written + skipped. Rows that point at such a game (a collection's game list, an activity, a play session, a note) are kept as they are, like any reference to a game that is not there, and are listed as `... (skipped legacy game)` under "dangling". Only a game with **neither** `userId` nor `userid` is an error.
4. Size rule: Postgres needs about twice the JSON size (indexes). The free plan has 1 GB per project, and the rehearsal branch and the real database both live in it. So the JSON size must be under about **200 MB**. The 15 December backup of your own library was 1,009 documents (well under 1 MB); even a few hundred thousand documents from other users is far below the limit.
   If the size is over 200 MB, stop and tell Claude: the options are Neon's paid plan or trimming old data first.
5. If it says "The real import would fail: N problem(s) found", each line below it is `collection.field (document <_id>): reason`: that document has a value the importer cannot read. The dry run lists **all** of them (the first 50, then `... and N more`), and the real import would stop at the first. The messages never print the content. Tell Claude the lines. Do not go on.

## Part 2. Create the Neon project and a rehearsal branch

1. Neon console, **New project**. Name `roninarc-cloud`, Postgres 17 (or the default), region **AWS Asia Pacific (Singapore)**. The project starts with a branch called `main` and a database `neondb`. Leave `main` empty for now: it is the real database for Part 4.
2. Make the rehearsal copy: **Branches, Create branch**. Name `rehearsal`, parent `main`, "Current data". (Branches are free and share the project's 1 GB.)
3. Get the two addresses you need. Open **Connect** (button at the top of the project page) and for each of the two branches choose: branch, database `neondb`, role `neondb_owner`:
   - Turn **Connection pooling OFF**. The address must not contain `-pooler`.
   - Copy the **connection string**. It looks like `postgresql://neondb_owner:...@ep-xxxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`.
   - Keep the `rehearsal` one and the `main` one in your password manager under clear names ("Neon rehearsal direct" and "Neon main direct").
4. Good looks like: two strings, different `ep-...` hosts, neither containing `pooler`, both ending in `sslmode=require`.
5. Write down the **host name** of each branch (the part between `@` and the next `/`, for example `ep-quiet-dew-a1b2c3.ap-southeast-1.aws.neon.tech`). A host name is not a secret and is not the password. Label them "REHEARSAL host" and "MAIN host". You use them below to check, before every import, that the string you pasted points at the database you meant.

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

1. In PowerShell (`E:\RoninArc\backend`; `$atlas` and `$atlasDb` may still be set from Part 1, otherwise ask again as in Part 1). First paste the string and **check which database it points at**; this prints only the host and the database name, never the password (not even when the string is malformed: it never prints what you pasted), and clears the string again if the host is not the one you expect:
   ```powershell
   $env:DATABASE_URL = "$(Read-Host 'Neon REHEARSAL direct string')".Trim()
   $expected = "PUT-THE-REHEARSAL-HOST-HERE"   # the REHEARSAL host you wrote down in Part 2
   $h = $null; $d = $null
   if ($env:DATABASE_URL -match '^postgres(?:ql)?://[^@/\s]*@([^/:?\s@]+)(?::\d+)?/([^?\s]*)') { $h = $Matches[1]; $d = $Matches[2] }
   if ($h -eq $expected) { Write-Host "OK: host $h, database $d" -ForegroundColor Green }
   else { Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue; if ($h) { Write-Host "STOP: that string points at host $h, not the rehearsal branch. Nothing was imported." -ForegroundColor Red } else { Write-Host "STOP: that is not a plain postgresql://... string (a space, quotes, or a psql command around it?). Nothing was imported." -ForegroundColor Red } }
   ```
   Only if it says OK, run the import:
   ```powershell
   npx tsx scripts/import-mongo.ts --from-uri $atlas --db $atlasDb
   ```
   (After a STOP, `$env:DATABASE_URL` is empty; the import command would then fail with "No database configured". Paste the right string and run the check again.)

   If the string is a genuine Neon string and still gets "STOP: that is not a plain postgresql://... string", its password probably holds a special character (`@`, `/`, `:`, `?`, `#`, `%` or a space). Either percent-encode that character in the password (for example `@` becomes `%40`, `/` becomes `%2F`, `:` becomes `%3A`) or, simpler, reset the role's password in the Neon console (Roles, Reset password) and copy the new string.
2. Good looks like: "Import finished." and a line per collection with `read N  written N` and **no** `MISMATCH`; the totals equal the ones from Part 1. `gamelibraries` reads `read N  skipped 18  written N-18` (the skipped legacy games of Part 1, your choice); that is correct, `MISMATCH` only shows when read is not written plus skipped. A line `note: ...` about "owner id(s) ... have no account" or "dangling" is information, not an error (old leftovers are kept as they are).
3. Check it in Neon too: console, branch `rehearsal`, **SQL Editor**:
   ```sql
   select value from roninarc.meta where key = 'mongo_import';
   select (select count(*) from roninarc.users) as users, (select count(*) from roninarc.games) as games, (select count(*) from roninarc.notes) as notes;
   ```
   The first query shows the finished import with its counts (written by the importer itself, inside the same transaction as the data). The second shows `users`, `games` and `notes` equal to the Part 1 numbers for `users`, `gamelibraries` (minus the 18 skipped games) and `notes`.
4. Clear the variable when done: `Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue`.
5. If the import failed or stopped halfway: nothing was written (it is one transaction) and you can run the same command again. If it ran fine and you want to run it again, the importer refuses ("already imported"). Reset the rehearsal branch as described in **Part 7** (or delete the `rehearsal` branch in Neon, create it again, and update the rehearsal service's `DATABASE_URL`), then do a fresh dry run (Part 1) before importing again.
6. If you pasted the **main** string by mistake and the import ran: `main` is still unused by the live service at this point, so reset it with Part 7 (it is safe there), and start 3b again with the right string. Do not carry on with Part 4 until `main` has been reset or you have confirmed it is the database you want to import into again.

### 3c. Sync test against the rehearsal service

The e2e suite can talk to a cloud that runs elsewhere: `E2E_CLOUD_URL` (set in `e2e/env.ts`). Your own PC backend in the test links to that cloud, the tests make their own throw-away test accounts there (names like `e2e_...@example.com`), and only the specs that need nothing but the cloud's public API are run.

1. In PowerShell:
   ```powershell
   cd E:\RoninArc\e2e
   $env:E2E_CLOUD_URL = "https://roninarc-cloud-rehearsal.onrender.com"
   npx playwright test --project=api tests/api/sync.spec.ts tests/api/sync-deletes.spec.ts -g "Sync with RoninArc Cloud|Sync and deletes made mid-round" --workers=2
   Remove-Item Env:E2E_CLOUD_URL -ErrorAction SilentlyContinue
   ```
   (The suite still starts its own local servers as usual; that is normal. The first request may be slow while Render and Neon wake up; the tests wait.)
2. Good looks like: all selected tests pass. Failures with "429" or "Too many" mean `RATE_LIMIT_MULTIPLIER` was not set on the rehearsal service; set it and run again. Failures that mention `5xx` or timeouts: open the rehearsal service's Logs in Render and send Claude the first error line.
3. Also try the phone: it cannot be pointed at the rehearsal service without a new build, so skip that here. The real phone check is in Part 4.

## Part 4. The real switch (a short maintenance window)

Pick a time when nobody is using the phone app or PC sync. Allow 30 minutes. While the live service is stopped, apps show "cloud unreachable" or look offline; PCs and phones keep their data and sync again afterwards.

1. **Stop writes.** Render, live service `roninarc-cloud`, **Settings** (bottom), **Suspend Service**. Good looks like: status Suspended, `/health` no longer answers.
2. **Import into the real database** (Neon `main` branch, still empty). Check the host first, exactly as in 3b, then import:
   ```powershell
   cd E:\RoninArc\backend
   $env:DATABASE_URL = "$(Read-Host 'Neon MAIN direct string')".Trim()
   $expected = "PUT-THE-MAIN-HOST-HERE"   # the MAIN host you wrote down in Part 2
   $h = $null; $d = $null
   if ($env:DATABASE_URL -match '^postgres(?:ql)?://[^@/\s]*@([^/:?\s@]+)(?::\d+)?/([^?\s]*)') { $h = $Matches[1]; $d = $Matches[2] }
   if ($h -eq $expected) { Write-Host "OK: host $h, database $d" -ForegroundColor Green }
   else { Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue; if ($h) { Write-Host "STOP: that string points at host $h, not main. Nothing was imported." -ForegroundColor Red } else { Write-Host "STOP: that is not a plain postgresql://... string (a space, quotes, or a psql command around it?). Nothing was imported." -ForegroundColor Red } }
   ```
   Only if it says OK:
   ```powershell
   npx tsx scripts/import-mongo.ts --from-uri $atlas --db $atlasDb
   Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
   ```
   If it says "already imported", `main` is not empty (an earlier import, or a rollback you are retrying): do not go on; see Part 7.
   (If `$atlas` is empty, set it again as in Part 1. Do not leave PowerShell open with the strings afterwards: close the window at the end.)
   Good looks like: the same as 3b. Counts must also match a **fresh** Atlas dry run (the live service is suspended, so Atlas can no longer change):
   ```powershell
   npx tsx scripts/import-mongo.ts --from-uri $atlas --db $atlasDb --dry-run
   ```
   Same totals as the import's `read` column. If they differ, stop and go to Part 6 (nothing on the live service has changed yet except being suspended; resume it). After a failed attempt, Part 7 tells you how to start the import over.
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

What you lose by rolling back: **everything written to the new cloud after the switch is missing from Atlas**, whoever made it: a phone sign-up, a changed game on the phone, **and changes made on a PC that synced to Neon after the switch**. Nothing is lost on the devices themselves: the phone and every PC still hold their own copy.

What a PC does after a rollback (read from `backend/src/modules/sync/localSync.ts`): a PC pushes a row only when it has been edited since it was last marked as synced. Rows that reached Neon were marked as synced, and rows the PC pulled from Neon (for example a change made on the phone) are marked as synced too. So after the rollback the PC does **not** send them again to the restored cloud: they stay on the PC and are missing from the cloud copy (and so from the phone) until that row is edited again. The same goes for deletes: a delete the PC already reported is not reported again. Only things the PC had not yet pushed at the moment of the switch, and anything edited from then on, go up to the old cloud.

There is no button in the app that makes a PC send its whole library again (the "stop syncing and sign in again" path that does it exists in the backend but is no longer wired to a screen). If you roll back after a day or more of use and want the missing changes back in the cloud, tell Claude before you do anything else: a small one-off script that marks a PC's rows as not synced is needed (not part of this task). Rolling back within the first hour or so loses very little; the longer you wait, the more is missing, so decide early.

To avoid the problem, keep the first hours after the switch quiet: do not use the phone for new changes until you have checked the cloud (step 5 of Part 4) and decided to stay. Nothing in Atlas was ever modified by the switch.

**Trying the switch again after a rollback:** `main` in Neon still holds the first attempt (with its import marker, so the importer will refuse). Start over with Part 7 first, then repeat Part 1 (a fresh dry run: Atlas changed again while it was live), and Part 4 from step 1.

## Part 7. Starting the Neon database over (reset)

The importer refuses to import into a database that already holds an import ("already imported"). That is a safety, so nothing is ever imported twice. To import again you must first empty the database. Everything RoninArc keeps in Neon lives in one schema called `roninarc`; dropping it removes every table and every row, and the backend creates it again on its next start.

**When it is allowed**
- The `rehearsal` branch: any time (it only holds test data).
- The `main` branch: only while **no live service uses it** because the switch has not happened yet (you pasted the wrong string in 3b, or an import in Part 4 failed or needs repeating before the service was switched), or because you rolled back (Part 6) and the live service is back on Atlas. In the rollback case, everything written to the new cloud since the first switch is deleted by this, which is exactly what the rollback already gave up.
- **Never** while the live `roninarc-cloud` service points at `main` and you intend to keep using it: it would delete every account and every library in the cloud, and Atlas (frozen at the time of the switch) would be the only copy.

**How**
1. Neon console, choose the branch at the top of the project page, **SQL Editor**. Check the branch name shown in the editor is the one you mean.
2. Look first at what is in it, to be sure:
   ```sql
   select value from roninarc.meta where key = 'mongo_import';
   select count(*) as users from roninarc.users;
   ```
   Expected for a database you want to reset: an import row with the counts you saw, and the number of users you expect. If the numbers are not what you expect, stop and ask. If instead you get an error like `relation "roninarc.meta" does not exist`, the branch is already empty: there is nothing to reset, go straight to step 5.
3. Wipe it:
   ```sql
   DROP SCHEMA roninarc CASCADE;
   ```
   This cannot be undone. (Alternatively, delete the whole branch or project in Neon and create it again; for `main`, create the project again and copy the new strings.)
4. If a Render service uses this database, restart it afterwards (it recreates the empty tables on start), or leave it suspended until the import is done.
5. Do a fresh dry run (Part 1; Atlas may have changed) and then the import, with the host check, as in 3b or Part 4 step 2.

---

## Pooled address (only if you ever need it)

If the cloud later runs several instances and Neon shows too many connections, you can use the pooled address (Connect, Connection pooling ON, host contains `-pooler`) as `DATABASE_URL`. Then also set `DATABASE_DIRECT_URL` to the direct address: the backend does its schema changes over the direct one, and skips the UTC start-up option that the pooler refuses; at start-up it checks that the database's own time zone is UTC (Neon computes normally report UTC or GMT, both accepted) and stops with a clear message if it is not. In that case run once in the Neon SQL editor: `ALTER ROLE neondb_owner SET timezone = 'UTC';`.

## What the backend does for Neon (for reference)

- **TLS:** the URL's `sslmode=require` is read as `verify-full`: the connection is encrypted and Neon's certificate and name are checked against Node's list of certificate authorities. Nothing turns the check off.
- **Time zone:** on the direct address the backend sets the session to UTC itself; on a pooled address it checks the server's zone at start-up (above).
- **Sleeping database:** at start-up the backend retries for up to 60 seconds while Neon wakes (`DB_CONNECT_WAIT_MS` to change it); idle connections close after 10 seconds so none is left dead when Neon sleeps after 5 minutes; waiting for a connection gives up after 30 seconds. A request that hits a connection Neon just dropped fails once and the next request opens a new one; the server does not crash.
- **Pool:** at most 8 connections (`DB_POOL_MAX`). Neon's smallest compute allows about 100.
- **Importer:** `DATABASE_DIRECT_URL`, if set, is used by the importer instead of `DATABASE_URL`, and the importer waits up to 60 seconds for a sleeping database.
