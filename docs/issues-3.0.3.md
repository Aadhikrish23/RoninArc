# Issues found on 3.0.3

Collecting. Nothing is fixed yet; to be taken up after the Hina module work.

## 1. Scan PC games blocks on the Steam and Epic sync
- **Seen:** opening "Scan PC games" starts the store sync, and the folder scan waits until it finishes.
- **Wanted:** the button may trigger the sync, but it runs in the background and never holds up anything.
- **Cause:** `FindGamesDialog.tsx` disables the scan button and delays the automatic scan until the store step ends.

## 2. Scan doesn't show Elden Ring from `E:\games`
- **Seen:** `E:\games\ELDEN RING` is not in the scan results. Elden Ring is already in the library as finished, with no location set.
- **Wanted:** the scan sets the location on the existing entry.
- **Checked:** the folder scan itself finds it (`Game\eldenring.exe`). `FindGamesDialog.tsx` then drops every result whose title is already in the library, silently.
- **Fix direction:** for a matching game with no location, offer "set location" (status, hours and notes untouched). Same applies to any other owned game in the folders.
- **Not a bug:** `GTA`, `pop` and `tab os` in `E:\games` are empty folders.

## Question: can the AI do the scan or the sync? (answered from the code, not tried live)
- **Epic sync:** yes, it has a tool for it.
- **Steam sync:** no. It replies that you should use Settings → Providers → Resync.
- **Folder scan:** no, there is no tool for it.

## 3. Ronin AI should sync Steam and scan folders (wanted)
- **Wanted:** asking in chat starts a Steam sync or a scan of the game folders (PC app only), like the Epic sync it already has.
- **Today:** Steam: it points to Settings → Providers → Resync. Folders: it has no tool.
- **Goes with:** 1 (run in the background) and 2 (set the location on owned games).
