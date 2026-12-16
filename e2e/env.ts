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
// Two more PC backends for tests/api/sync-clock-skew.spec.ts: one whose clock runs 10 s behind the cloud's, one 10 s ahead
// (RONINARC_TEST_CLOCK_OFFSET_MS, honoured only outside the packaged app and the cloud).
export const PC_BEHIND_PORT = Number(process.env.E2E_PC_BEHIND_PORT || 5057);
export const PC_AHEAD_PORT = Number(process.env.E2E_PC_AHEAD_PORT || 5058);
export const SKEW_MS = 10_000;

export const API_URL = `http://localhost:${API_PORT}`;
export const PC_BEHIND_URL = `http://localhost:${PC_BEHIND_PORT}`;
export const PC_AHEAD_URL = `http://localhost:${PC_AHEAD_PORT}`;
export const WEB_URL = `http://localhost:${WEB_PORT}`;
export const MONGO_URL = `mongodb://127.0.0.1:${MONGO_PORT}`;
// E2E_CLOUD_URL points the sync specs at a cloud that is already running somewhere else (the Render rehearsal service of
// docs/cloud-cutover-runbook.md) instead of the suite's own: the PC backend then links to it too. Only the specs that need
// nothing but its public API fit (tests/api/sync.spec.ts "Sync with RoninArc Cloud", sync-deletes.spec.ts); the rest read its
// database or its mock email server.
/** The suite's own cloud (it is started either way). */
export const LOCAL_CLOUD_URL = `http://localhost:${CLOUD_PORT}`;
/** The live RoninArc Cloud: the suite makes throw-away accounts and writes data, so it must never be pointed here. */
export const LIVE_CLOUD_HOST = "roninarc-cloud.onrender.com";
/** Hosts E2E_CLOUD_URL may name without any further say-so: this PC, and the rehearsal service of docs/cloud-cutover-runbook.md. */
export const ALLOWED_CLOUD_HOSTS = ["localhost", "127.0.0.1", "[::1]", "roninarc-cloud-rehearsal.onrender.com"];

/**
 * Checks E2E_CLOUD_URL before anything starts. The live cloud host is refused always; any other host that is not in
 * ALLOWED_CLOUD_HOSTS only with E2E_ALLOW_REMOTE_CLOUD=1 (your own throw-away service). Returns the URL without a trailing slash,
 * or LOCAL_CLOUD_URL when none is set. Throws a plain message on a refusal (the suite then does not start at all).
 */
export function checkedCloudUrl(raw: string | undefined, allowRemote: string | undefined, local: string = LOCAL_CLOUD_URL): string {
  const value = (raw || "").trim().replace(/\/+$/, "");
  if (!value) return local;
  let host: string;
  try {
    host = new URL(value).hostname.toLowerCase();
  } catch {
    throw new Error(`E2E_CLOUD_URL is not a valid URL (expected something like https://roninarc-cloud-rehearsal.onrender.com). Nothing was started.`);
  }
  const bare = host.replace(/\.$/, "");
  if (bare === LIVE_CLOUD_HOST || bare.endsWith(`.${LIVE_CLOUD_HOST}`)) {
    throw new Error(`E2E_CLOUD_URL names the LIVE RoninArc Cloud (${LIVE_CLOUD_HOST}). The e2e suite creates test accounts and data, so it never runs against it. Use the rehearsal service or leave E2E_CLOUD_URL unset. Nothing was started.`);
  }
  if (!ALLOWED_CLOUD_HOSTS.includes(bare) && allowRemote !== "1") {
    throw new Error(`E2E_CLOUD_URL names ${bare}, which is not an allowed test cloud (allowed: ${ALLOWED_CLOUD_HOSTS.join(", ")}). If it really is your own throw-away service, also set E2E_ALLOW_REMOTE_CLOUD=1. Nothing was started.`);
  }
  return value;
}
export const CLOUD_URL = checkedCloudUrl(process.env.E2E_CLOUD_URL, process.env.E2E_ALLOW_REMOTE_CLOUD);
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
export const PC_BEHIND_PGLITE_DIR = path.join(__dirname, ".tmp", "pc-behind-pg");
export const PC_AHEAD_PGLITE_DIR = path.join(__dirname, ".tmp", "pc-ahead-pg");

// Which engine the PC backend runs on in the suite. Default: PGlite in a folder (fast). E2E_PC_ENGINE=postgres runs it on a
// real PostgreSQL server like the packaged app does: a second database on the suite's Postgres server (fresh every run).
export const PC_ENGINE: "pglite" | "postgres" = process.env.E2E_PC_ENGINE === "postgres" ? "postgres" : "pglite";
export const PC_DATABASE_NAME = "roninarc_pc_e2e";
export const PC_DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${PG_PORT}/${PC_DATABASE_NAME}`;
