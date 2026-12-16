# RoninArc roadmap

Current release: **3.0.0**, on [GitHub releases](https://github.com/Aadhikrish23/RoninArc/releases).

## Done

### Foundations
- **Accounts:** auth with access and refresh tokens, "Remember me", sign out everywhere, change password, delete account.
- **App structure:** feature-based frontend, modular backend.
- **API docs:** OpenAPI 3.1 at `/api/docs`, kept complete by tests.
- **Logging:** structured logs with request ids, Sentry support.

### Library and tracking
- **Library:** statuses, filters and sorting, and a game page with IGDB details.
- **Notes and reviews:** a 1–10 rating with optional text per game, plus any number of notes.
- **Collections:** create, rename, delete, add and remove games.
- **Dashboard:** stats, playtime, activity feed and continue playing.
- **Play sessions:** started when a game is launched, ended when the game's own process closes.
- **Recommendations:** "play next" and "discover", with reasons and dismissals.
- **Game data:** moved from RAWG to IGDB, with batch metadata enrichment and style tags.

### Stores and launching
- **Steam:** "Sign in through Steam" plus the Web API for the full owned library.
- **Epic:** sign-in and library import.
- **Installed games:** found locally for both stores and launched from RoninArc.
- **Not installed:** "Open in Steam/Epic" for owned games.

### AI assistant
- **Actions:** plain-language control of the library, collections, reviews, notes, launching and recommendations.
- **Reliability:** grounding and correction checks against the user's own words, undo, follow-up offers, and answers to game questions.
- **Providers:** NVIDIA NIM with fallback models (Ollama for development), a per-person daily limit in the cloud.
- **Testing:** 24 playtest rounds, with every finding turned into a test.

### Desktop app
- **Self-contained Windows installer:** embedded PostgreSQL (MongoDB before 3.0.0), no Node install needed, splash screen on a slow start.
- **Keys:** handled through keygate, with per-install tokens.
- **Updates:** automatic, from GitHub releases; from 1.0.2 on they download only what changed.
- **Support:** problem reports zipped to the Desktop, including the AI logs, which now live in the app-data log folder and survive reinstalls.
- **Settings:** redesigned as one column of rows.

### Cloud and phone
- **RoninArc Cloud:** on Render and a hosted PostgreSQL (Neon; MongoDB Atlas before 3.0.0), with password reset email through Resend.
- **Sync:** offline-first, with merge-by-game, tombstones and "later change wins".
- **Android app:** library, game pages, collections, dashboard, add games, the assistant and settings.
- **Landing page:** download links that always point at the newest release.

### Done in 1.0.2 (agreed 2026-11-09)

**AI fixes**
- **Series collections:** "move all my God of War games into the collection" reaches every owned game in the series, including two games with the same title.
- **Batman request:** "add the Batman games, create a Batman collection and put them in it" works. One shared word ("City") no longer counts as owning the game.
- **Unclear games:** when one game is unclear, the clear steps run first and only that game is asked about. A name that fits two owned games equally well asks "which one?".

**Phone app**
- **Settings:** redesigned to match the desktop's one-column rows.
- **First sign-in:** no longer fails while the free-plan cloud wakes up. The app waits, says "Waking up the server…", and retries.

**Getting the library onto the phone**
- **Seamless account:** sign-up (needs internet) creates the PC and cloud account together; sign in anywhere and the library follows. The earlier link code, QR code, manual sync and "Sync with my other devices" checkbox were removed.

**Housekeeping**
- **Website:** shows the current version.
- **Updates:** download only what changed (versioned installer names, GitHub update feed).
- **Old backup:** the Atlas backup mirror is removed now that sync exists.
- **Clean-up:**
  - removed the unused `ai_v2` module and the RAWG leftovers
  - added `backend/.env.example`
  - builds start from a clean `dist/`

### Done in 1.0.3 (2026-11-09)

- **Email sign-in only:** accounts sign in with email and password on the PC and the phone; names are display names and don't have to be unique. Old PC accounts without an email are asked to add one. An email that already has a cloud account links by its password (same person, libraries merge) or asks for it in Settings.

### Done in 1.0.4 (2026-11-12)

- **Security hardening** from a code review: no tokens or passwords in logs; the PC's backend only answers this PC; sync can't touch other accounts' data; one account per email, atomic refresh and reset tokens; passwords need 8 characters; casual replies like "thanks" no longer confirm removing a game; the desktop app validates game launches and sign-in windows. A GitHub workflow builds and scans every push. See the Security hardening section in [architecture.md](architecture.md).
- **Fixed:** an expired session now returns to the login page in the installed app.

### Done in 1.0.5 (2026-11-13)

- **Security hardening, found by a black-box pentest** against a local copy (not the live service): the phone pairing code's "10 guesses per network" limit was keyed by a header the caller controls, so rotating it reset the limit and let the 6-digit code be brute-forced with no password within its 10-minute life. The same trick defeated sign-in's own brute-force limit. Both routes now also enforce a limit that header games can't reset: a fixed cap shared by every caller on the pairing code, and a per-account cap on sign-in. Also: deleting a review that doesn't exist (or isn't yours) now correctly replies 404 instead of a false "success". See the Security hardening section in [architecture.md](architecture.md).

### Done in 1.0.6 (2026-11-21)

- **Dependency security updates.** The backend's libraries had 2 critical and 4 high known vulnerabilities (Mongoose input-filter and prototype-pollution bugs, an IP-spoofing bug in the library Express uses behind a proxy, and denial-of-service bugs in request parsing and routing). All are updated (Mongoose 9.0 to 9.12); the production-dependency audit now passes for the backend, UI, phone app and website. `electron-updater` stays pinned at 6.6.2 (its two advisories concern credentials on cross-origin redirects, which the updater doesn't send); upgrading it needs a proper update test first.
- **`GET /health` reports the backend's version**, so a cloud deploy can be confirmed from outside.

### Done in 1.0.7 (2026-11-22)

- **A better AI model.** The assistant's main model was the small `nemotron-3.5-lightning-30b-a3b`. Replaying real prompts showed it planned only 14 of 24 varied requests correctly: it dropped the "create a collection / put them in it" half of multi-step requests, planned "drop gta 5" as removing the game, and turned "read me my notes" into a saved note. The main model is now `nemotron-3.5-super-vl-120b-a12b` (23 of 24, at about the same speed), with `nemotron-3-ultra-550b-a55b` and then the small one as fallbacks. Keygate's allowlist, the cloud's settings and the app's built-in list all changed together.
- **The AI fallback chain had been dead since 2026-11-18**, when NVIDIA retired both fallback models. The client now logs every model failure in production too, drops a retired model (HTTP 404/410) until restart, and still reports a clear error if none are left.
- "Read me my notes" is always a library lookup, whichever step the model plans.
- **`backend/scripts/ai-model-eval.cjs`** replays a real prompt from an app log with 24 varied messages and scores each model, so model changes are judged before they ship (the test suite uses a stand-in model and cannot).

### Done in 3.0.0 (2026-12-16)
- **New database:** RoninArc stores your library in PostgreSQL instead of MongoDB, on the PC (a Postgres server bundled in the installer and started with the app) and in RoninArc Cloud (a hosted Postgres). Prisma replaces Mongoose; every API response, the sync format and the phone app are unchanged.
- **One-time move:** the first start of 3.0.0 copies the old library into the new database, which takes a few seconds, and leaves the old `mongodb-data` folder untouched. A second start never imports again, and a start interrupted mid-import retries cleanly.
- **Cloud:** a command-line importer (`backend/scripts/import-mongo.ts`, with a dry run) and a step-by-step runbook (`docs/cloud-cutover-runbook.md`) move the cloud's data from Atlas to Postgres.
- **Licenses:** the PostgreSQL and ICU license texts ship inside the installed app (`resources/postgres-bin/licenses`), and Settings' footer says the library is stored with PostgreSQL.
- Plan, spike and gate results: `docs/postgres-migration-plan.md`, `docs/postgres-gate-a.md`.

### Done in 2.3.0 (2026-12-15)
- **Dated earlier play:** on a game's page, "When did you play it?" puts hours played before RoninArc on a day, month or year (several entries per game, removable). They show in the Dashboard's Week, Month and Year views; month and year entries sit under "Sometime this month/year" and never count as last played.
- **Before RoninArc:** the Dashboard Playtime card lists each game's undated hours (a store's counter, or hours typed in without a date).
- **Going back in time:** Previous and the date box reach any earlier week, month or year (to 1990); an empty period says "Nothing played". Jumping to a date narrows to that day only if something was played on it.
- **Fixed:** a game added on both the phone and the PC lost its .exe path on the PC after syncing, so it could not be launched. The PC now keeps its own path.
- Plan written for moving the database from MongoDB to PostgreSQL (`docs/postgres-migration-plan.md`); done in 3.0.0.

