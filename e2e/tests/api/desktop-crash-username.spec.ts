import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, expect } from "@playwright/test";

// initdb prints `... will be owned by user "<name>".`, and its output goes into the report of a failed start. The Windows
// user name (and the profile folder's, which can differ and can hold spaces) must not leave the PC in any field.
/* eslint-disable @typescript-eslint/no-require-imports */
const nodeOs = require("node:os");
const desktop = path.resolve(__dirname, "../../../desktop");
const fetchPostgres = require(path.join(desktop, "scripts", "fetch-postgres.js"));
const postgres = require(path.join(desktop, "services", "postgres.js"));
const { startupFailureReport } = require(path.join(desktop, "services", "startupFailure.js"));
const { buildEvent, createCrashReporter, scrub } = require(path.join(desktop, "services", "crashReporter.js"));
/* eslint-enable @typescript-eslint/no-require-imports */

test.setTimeout(180_000);
test.describe.configure({ mode: "serial" });

const realUserInfo = nodeOs.userInfo;
const realHomedir = nodeOs.homedir;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wholeWord = (name: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(name)}(?![\\p{L}\\p{N}])`, "iu");
const me: string = os.userInfo().username;
const profile = path.basename(os.homedir());

/** Makes the reporter believe it runs for this Windows account. */
function pretend(username: string, folder: string) {
  nodeOs.userInfo = () => ({ ...realUserInfo(), username });
  nodeOs.homedir = () => `C:\\Users\\${folder}`;
}

let base: string;
/** What a real initdb.exe printed before failing (a share file it needs late is missing). */
let initdbError: Error & { output: string; exitCode: number };

test.beforeAll(async () => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-crashname-"));
  const binDir = path.join(base, "postgres-bin");
  fetchPostgres.trimPostgres({ destDir: binDir });
  fs.rmSync(path.join(binDir, "share", "system_views.sql"));
  initdbError = await postgres.ensureCluster(path.join(base, "userData", "pgdata"), { binDir }).then(
    () => {
      throw new Error("initdb was meant to fail");
    },
    (e: any) => e,
  );
});
test.afterEach(() => {
  nodeOs.userInfo = realUserInfo;
  nodeOs.homedir = realHomedir;
});
test.afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

const eventFor = (error: unknown) => buildEvent({ ...startupFailureReport({ error, version: "3.0.0" }), release: "roninarc@3.0.0", environment: "desktop" });
/** Every string anywhere in the event. */
const strings = (value: unknown): string[] => (typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(strings) : []);

test("real initdb output: the current user's name is in no field of the report @negative", () => {
  expect(initdbError.output).toContain(`owned by user "${me}"`); // the leak's source is really there
  const all = strings(eventFor(initdbError));
  expect(all.join("\n")).toContain("owned by user");
  for (const name of [me, profile]) expect(all.filter((s) => wholeWord(name).test(s))).toEqual([]);
});

test("a name with spaces goes, whole, from the owner line, from paths and from every field @negative", () => {
  pretend("John Q Smith", "Johnny Smith");
  const output = initdbError.output.split(`"${me}"`).join('"John Q Smith"') + "\ncould not open C:\\Users\\Johnny Smith\\AppData and D:/Profiles/JOHNNY SMITH/x for john q smith";
  const error = Object.assign(new Error(`initdb failed (exit 1):\n${output}`), { exitCode: 1, output });
  const event = buildEvent({ error, where: "startup.failed", tags: { who: "John Q Smith" }, extra: { list: ["Johnny Smith_backup"], nested: { line: output.slice(-500) } }, release: "r", environment: "e" });
  const all = strings(event).concat(strings(eventFor(error))).join("\n");
  expect(all).not.toMatch(/John|Smith/i);
  expect(all).toContain("C:\\Users\\<user>\\AppData");
});

test("someone else's name on the owner line goes too, and short names do not mangle words @negative", () => {
  pretend("al", "al");
  expect(scrub('will be owned by user "Jane Doe".')).toBe('will be owned by user "<user>".');
  expect(scrub("al could not allocate a local value")).toBe("<user> could not allocate a local value");
});

test("the start of a cut initdb output cannot keep the tail of a name @negative", () => {
  const output = `${"first line\n".repeat(10)}C:\\Users\\John Smith\\AppData${" x".repeat(890)}\nlast line`;
  const error = Object.assign(new Error("initdb failed (exit 1)"), { exitCode: 1, output });
  const tail: string = startupFailureReport({ error, version: "3.0.0" }).extra.initdbOutput;
  expect(tail).not.toMatch(/Smith|AppData/); // the partial first line is left out
  expect(tail.endsWith("last line")).toBe(true);
});

test("a report queued by an earlier build is scrubbed before it is sent @negative", async () => {
  const userDataDir = path.join(base, "queued");
  fs.mkdirSync(path.join(userDataDir, "crash-queue"), { recursive: true });
  fs.writeFileSync(path.join(userDataDir, "crash-queue", "1-old.json"), JSON.stringify({ event_id: "a".repeat(32), message: `owned by user "${me}"`, extra: { initdbOutput: `hello ${me}.` } }));
  const sent: string[] = [];
  const reporter = createCrashReporter({ dsn: "https://k@o1.ingest.sentry.io/1", userDataDir, release: "x", sender: async (_u: string, _k: string, body: string) => (sent.push(body), true) }); // a stub: nothing is sent
  expect(await reporter.flushQueue()).toBe(1);
  const event = JSON.parse(sent[0].split("\n")[2]);
  expect(strings(event).filter((s) => wholeWord(me).test(s))).toEqual([]);
});
