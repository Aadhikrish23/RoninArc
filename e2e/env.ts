import os from "node:os";
import path from "node:path";

// Ports are deliberately unlike the dev ones (5000/5173/27017) and the packaged
// app's (27018), so a suite run can coexist with a running dev environment.
export const MONGO_PORT = Number(process.env.E2E_MONGO_PORT || 27119);
export const IGDB_PORT = Number(process.env.E2E_IGDB_PORT || 5099);
export const API_PORT = Number(process.env.E2E_API_PORT || 5055);
export const WEB_PORT = Number(process.env.E2E_WEB_PORT || 5181);
// RoninArc Cloud for the sync tests: the same backend in cloud mode, its own database.
export const CLOUD_PORT = Number(process.env.E2E_CLOUD_PORT || 5056);
export const RESEND_PORT = Number(process.env.E2E_RESEND_PORT || 5097);

export const API_URL = `http://localhost:${API_PORT}`;
export const WEB_URL = `http://localhost:${WEB_PORT}`;
export const MONGO_URL = `mongodb://127.0.0.1:${MONGO_PORT}`;
// E2E_CLOUD_URL points the sync specs at a cloud that is already running somewhere else (the Render rehearsal service of
// docs/cloud-cutover-runbook.md) instead of the suite's own: the PC backend then links to it too. Only the specs that need
// nothing but its public API fit (tests/api/sync.spec.ts "Sync with RoninArc Cloud", sync-deletes.spec.ts); the rest read its
// database or its mock email server.
/** The suite's own cloud (it is started either way). */
export const LOCAL_CLOUD_URL = `http://localhost:${CLOUD_PORT}`;
export const CLOUD_URL = (process.env.E2E_CLOUD_URL || "").replace(/\/+$/, "") || LOCAL_CLOUD_URL;
export const RESEND_URL = `http://127.0.0.1:${RESEND_PORT}`;
/** The cloud's per-user daily AI allowance in the suite (small, so the limit is testable). */
export const CLOUD_AI_LIMIT = 3;

export const SENTRY_PORT = Number(process.env.E2E_SENTRY_PORT || 5098);
export const SENTRY_URL = `http://127.0.0.1:${SENTRY_PORT}`;
// Sentry DSNs: <protocol>://<key>@<host>/<projectId>. Project 1 = backend, 2 = browser.
export const BACKEND_SENTRY_DSN = `http://e2ekey@127.0.0.1:${SENTRY_PORT}/1`;
export const BROWSER_SENTRY_DSN = `http://e2ekey@127.0.0.1:${SENTRY_PORT}/2`;

// Where the backend writes its JSON-lines logs during the suite (tests read them).
export const LOG_DIR = path.join(os.tmpdir(), "roninarc-e2e-logs");

// PostgreSQL. The cloud backend runs on a real server (embedded-postgres, started by servers/start-postgres.mjs);
// the PC backend runs on PGlite in a folder that is emptied before every run (servers/reset-dir.mjs).
export const PG_PORT = Number(process.env.E2E_PG_PORT || 54329);
export const CLOUD_DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${PG_PORT}/roninarc_cloud_e2e`;
export const PC_PGLITE_DIR = path.join(__dirname, ".tmp", "pc-pg");

// Which engine the PC backend runs on in the suite. Default: PGlite in a folder (fast). E2E_PC_ENGINE=postgres runs it on a
// real PostgreSQL server like the packaged app does: a second database on the suite's Postgres server (fresh every run).
export const PC_ENGINE: "pglite" | "postgres" = process.env.E2E_PC_ENGINE === "postgres" ? "postgres" : "pglite";
export const PC_DATABASE_NAME = "roninarc_pc_e2e";
export const PC_DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${PG_PORT}/${PC_DATABASE_NAME}`;