### Done in 2.2.0 (2026-12-15)
- **Dashboard playtime:** Week, Month and Year views (the month is a calendar, the year has a bar per month) and a "Go to date" box to look up any day, month or year.
- **Backlog card redesigned:** one coloured bar for every status (each opens the Library filtered to it), an "Up next" list with a reason on each game (Paused, left on Playing, or planned), and a "No status" count with a Sort them button.
- **Steam games with hours are no longer "never played" with "No status":** Steam's last-played date is kept, and a game with an hour or more and no status becomes Playing (played in the last 30 days) or Paused. A status you set is never changed. Typing hours into "Add hours played before" does the same.
- **Find games on this PC** (desktop, Library): looks through the games folders you add and lists games that aren't in the library, with the game database's name and cover when it knows the game, and the program already set. It reads folder and program names only.
- Games can carry a last-played date from outside RoninArc (`lastPlayedAt`).

### Done in 2.1.1 (2026-12-15)
- The PC window no longer has a maximize button or full screen; it can still be resized by dragging an edge.

### Done in 2.1.0 (2026-12-15)
- **Time played from before RoninArc:** Steam's and Epic's own hours are imported on sync (Epic's source is undocumented, so it is best-effort), and a game page has "Add hours played before" for anything else. Totals never count a session twice.
- **Pick a game's folder** instead of its .exe: the program is found, or the likeliest are offered to choose from.
- **Games the database doesn't have** can be added by name ("Add it yourself" in search), with a standard cover.
- **Same title twice:** adding one asks first; two entries already there can be merged from the game page.
- **Safer launching:** installers, uninstallers, Windows tools and RoninArc's own files are refused as a game, when picked and when launched; unfamiliar programs are confirmed once; a location arriving through cloud sync is ignored.
- **The window scales to the screen** (resizable again): the app is laid out for 1280x720 and zoomed to fit, so small laptops show nothing cut off and large monitors show the same layout bigger.
- The launch button says what it does: Launch, Set location, or Locate game; a location you chose beats "Open in Steam/Epic".
- Rescan reports in one short line; collections are compact tiles; focus returns to the account button after Edit name instead of lighting up the logo.

### Done in 2.0.8 (2026-12-12)
- Log in and sign up forms on frosted glass; no red underline on their links.
- Cards for a game owned on two stores show icon badges, so they no longer overlap the status.
- The PC window is a fixed 1280x720 (smaller screens get what fits): no resize, maximise or full screen.

### Done in 2.0.7 (2026-12-12)
- A game owned on both Steam and Epic: the game page, cards and rows now offer "Open in" for each store (not only the first one added), and Home's "Playing on" uses the store the game actually launches through.

### Done in 2.0.6 (2026-12-11)
- UX audit pass. Home shows the backlog when nothing is installed; the game page is shorter with notes first and one Details block; moving a game says where it went and finishing one shows a Cleared banner; one red across themes with themed dialogs and toasts; All Games keeps Search, Status and Sort visible and folds Source and Installed into "More filters"; every page has a heading, fields are labelled, contrast and link sizes fixed, the Welcome dialog closes with Esc.

### Done in 2.0.5 (2026-12-10)
- Change password (PC and phone) no longer asks for the current password: it emails a link to the account's own email, and opening it sets the new password (same single-use 30-minute link as Forgot password).

### Done in 2.0.4 (2026-12-09)
- Steam: the owned list now comes from the account's licenses page (the store's owned-apps list is empty), matched to games by name. All 37 of the tester's games import. Newer games get their real cover art from the store's asset list.

