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
3. **No desktop features in Hina mode:** no game launching, play tracking, PC scan or store sign-in. Hina's window is loaded without
   RoninArc's preload, because every module's page would get those calls. Trusting it needs a design (only the RoninArc screen, narrow calls).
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
