// `npm run test:pg [files]`: runs the backend unit tests (all of them, or just the files given) against a real Postgres server instead of in-memory PGlite.
// Starts a throwaway embedded Postgres (fresh data folder under the OS temp dir, its own port), sets TEST_DATABASE_URL
// for the tests (each test file creates and drops its own databases there), and stops the server afterwards.
// Falls back to Docker Desktop's postgres:17 image if embedded-postgres cannot run here.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.TEST_PG_PORT || 54330);
const password = "postgres";
// TEST_DATABASE_URL already set (CI gives a Postgres service container): use that server as it is, start nothing. The tests create and
// drop their own databases on it, so it must be a throw-away server.
const external = process.env.TEST_DATABASE_URL || "";
const url = external || `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;

async function startEmbedded() {
  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "roninarc-test-pg-"));
  const server = new EmbeddedPostgres({
    databaseDir: dataDir,
    port,
    user: "postgres",
    password,
    persistent: false,
    onLog: () => undefined,
    onError: () => undefined,
  });
  await server.initialise();
  // On Windows not server.start(): postgres.exe refuses administrator rights (see pg-ctl-server.mjs).
  let stopServer;
  if (process.platform === "win32") {
    const { startWithPgCtl } = await import("./pg-ctl-server.mjs");
    stopServer = await startWithPgCtl({ dataDir, port });
  } else {
    await server.start();
    stopServer = () => server.stop().catch(() => undefined);
  }
  return async () => {
    await stopServer();
    rmSync(dataDir, { recursive: true, force: true });
  };
}

function startDocker() {
  const name = `roninarc-test-pg-${process.pid}`;
  const run = spawnSync("docker", ["run", "-d", "--rm", "--name", name, "-e", `POSTGRES_PASSWORD=${password}`, "-p", `127.0.0.1:${port}:5432`, "postgres:17"], { encoding: "utf8" });
  if (run.status !== 0) throw new Error(`docker could not start postgres:17: ${run.stderr}`);
  return async () => {
    spawnSync("docker", ["rm", "-f", name]);
  };
}

async function waitUntilReady() {
  const { default: pg } = await import("pg");
  const deadline = Date.now() + 60_000;
  for (;;) {
    const client = new pg.Client({ connectionString: url });
    try {
      await client.connect();
      await client.end();
      return;
    } catch (error) {
      await client.end().catch(() => undefined);
      if (Date.now() > deadline) throw error;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

let stop;
try {
  if (external) {
    stop = async () => undefined;
  } else {
    try {
      stop = await startEmbedded();
    } catch (error) {
      console.error(`[test:pg] embedded-postgres did not start (${error.message}); trying Docker's postgres:17`);
      stop = startDocker();
    }
  }
  await waitUntilReady();
  const code = await new Promise((resolve) => {
    const child = spawn(`npx tsx --test ${process.argv.slice(2).join(" ") || "test/*.test.ts"}`, { cwd: root, stdio: "inherit", shell: true, env: { ...process.env, TEST_DATABASE_URL: url } });
    child.on("exit", (c) => resolve(c ?? 1));
  });
  await stop();
  process.exit(code);
} catch (error) {
  console.error(error);
  await stop?.();
  process.exit(1);
}