### Done in 2.0.3 (2026-12-09)
- Steam: the store only listed 0 owned apps because the Steam sign-in covers steamcommunity.com, not the store. The desktop app now opens one store sign-in window when needed and reads the full owned list (free games, demos, playtests) from it.

### Done in 2.0.2 (2026-12-09)

- Steam: also imports games the Web API hides and free games, demos and playtests (read from the signed-in store session; not checked on a real session yet).
- Assistant: lists games by source; everyday words no longer name a game.
- Library source filter: All, From Steam, From Epic, Added by me. Home keeps its dark scene in the light theme.

### Done in 2.0.1 (2026-12-08)

- Phone: "Show password" on log in; the RoninArc Cloud card is gone from Settings.
- Ships `electron-updater` 6.8.11 and the phone tooling updates.

### Done in 2.0.0 (2026-12-08)

- Home shows only games installed on this PC, laid out to suit how many there are.
- "Backlog" means Plan to Play, Paused, or Playing untouched for 30 days; never games with no status.
- Suggestions only for games linked to what you play (series, studio, style), each with the reason; the mood search box is gone.
- **Home page UI redesigned:** your games are collector cards (rank by time played, flip for details) over a podium, with a disc player below. It replaces the turntable.
- **Resume** opens the card as a game case, loads the disc into the player and then starts the game; closing the game puts it back; while it runs the button says **Playing**. A click skips the animation.
- **Game details** turns the card over and grows it into the game's page.
- **Log in and sign up redrawn:** an illustrated ronin beside the form; the two pages swap sides with a slide.
- **Skeletons** replace the loading spinners and text on every page.
- **Dashboard playtime** can be browsed week by week; clicking a day lists what was played and for how long.
- **Fixed:** the top-bar search results scroll instead of being cut off at the bottom of the window.
- **Fixed:** something deleted during a sync (such as an undone "Not interested") no longer comes back.
- Released in 2.0.1: `electron-updater` 6.8.11 and updated phone tooling libraries clear the dependency audit. The new updater was tried against a local feed (found, downloaded) and GitHub (up to date); restart-and-install was not.

