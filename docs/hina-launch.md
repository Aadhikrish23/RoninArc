# RoninArc and the installed Hina (launch plan L5): report

Date: 2026-12-20, updated 2026-12-21. Branch `feat/hina-module` (not pushed, not merged). Instruction: `E:\Hina\docs\module-guides\launch-integration.md`.
Nothing in `E:\Hina` was changed. Every run used a throwaway Hina data folder, a made-up library and test accounts.

## What was built
| Instruction | RoninArc |
|---|---|
| 1. Package | `node backend/scripts/pack-hina.mjs` stages `release/hina/roninarc`; then `hina module pack`. |
| 2. Importer entry | `backend/src/hina/importEntry.ts` (`importData`), a wrapper over `importLibrary`. |
| 3. Sign-in client | `roninarc-desktop`, redirect `http://127.0.0.1:47615/hina/callback` (nothing listens; the window is stopped there). |
| 4. Launch in Hina mode | `desktop/services/hinaLaunch.js` (CommonJS copy of `local-launch`), `hinaMode.js`, wired in `desktop/main.js`. |
| 5. First move | Asked once; then the command is shown, with "Copy the command". |

## Results
- **Package:** `roninarc-3.0.5.hinapkg`, 11.7 MB (36 MB unpacked: PGlite 27 MB, server 7.8 MB, screens 1.5 MB).
- **Install** (built Hina, `dist\hina-win`): `installed roninarc 3.0.5. It loads at the next start.`; the host log shows 2 migrations and `module mounted`.
- **Import dry run**, made-up library (PGlite folder): passed, 11 rows across 8 tables, nothing written. The real run imported them; a second run was refused.
- **Packaged app** (`win-unpacked`, own data folder, offline): signs in once and opens `/app/roninarc` with no server or database of its own;
  the next start needs no window. With an existing PC library and an empty Hina it asked, showed the command, the import ran from the
  running app's Postgres, and the next start used Hina with the moved game.
- **Hina conformance kit:** 21 passed, 0 failed, 11 skipped.

## What did not fit
1. **The source is a file, not an address.** The PC database has a password and a new port at each start, so the app writes
   `hina-import-source.json` in its data folder (removed on quit) and `--source` points at it. RoninArc must stay open while the import runs.
2. **The product cannot start the import.** The person has to run `hina stop` and the command. A `POST /hina/imports/<id>` would remove that.
3. **No desktop features in Hina mode** (fixed in sprint 5, below): Hina's window used to load without RoninArc's preload, because every module's page would get those calls.
4. **Updates:** they still download and install on quit, but the "update required" pop-up is part of RoninArc's own screens and is not shown.
5. `hina module import` crashed when its input closed at the `y/N` question (reported; Hina says fixed 2026-12-21, not rechecked here).
6. Closing the sign-in window, or "Keep it here", is remembered. To be asked again, delete `hina.json` in RoninArc's data folder.

## Not done or not checked
- No real data imported. A dry run on a copy of real data passed (below).
- Waking a stopped Hina from the real app works. The Hina installer itself was not used.
- "Hina unavailable, using the local library" (shown in the window title) is covered by tests only.

## Hina's check and Sprint 1 (2026-12-21)
- **Launch helper:** the default wait is now 90 s, as in Hina's helper (a first start can take about 40 s; 30 s fell back to standalone).
- **`displayName`:** added to our copy of `AuthInfo`. Nothing in RoninArc greets anyone with "there" or by name, so no wording changed.
- **Extensions:** RoninArc's migrations create none, so it needs no extra Postgres extension.

## Dry run on a copy of the owner's library (2026-12-21)
A copy of the PC database (app closed), a fresh throwaway Hina (built app), the 3.0.5 package: `installed roninarc 3.0.5.`, then
`Dry run passed, nothing written.` 319 games, 3 collections, 274 Epic ownerships, 17 play sessions, 2 reviews, 453 activities,
3 recommendation feedbacks, 0 notes. Left behind by design: tombstones, cloud sync links, refresh tokens and the old workspace.
The library has two accounts, so `--account` was needed. The command the app showed did not include it; fixed the same day: it now names the account signed in to RoninArc (a placeholder when nobody is).
The copy was deleted afterwards.

