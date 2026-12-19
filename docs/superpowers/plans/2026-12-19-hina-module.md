# Plan: RoninArc Hina module (guide tasks 2, 3, 4, 5, 6, 7)

Spec: `docs/superpowers/specs/2026-12-19-hina-module-design.md` and `E:\Hina\docs\module-guides\roninarc.md` (guide wins on conflict).
Contract: `E:\Hina\docs\module-contract.md`, types `E:\Hina\packages\contract\src\index.ts`, example `E:\Hina\modules-dev\dummy\`,
finished reference `E:\Akiba-hina` (read only).

## Global constraints (every task)
- Branch `feat/hina-module`. Commit per step, by path. Never push, merge, rebase or amend. Commit message ends with
  `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Never commit `.playwright-mcp/`, `backend/scripts/diag-ids.mjs`,
  `brag-output-*`, `e2e/shots-*.cjs`, `mockups/`.
- **Never create, edit or delete anything under `E:\Hina`** (also not `E:\Hina\data`; do not run its `dev-db.ps1` or `pnpm install`).
  `E:\Akiba*` is read only.
- Standalone behaviour must not change. Backend: `npx tsc --noEmit` clean, `npm test` green (baseline 245 pass, 5 skipped).
  Frontend: `npx tsc -b` clean. e2e (`e2e/`, `npx playwright test --workers=4 --reporter=line`, about 15 min; rerun flakes alone) green.
- Module code never asks "am I inside Hina?": differences are injected by the entry point.
- Do not kill processes by name or port (the user runs apps on 5000, 27017, 27018 and many postgres.exe). Never touch `%APPDATA%\desktop`,
  `E:\RoninArc-backups`, `E:\RoninArc-gate-c`, the live cloud, `.env` contents, `desktop/release.json`, `desktop/keygate.json`.
- Scratch Postgres for Hina checks: your own cluster in the session scratchpad on 127.0.0.1:55432
  (`C:\Program Files\PostgreSQL\17\bin\initdb.exe -U hina_admin --auth=trust -E UTF8`, database `hina_test`), stopped with `pg_ctl -D <yours> stop` when done.
  Run the kit from a scratchpad cwd: `node E:\Hina\node_modules\tsx\dist\cli.mjs E:\Hina\packages\conformance\src\cli.ts E:\RoninArc\backend`
  (find the tsx path under `E:\Hina` if it differs).

## Tasks
1. **Seams, no behaviour change.** `shared/config.ts` (`get(key)`; standalone fills it from `process.env`; all module-reachable
   `process.env` reads go through it); injectable `db()`; `ProfileStore` (providers, display name) in front of the `users` table;
   `workspaceIdFor` resolvable from a per-request/job context; `syncHooks` seam for tombstones; `isUserId()` (24-hex or uuid).
2. **Module.** `backend/hina.module.json`, `hina.conformance.json`, `src/hina.ts`, `src/hina/`, `hina/migrations/` (forward-only SQL,
   uuid `user_id`/`workspace_id`, per-workspace indexes), router with module routes only, health, onShutdown, a parity test between
   standalone and Hina columns, a fake-`ctx` test. Kit: C1 to C16, C26 to C28.
3. **Tools and jobs.** The eight tools of guide task 5 with propose/confirm/undo and 3+ examples each; provider resync on `ctx.jobs`
   (per workspace, safe to run twice); PC scan stays outside the router. Kit: C17 to C25.
4. **Importer.** `src/hina/importLibrary.ts` + CLI: source = a standalone database (PC PGlite/Postgres or the cloud's Postgres URL),
   read only; target = the `roninarc` schema for one Hina user/workspace; one transaction; counts and checksums verified; refuses to
   run twice and refuses a non-empty target; keeps ids and `.exe` paths; `--dry-run`. Trigger-agnostic function (the launcher calls it
   later; no launcher, sign-in or UI now). Tests on PGlite/scratch data only.
5. **Frontend plugin.** `web` build to `backend/web/dist/plugin.js` + css: `nav`, `routes`, `createApiClient`, registered on
   `window.__hinaPlugins.roninarc`; every screen reused; links from `basePath`, API from `api.baseUrl` + `api.fetch`; React and router
   external (`HinaShared`); Chakra scoped under `#roninarc-root` without reset or global styles; desktop-only controls hidden; Home's
   three.js in the bundle. Standalone app unchanged.
6. **Verify and report.** Full checks, kit, `docs/hina-conformance.md`, Hina map node.
