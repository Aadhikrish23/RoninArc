// Starts a test PostgreSQL server on Windows through `pg_ctl start`, for the e2e suite and `npm run test:pg`. postgres.exe
// refuses to run with administrator rights (the CI runner has them) and pg_ctl gives it a token without them, which
// embedded-postgres' own start() does not. The cluster is made by embedded-postgres' initialise() first (initdb drops the
// rights itself). Uses the same functions as the desktop app (desktop/services/postgres.js).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { pgCtlStart, watchServer, postmasterInfo } = require("../../desktop/services/postgres.js");

/** Resolves to a stop() function. A failed start throws with what pg_ctl and the server's log said. */
export async function startWithPgCtl({ dataDir, port }) {
  const { pg_ctl: pgCtl } = await import("@embedded-postgres/windows-x64");
  const logFile = `${dataDir}.log`;
  rmSync(logFile, { force: true });
  const { result } = pgCtlStart({ pgCtl, dataDir, logFile, args: ["-p", String(port)] });
  const { code, output } = await result;
  const server = postmasterInfo(dataDir);
  if (code !== 0 || !server) {
    const log = existsSync(logFile) ? readFileSync(logFile, "utf8") : "(no log file)";
    throw new Error(`pg_ctl start failed (exit ${code}):\n${output}\n--- ${logFile} ---\n${log}`);
  }
  // The test runner ends this process by killing its tree, which does not reach the server: the watcher stops it.
  watchServer({ pid: server.pid, pgCtl, dataDir });
  return () => {
    spawnSync(pgCtl, ["stop", "-D", dataDir, "-m", "fast", "-w", "-t", "15"], { windowsHide: true });
  };
}

/** CREATE DATABASE on that server. */
export async function createDatabase(port, password, name) {
  const { default: pg } = await import("pg");
  const client = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password, database: "postgres" });
  await client.connect();
  try {
    await client.query(`CREATE DATABASE ${client.escapeIdentifier(name)}`);
  } finally {
    await client.end();
  }
}
