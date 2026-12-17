// Starts a throwaway PostgreSQL server for the test run (RoninArc Cloud's database), on its own port and a fresh data
// directory, so tests never touch a real database. Same pattern as start-mongod.mjs.
// Uses the embedded-postgres package; if it cannot run on this machine, falls back to Docker's postgres:17 image.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.E2E_PG_PORT || 54329);
const database = "roninarc_cloud_e2e";
// The PC backend's database when the suite runs it on Postgres too (E2E_PC_ENGINE=postgres); unused otherwise.
const pcDatabase = "roninarc_pc_e2e";
const dataDir = path.resolve(here, "../.tmp/pg");

rmSync(dataDir, { recursive: true, force: true });
mkdirSync(path.dirname(dataDir), { recursive: true });

let stopServer;
try {
  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  const server = new EmbeddedPostgres({
    databaseDir: dataDir,
    port,
    user: "postgres",
    password: "postgres",
    persistent: false,
    onLog: () => undefined,
    onError: (message) => console.error("[e2e] postgres:", message),
  });
  await server.initialise();
  if (process.platform === "win32") {
    // Not server.start(): postgres.exe refuses administrator rights (see backend/scripts/pg-ctl-server.mjs).
    const { startWithPgCtl, createDatabase } = await import("../../backend/scripts/pg-ctl-server.mjs");
    stopServer = await startWithPgCtl({ dataDir, port });
    await createDatabase(port, "postgres", database);
    await createDatabase(port, "postgres", pcDatabase);
  } else {
    await server.start();
    await server.createDatabase(database);
    await server.createDatabase(pcDatabase);
    stopServer = () => server.stop();
  }
} catch (error) {
  console.error(`[e2e] embedded-postgres did not start (${error?.message ?? error}); trying Docker's postgres:17`);
  const name = `roninarc-e2e-pg-${process.pid}`;
  const run = spawnSync("docker", ["run", "-d", "--rm", "--name", name, "-e", "POSTGRES_PASSWORD=postgres", "-e", `POSTGRES_DB=${database}`, "-p", `127.0.0.1:${port}:5432`, "postgres:17"], { encoding: "utf8" });
  if (run.status !== 0) {
    console.error(`[e2e] Could not start PostgreSQL either way: ${run.stderr}`);
    process.exit(1);
  }
  stopServer = async () => {
    spawn("docker", ["rm", "-f", name], { stdio: "ignore" });
  };
}

console.log(`[e2e] PostgreSQL ready on 127.0.0.1:${port}/${database}`);

let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  await Promise.resolve(stopServer?.()).catch(() => undefined);
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
process.on("exit", () => {
  if (!stopping) void stopServer?.();
});
// Stay alive until the test run stops us (embedded-postgres runs as a child process).
setInterval(() => undefined, 1 << 30);
