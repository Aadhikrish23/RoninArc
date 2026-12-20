# Issues found on 3.0.3

Collecting. Nothing is fixed yet; to be taken up after the Hina module work.

## 1. Scan PC games blocks on the Steam and Epic sync
- **Seen:** opening "Scan PC games" starts the store sync, and the folder scan waits until it finishes.
- **Wanted:** the button may trigger the sync, but it runs in the background and never holds up anything.
- **Cause:** `FindGamesDialog.tsx` disables the scan button and delays the automatic scan until the store step ends.
- **Fixed** (branch `fix/scan-and-ai-sync`): the sync runs in the background, the scan and buttons don't wait for it, closing the popup doesn't stop it, reopening doesn't start a second one. Verified only by automated UI tests with stand-in Steam/Epic answers; not tried in the packaged app with real accounts.

## 2. Scan doesn't show Elden Ring from `E:\games`
- **Seen:** `E:\games\ELDEN RING` is not in the scan results. Elden Ring is already in the library as finished, with no location set.
- **Wanted:** the scan sets the location on the existing entry.
- **Checked:** the folder scan itself finds it (`Game\eldenring.exe`). `FindGamesDialog.tsx` then drops every result whose title is already in the library, silently.
- **Fix direction:** for a matching game with no location, offer "set location" (status, hours and notes untouched). Same applies to any other owned game in the folders.
- **Not a bug:** `GTA`, `pop` and `tab os` in `E:\games` are empty folders.
- **Fixed** (branch `fix/scan-and-ai-sync`): owned games with no location are listed with **Set location**, which sets only the location. If the folder may be another version (a different database entry, or "Definitive Edition", "Remastered" and the like in the folder name), it is listed without the button. The program is not pre-approved: the first launch still asks. Verified only by automated UI tests with a stand-in scan; not tried on the real `E:\games`.

## Question: can the AI do the scan or the sync? (answered from the code, not tried live)
- **Epic sync:** yes, it has a tool for it.
- **Steam sync:** no. It replies that you should use Settings → Providers → Resync.
- **Folder scan:** no, there is no tool for it.

## 3. Ronin AI should sync Steam and scan folders (wanted)
- **Wanted:** asking in chat starts a Steam sync or a scan of the game folders (PC app only), like the Epic sync it already has.
- **Today:** Steam: it points to Settings → Providers → Resync. Folders: it has no tool.
- **Goes with:** 1 (run in the background) and 2 (set the location on owned games).
- **Fixed** (branch `fix/scan-and-ai-sync`): asking in chat syncs Steam (points to Settings when it isn't connected) and, in the PC app, opens the scan popup, which scans the chosen folders; on the web it says the PC app is needed. A Steam sync from chat updates what you own, like Settings does, but doesn't re-check what is installed on the PC. The wording is recognised without the model when the message asks for nothing else. Verified only by automated tests (no live AI provider, no real Steam account; a connected sync only with a stand-in).

## 4. Library filters feel complex and incomplete
- **Seen:** All Games has a status list plus "More filters" with only Source and Installed.
- **Wanted:** filtering that covers many more cases, designed as a mock first.
- **Design approved** from the mock, with one change: "Added" also takes a custom From/To range (either end may be left empty).
- **Design:** an always-visible bar (search, Filters button, sort) and saved views (All games, Ready to play, Backlog, Needs a location, Finished unrated, plus your own). The panel has Status, Source, On this PC (incl. "No location set"), Time played (never, under 5 h, 5 to 30 h, over 30 h), My rating (unrated, 1-6, 7-8, 9-10), Genre, Collection and Added (7 days, 30 days, this year, older, custom). Several choices per group, a count on each option, removable chips and Clear all.
- **Fixed** (branch `fix/scan-and-ai-sync`): built as above. The panel slides in from the side; "older" reads "Before this year"; choices are remembered per account in this browser, as are your own views. "On this PC" and the two views built on it are PC app only. "Backlog" means No status or Plan to Play; "No location set" means no program to start, so it includes store games you haven't installed. The mock was not available while building, so compare the look against it. Verified only by automated tests on test data; not tried in the packaged app or on a real library.