### Done in 1.0.9 (2026-12-06)

- **New look ("Hall"):** a 3D Home (the games you're playing on a turntable, up to 7), a top bar with Home, Library and Dashboard, a global search (your library, backlog and games to add), breadcrumbs, a red-arc theme with a working light mode, and a side-panel assistant ("Ronin"). The profile menu holds Theme, Edit name, Settings and Log out.
- **Library** is at `#/library`; Home is `#/`.
- **Display name** can be changed (`PATCH /auth/name`).
- **One account on PC and phone:** sign-up creates the cloud and local account together; the link code, QR and manual sync are gone.
- **Smart launch**, stronger password rules, a single-file backend, a forced update pop-up, and crash reports (needs a Sentry DSN to be live).
- Dashboard: Recent activity and the 3D bars were removed.

### Done in 1.0.8 (2026-12-03)

Fixes to the assistant found by using it:
- **"Rename this collection to X"** uses the collection the conversation was just about. If it still has to ask "which collection?", your answer finishes the original request.
- **Changing a whole collection at once:** "mark all the games in this collection as completed", "I completed all of them" and "mark them as completed" set every game in it. Questions and "except…" are left alone.
- **Several steps with a delete:** in "do A and delete the collection B", A runs first and the delete's confirmation comes last. Before, A was silently dropped.
- **"Add all the Assassin's Creed games":** when the model names the series as one game, the app asks IGDB for the franchise's PC games (and titles starting with the series name) and adds each one. "Add all the batman arkham games" is no longer read as one game's title.
- **Notes:** "add a note on elden ring: beat Malenia before Elden Beast" saves the note; the words "beat X" in a note no longer add a game.

From a design review of the app and the website:
- **Narrow windows:** the top bar no longer pushes every page sideways below about 480px (the name hides, the tabs tighten); a test covers it.
- **Keyboard focus:** one clear purple ring on every focusable element.
- **Recommendations:** says "Finding picks for you" while the game database answers, instead of bare grey boxes.
- **Website:** looser heading spacing and less empty space under the first screen.

## Next

- **A standing AI regression set:** grow the 24-message evaluation, and run it whenever a model or the planner prompt changes.
- **Phone account switching:** revoke a phone's old refresh token when it switches account with a code.
- **APK signing:** sign the APK with a release keystore before sharing it widely.

## Later
- **Installer:** code-sign it to remove the "Windows protected your PC" warning.
- **Cloud plan:** move the cloud off the free plan once testers rely on it, so the first request doesn't wait for it to wake up.
- **More stores:** GOG and other launcher imports.
- **Achievements:** if they fit the product.
