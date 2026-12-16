import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, expect } from "@playwright/test";

// A database that cannot start (3.0.0's first installer: initdb could not load a DLL) must leave the PC ready for the next
// start, send a report that says why, and tell the person in plain words that the library was not changed.
/* eslint-disable @typescript-eslint/no-require-imports */
const desktop = path.resolve(__dirname, "../../../desktop");
const fetchPostgres = require(path.join(desktop, "scripts", "fetch-postgres.js"));
const postgres = require(path.join(desktop, "services", "postgres.js"));
const mongoImport = require(path.join(desktop, "services", "mongoImport.js"));
const { buildEvent } = require(path.join(desktop, "services", "crashReporter.js"));
/* eslint-enable @typescript-eslint/no-require-imports */
const startupFailure = () => require(path.join(desktop, "services", "startupFailure.js")); // eslint-disable-line @typescript-eslint/no-require-imports

test.setTimeout(180_000);
test.describe.configure({ mode: "serial" });

const windowsDir = process.env.SystemRoot || "C:\\Windows";
const realPath = process.env.PATH;
let base: string;
test.beforeAll(() => {
  process.env.PATH = `${path.join(windowsDir, "System32")};${windowsDir}`; // a clean PC's, so a missing DLL is really missing
  base = fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-startfail-"));
});
test.afterAll(() => {
  process.env.PATH = realPath;
  postgres.stopPostgres();
  fs.rmSync(base, { recursive: true, force: true });
});

test("a failed initdb leaves nothing half-made: the next start makes the database and the old library is still to be imported @negative", async () => {
  const good = path.join(base, "postgres-bin");
  fetchPostgres.trimPostgres({ destDir: good });
  const broken = path.join(base, "postgres-bin-broken"); // the real failure: a DLL initdb needs is not there
  fs.cpSync(good, broken, { recursive: true });
  fs.rmSync(path.join(broken, "bin", "libiconv-2.dll"));

  const userData = path.join(base, "userData");
  const oldDir = path.join(userData, "mongodb-data");
  fs.mkdirSync(oldDir, { recursive: true });
  fs.writeFileSync(path.join(oldDir, "WiredTiger"), "the old library");
  const dataDir = path.join(userData, "pgdata");

  const error: any = await postgres.startPostgres({ dataDir, binDir: broken }).then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).not.toBeNull();
  expect(error.exitCode).toBe(0xc0000135);
  expect(error.message).toContain("initdb failed (exit 3221225781)");
  expect(error.message).toContain("it printed nothing");
  expect(fs.existsSync(dataDir)).toBe(false);
  expect(fs.existsSync(path.join(userData, "pg-password"))).toBe(false);
  expect(fs.readFileSync(path.join(oldDir, "WiredTiger"), "utf8")).toBe("the old library");
  expect(mongoImport.needsImport(userData)).toBe(true);

  const handle = await postgres.startPostgres({ dataDir, binDir: good });
  expect(handle.created).toBe(true);
  expect(handle.stop().graceful).toBe(true);
  expect(mongoImport.needsImport(userData)).toBe(true); // no flag yet: main.js runs the import on this start
  expect(fs.readdirSync(oldDir)).toEqual(["WiredTiger"]);
});

test("the report of a failed start carries initdb's exit code and output, scrubbed @positive", () => {
  const error = Object.assign(new Error("initdb failed (exit 1):\ninitdb: error: could not access C:\\Users\\jane\\AppData"), {
    exitCode: 1,
    output: `${"x\n".repeat(5000)}initdb: error: could not access C:\\Users\\jane\\AppData`,
  });
  const report = startupFailure().startupFailureReport({ error, version: "3.0.0" });
  expect(report).toMatchObject({ where: "startup.failed", level: "fatal", tags: { app_version: "3.0.0", initdb_exit: "1" } });
  const event = buildEvent({ ...report, release: "roninarc@3.0.0", environment: "desktop" });
  expect(event.tags).toMatchObject({ where: "startup.failed", initdb_exit: "1" });
  expect(event.extra.initdbExitCode).toBe(1);
  expect(event.extra.initdbOutput).toContain("could not access"); // the END of a long output, which is where the error is
  expect(JSON.stringify(event)).not.toContain("jane");
  // a failure that is not initdb's has no exit code tag
  expect(startupFailure().startupFailureReport({ error: new Error("The backend stopped"), version: "3.0.0" }).tags).toEqual({ app_version: "3.0.0" });
});

test("the dialog says in plain words what to do, that the library was not changed, and never an empty reason @positive", () => {
  const { startupFailureText } = startupFailure();
  const missing = startupFailureText(Object.assign(new Error("initdb failed (exit 3221225781):\nit printed nothing"), { exitCode: 3221225781 }), "C:\\x\\startup.log");
  expect(missing).toContain("A file RoninArc needs is missing. Install the latest RoninArc again.");
  expect(missing).toContain("Your library was not changed.");
  expect(missing).toContain("initdb failed (exit 3221225781)");
  expect(missing).not.toMatch(/:\s*\n/);
  expect(missing).toContain("C:\\x\\startup.log");
  const other = startupFailureText(new Error("The backend stopped while starting (exit code 1)."), "log");
  expect(other).toContain("Restart your PC and try again.");
  expect(other).toContain("Your library was not changed.");
  expect(startupFailureText(undefined, "log")).toContain("Your library was not changed.");

  const main = fs.readFileSync(path.join(desktop, "main.js"), "utf8");
  expect(main).toContain("startupFailureReport({ error: err, version: app.getVersion() })");
  expect(main).toContain("startupFailureText(err, DEBUG_LOG_PATH)");
  expect(main.indexOf("await settleReports()")).toBeLessThan(main.indexOf("startupFailureText(err, DEBUG_LOG_PATH)"));
});
