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
- **State:** clickable mock shown in chat; waiting for the owner's yes before any build.