## Open from Hina and start games (sprint 5, 2026-12-22)
Guide: Hina's `open-and-launch` sprint (`E:\Hina\docs\superpowers\specs\2026-12-22-open-and-launch-design.md`). Branch `feat/hina-module`, not pushed.
- **Registration:** at every start of the installed app, `services/hinaLaunch.js` `registerApp` writes `apps\roninarc.json` (`{ "exe": process.execPath }`) in Hina's data folder when `runtime.json` is there (`HINA_DATA_DIR` wins). Never in a development build.
- **`--hina-launch=<gameId>`:** read on the first start and from `second-instance`. Only `^[A-Za-z0-9_-]{1,64}$` is acted on. On Hina the id goes to RoninArc's own screen (not fetched in the main process): the screen starts the game through the same path as the assistant's "launch", so the saved path and its checks, the "Run this program?" question and play tracking all run. A request that comes before the screen is ready waits until it asks (`hina:take-launch`). Not on Hina (local library, signed out): a message, nothing started.
- **Module:** `roninarc.launch_game` is real. `ModuleContext.desktop` (optional) added to the contract copy. The proposal refuses with "Set its location in RoninArc first" (no path, no installed store program), "Open RoninArc once" (`desktop.ready()` false) or, with no `desktop` at all, "only from Hina on your own PC". "Start <title>". Confirm calls `desktop.open({ launch: gameId })` and says RoninArc was *asked*. No undo.
- **Desktop features in Hina mode:** the Hina window now has the preload. It may show only `/app/roninarc` (`will-navigate`, `will-redirect` and in-page route changes are turned back), and every IPC request is checked against Hina's address **and** the path `/app/roninarc` or below (`ipcGuards.isHinaAppUrl`; `/app/akiba`, `/`, `/app/roninarcs`, `..` tricks and look-alike addresses are refused, tests in `desktop-ipc-guards.spec.ts`). In the screens `host.thisPc`, `storeConnect` and `hinaLaunch` are on only when the desktop bridge is there; in a browser nothing changed.
- **Tried (unpacked build, throwaway Hina, made-up game, offline):** the entry is written with this build's path; the Hina window has the desktop bridge; a route change to `/app/akiba` is turned back; `RoninArc.exe --hina-launch=<id>` while running and as the first start both asked "Run this program?", launched the game, tracked it and logged "Launched"; on a PC without Hina the same request showed the message and started nothing.
- **Not tried:** a real game; Steam or Epic sign-in and the PC scan inside Hina (the screens are on, the backend side is the standalone one, not run against real stores); "launch <game>" typed to Hina with a yes (Hina's half, not run here); the installed Hina on this PC.
- **Still standalone-only:** cloud sync, the phone, the forced-update pop-up.

### Fix: launch dropped on a cold start after an unfinished session (2026-12-22, found by Hina)
Launch from Hina, quit RoninArc while the game runs, close the game, launch again from Hina: RoninArc saved the old session but the new game never started (a second try worked).
- **Cause:** the app keeps a closed game as "running" for a few checks (and after a restart, until the first ones). The launch path trusted that list and answered "That game is already running", so the request was dropped.
- **Fix:** before starting, the screen asks the app to look at the running programs now (`sessions:check-running`, `sessionWatch.releaseIfGone`). A game that is gone has its session ended at its last-seen time and the new start goes ahead; one that really runs, or was started a moment ago, still says "already running". The change is in the screens too, so it needs the rebuilt package.
- **Tried (unpacked app, throwaway Hina, probe program):** start from Hina, quit the app, close the game, start again from Hina with a cold start: the old session ended, a new one opened and the game ran. With the old package the same steps reproduced the bug (no start, old session saved by the normal check).

## RoninArc's own screens on Hina (2026-12-22, after 3.1.0)
Hina's request: "Open RoninArc" must give the application as it is on its own, with Hina only the backend (no Hina side bar or title).
- **What changed:** in Hina mode `desktop/main.js` opens the same window as the standalone app (the bundled `frontend/index.html`), not Hina's `/app/roninarc` page. `createHinaWindow` and the special `/app/roninarc` rules in the desktop bridge (`ipcGuards.isHinaAppUrl`) are gone: the window is RoninArc's own file again, so it has the ordinary trust.
- **Forwarder (`desktop/services/hinaProxy.js`):** a small server on `127.0.0.1` (random port). Every request goes on to `<hina>/m/roninarc<path>` with the Hina access token (`hinaMode.token()`, renewed from the saved sign-in 60 s before it ends, and once more after a 401, with the body repeated). Replies are passed through unbuffered (the assistant's streamed answer). Origin, Referer and cookies are dropped; only `/m/roninarc` can be reached. Safety: loopback only, the Host header must be `127.0.0.1:<port>`, and a new random secret at every start is the first part of every address (`/<secret>/game`); a request without it is refused before anything is sent on. The address with the secret goes to this window only (`--roninarc-backend-url`, read by the preload as `electronAPI.backendUrl`).
- **Screens:** `main.tsx` calls `configureHost({ ownServer: false, sync: false, hinaLaunch })` when `electronAPI.hinaScreen` is set. With `ownServer` off the app uses the host's sign-in (`HostedAuthProvider`) and has no login or sign-up routes; account, cloud sync and phone pages are hidden by the flags that already existed. The Hina plugin (`src/hina`, for a browser opened on Hina) is unchanged.
- **Launch:** `--hina-launch`, `apps/roninarc.json`, PC scan and store sign-in work as before. One fix found while testing: the "screen is ready to take a launch" flag was reset by any change of the page's hash; it is now reset only by a real page load (`did-start-navigation`, not same-document).
- **Tried (unpacked app, throwaway Hina, probe program):** the window is `file://.../frontend/index.html` with RoninArc's own Home, Library, Dashboard (no Hina shell); a game added in the window is in Hina's library; a request to the forwarder without the secret gets 403; a launch from Hina worked with the app open and from a cold start with an unfinished session. Tests: `e2e/tests/api/hina-proxy.spec.ts` (7).
- **Not tried:** comparing every screen with standalone side by side; the AI chat through the forwarder with a real model; Steam/Epic sign-in and PC scan against real stores in this mode; Hina going to sleep while the window is open (the forwarder answers 502 "Hina isn't answering"; it does not wake Hina); the forced-update pop-up.
- **Differences from standalone, on purpose:** no RoninArc sign-in, account menu (name, log out), cloud sync or phone link: the person is signed in to Hina.

### Top bar and the other differences on Hina (2026-12-22, after 3.1.1)
Hina's request: the top bar must look like standalone (avatar and name badge, not a gear), with the Hina person's name.
- The module reads the name from Hina (`AuthInfo.displayName`) and answers `GET /m/roninarc/me` with `{ Data: { name } }` (empty when Hina has none, as in development). `HostedAuthProvider` asks for it once; the top bar shows the avatar and the name, and the menu header shows the name. With no name it reads "Player", as for a standalone account with none. Theme and Settings stay; Edit name and Log out stay hidden (Hina owns the account). Needs the rebuilt package: the screens call `/me`.
- **What still differs from standalone, on purpose:** the menu has no email line, Edit name or Log out; Settings shows a short "Account" note instead of the Account, Security and Danger zone cards, and has no PostgreSQL license line (no database of its own); no RoninArc sign-in or sign-up pages, no cloud sync or phone link; no "add an email" prompt.
- **Same as standalone:** window, title, Home, Library, Dashboard, Settings (theme, game sources), assistant, search, launching, play tracking, PC scan and store sign-in flags, update pop-up code (not tried in this mode).
- Checked in the unpacked app against a throwaway Hina (made-up person "Hina Tester"): the bar shows the avatar "HT" and the name, the menu lists the name, Theme, Settings. Not compared pixel by pixel with a standalone run.

## Keys, name, log out and passwords on Hina (2026-12-22, 3.1.3)

The owner's decisions from Hina's guide `roninarc-accounts.md`. Needs a Hina built after 2026-12-22.

- **Keys (fixes "Couldn't reach the game database").** After signing in and at every start, `desktop/main.js` (`handKeysToHina`) sends
  the settings RoninArc's own server would get from `keygateBackendEnv()` to `PUT <hina>/hina/modules/roninarc/settings`
  (`hinaMode.putSettings`). 204 = applied and kept; 404 = an older Hina (carry on without); 400/403 are only logged as a number.
  The values are never logged. Every key sent is declared under `config` in `backend/hina.module.json` (a test checks this against
  `keygate.backendEnv`, because Hina refuses the whole request for one undeclared key). The module reads `ctx.config` when it uses
  it (`shared/config.ts` `get`), so a change applies at once with no restart. Offline mode sends nothing. The wait at start is at most 5 s.
- **Name.** The bar keeps the avatar and name badge. `GET /m/roninarc/me` answers the name chosen in RoninArc (kept in the module's
  `profile` table) and, until the person edits it, the Hina name. **Edit name** (`PATCH /m/roninarc/me`, 1 to 60 characters)
  changes it in RoninArc only, never in Hina.
- **Log out.** Menu item **Log out** (only in RoninArc's own window on Hina): `hinaMode.logOut()` posts the refresh token to
  `<hina>/hina/oauth/revoke`, forgets both tokens, then opens Hina's sign-in page. Closing that page leaves the app on Hina with a
  "You're signed out of Hina" screen and a **Sign in with Hina** button; it never switches to the local library (`choice` is not
  set). Signing in again hands over the keys again and reloads the window.
- **Passwords.** No change or forgot password in RoninArc on Hina; Settings says "To change or reset your password, open Hina." When
  Hina answers the renewal of the sign-in with a 4xx (it ended the sign-in, e.g. after a password change) the same signed-out screen
  is shown (`onSignedOut`, event `hina-signed-out`); Hina not answering is not a sign-out.
- **Store sync pop-up** (`roninarc-polish.md`): the "It runs in the background. Reload the page" pop-up is gone. When Hina answers a
  resync with `queued`, the screen polls the store's status every 2.5 s until its last sync time changes (at most 5 minutes) and
  then refreshes the library (`library.updated`). A message is shown only when the sync fails. Standalone also refreshes the library
  after a resync.
- **Tried (unpacked app, throwaway Hina, made-up person):** the keys reach a game database (a fake one saw `Bearer <key>`); the bar
  shows "HT Hina Tester", Edit name changed it to "Ronin" while Hina's own name stayed "Hina Tester"; Log out opened Hina's sign-in
  page and forgot the token; closing it showed the signed-out screen; signing in again showed the bar with "Ronin" and a new token.
  **Not tried:** the keys through the real key gateway (the test app ran offline), a real password change ending the sign-in, a
  queued resync with a real store, the screens in Hina's browser page.
