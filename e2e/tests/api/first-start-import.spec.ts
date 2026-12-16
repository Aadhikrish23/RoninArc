import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test, expect } from "@playwright/test";
import { MONGO_URL } from "../../env";

// First start of 3.0.0 on a PC: the library in the old MongoDB moves into Postgres once (backend/src/server.ts importOldLibrary,
// started from desktop/main.js). Here the PC backend runs as the packaged app runs it, against the suite's mongod, which holds the
// importer's synthetic fixture (backend/test/fixtures/mongo-dump: nothing real). The Gate C rehearsal on real data is separate.
const root = path.resolve(__dirname, "../../..");
const backendRequire = createRequire(path.join(root, "backend", "package.json"));
const desktopRequire = createRequire(path.join(root, "desktop", "package.json"));
const { MongoClient } = backendRequire("mongodb");
const { EJSON } = backendRequire("bson");
const FIXTURE = path.join(root, "backend", "test", "fixtures", "mongo-dump");
const PASSWORD = "Fixture-pass-77";
const OWNER = "fixture.owner@example.test";

test.setTimeout(120_000);
test.describe.configure({ mode: "serial" });

const cleanups: Array<() => void> = [];
test.afterAll(() => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    try {
      cleanup();
    } catch {
      // best effort
    }
  }
});

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** A database of its own on the suite's mongod, filled from the fixture. Returns its name. */
async function seedMongo(): Promise<string> {
  const dbName = `first_start_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const client = new MongoClient(MONGO_URL);
  await client.connect();
  try {
    for (const file of fs.readdirSync(FIXTURE).filter((name) => name.endsWith(".ejson"))) {
      const docs = EJSON.parse(fs.readFileSync(path.join(FIXTURE, file), "utf8"));
      if (docs.length) await client.db(dbName).collection(file.replace(/\.ejson$/, "")).insertMany(docs);
    }
  } finally {
    await client.close();
  }
  cleanups.push(() => void new MongoClient(MONGO_URL).connect().then((c: any) => c.db(dbName).dropDatabase().finally(() => c.close())).catch(() => undefined));
  return dbName;
}

interface Run {
  child: ChildProcess;
  port: number;
  output: () => string;
  exited: Promise<number | null>;
  stop: () => Promise<void>;
}

/** The PC backend on a PGlite folder (the packaged app uses a Postgres server; same code path for the import), like main.js starts it. */
async function startBackend(pgDir: string, extra: Record<string, string>): Promise<Run> {
  const port = await freePort();
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-firststart-logs-"));
  cleanups.push(() => fs.rmSync(logDir, { recursive: true, force: true }));
  let text = "";
  const child = spawn(process.execPath, [path.join(root, "backend", "dist", "server.js")], {
    cwd: logDir, // no .env is read from here
    env: {
      ...process.env,
      PORT: String(port),
      PGLITE_DIR: pgDir,
      DATABASE_URL: "",
      JWT_SECRET: "roninarc-first-start-secret",
      LOG_DIR: logDir,
      NODE_ENV: "production",
      ELECTRON_EMBEDDED: "1",
      RONINARC_OFFLINE: "1", // the fixture's sync link must not be tried
      CLOUD_API_URL: "",
      SENTRY_DSN: "",
      ...extra,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk) => (text += chunk));
  child.stderr?.on("data", (chunk) => (text += chunk));
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  const run: Run = {
    child,
    port,
    output: () => text,
    exited,
    stop: async () => {
      if (child.exitCode === null) child.kill();
      await exited;
    },
  };
  cleanups.push(() => child.kill());
  return run;
}

async function waitUp(run: Run) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (run.child.exitCode !== null) throw new Error(`the backend exited with ${run.child.exitCode}:\n${run.output()}`);
    if (run.output().includes("Server is up and running")) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`the backend did not come up:\n${run.output()}`);
}

async function signIn(run: Run, email = OWNER, password = PASSWORD) {
  const res = await fetch(`http://127.0.0.1:${run.port}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
}

async function games(run: Run) {
  const { status, body } = await signIn(run);
  expect(status).toBe(200);
  const res = await fetch(`http://127.0.0.1:${run.port}/game`, { headers: { Authorization: `Bearer ${body.Data.accessToken}` } });
  expect(res.status).toBe(200);
  return ((await res.json()) as any).Data as Array<{ _id: string; title: string; igdbId: number; exePath: string }>;
}

const fixtureOwnerGames = () => (EJSON.parse(fs.readFileSync(path.join(FIXTURE, "gamelibraries.ejson"), "utf8")) as any[]).filter((g) => g.userId.toHexString() === "0000000000000000000000a1");

test.describe("first start of 3.0.0: the old library moves to Postgres", () => {
  test("serves the old games after the move, and a second start does not import again @positive", async () => {
    const dbName = await seedMongo();
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-firststart-pg-"));
    cleanups.push(() => fs.rmSync(pgDir, { recursive: true, force: true }));
    const importEnv = { MONGO_IMPORT_URI: MONGO_URL, MONGO_IMPORT_DB: dbName };
    const expected = fixtureOwnerGames();
    expect(expected.length).toBeGreaterThan(0);

    const first = await startBackend(pgDir, importEnv);
    await waitUp(first);
    // The lines main.js watches for, in the order it needs them.
    const out1 = first.output();
    expect(out1).toMatch(/import started/);
    expect(out1).toMatch(/import report/);
    expect(out1.indexOf("import started")).toBeLessThan(out1.indexOf("import done"));
    expect(out1.indexOf("import done")).toBeLessThan(out1.indexOf("Server is up and running"));
    const afterFirst = await games(first);
    expect(afterFirst.map((g) => g.title).sort()).toEqual(expected.map((g) => g.title).sort());
    // exePath and the duplicate igdbId both survived
    expect(afterFirst.map((g) => g.exePath).filter(Boolean)).toEqual(expected.map((g) => g.exePath).filter(Boolean));
    await first.stop();

    // Same folder, same environment (the old database is still there): nothing is read from it, nothing is added.
    const second = await startBackend(pgDir, importEnv);
    await waitUp(second);
    expect(second.output()).toMatch(/import skipped/);
    expect(second.output()).not.toMatch(/import (started|done)/);
    const afterSecond = await games(second);
    expect(afterSecond.map((g) => g._id).sort()).toEqual(afterFirst.map((g) => g._id).sort());
    await second.stop();
  });

  test("an unreachable old database fails with exit 1, never prints the password, and leaves Postgres empty for a clean retry @negative", async () => {
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-firststart-pg-"));
    cleanups.push(() => fs.rmSync(pgDir, { recursive: true, force: true }));
    const dead = await freePort();
    const secret = "pw-that-must-not-leak-9f3a";
    const failing = await startBackend(pgDir, { MONGO_IMPORT_URI: `mongodb://owner:${secret}@127.0.0.1:${dead}`, MONGO_IMPORT_DB: "RoninArc" });
    expect(await failing.exited).toBe(1);
    const out = failing.output();
    expect(out).toMatch(/import started/);
    expect(out).toMatch(/import failed/);
    expect(out).not.toMatch(/import done/);
    expect(out).not.toContain(secret);

    // The retry (here: with the old database reachable) starts from nothing and succeeds.
    const dbName = await seedMongo();
    const retry = await startBackend(pgDir, { MONGO_IMPORT_URI: MONGO_URL, MONGO_IMPORT_DB: dbName });
    await waitUp(retry);
    expect(retry.output()).toMatch(/import done/);
    expect((await games(retry)).length).toBe(fixtureOwnerGames().length);
    await retry.stop();
  });

  test("without MONGO_IMPORT_URI the backend does not look for an old database @positive", async () => {
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-firststart-pg-"));
    cleanups.push(() => fs.rmSync(pgDir, { recursive: true, force: true }));
    const run = await startBackend(pgDir, {});
    await waitUp(run);
    expect(run.output()).not.toMatch(/import (started|done|skipped|failed)/);
    expect((await signIn(run)).status).toBe(401);
    await run.stop();
  });
});

test.describe("desktop helpers for the move (services/mongoImport.js)", () => {
  const mongoImport = desktopRequire("./services/mongoImport.js");
  const tmp = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-userdata-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
  };

  test("an import is needed only with an old folder and no flag @positive", () => {
    const userData = tmp();
    expect(mongoImport.needsImport(userData)).toBe(false); // a fresh install: nothing to move
    fs.mkdirSync(path.join(userData, "mongodb-data"));
    expect(mongoImport.needsImport(userData)).toBe(true);
    fs.mkdirSync(path.join(userData, "pgdata"));
    expect(mongoImport.needsImport(userData)).toBe(true);
    mongoImport.markImported(userData, "imported");
    expect(fs.existsSync(path.join(userData, "pgdata", ".imported"))).toBe(true);
    expect(mongoImport.needsImport(userData)).toBe(false);
  });

  test("the old folder is copied for mongod and never changed; mongod.lock is left out @negative", async () => {
    const userData = tmp();
    const old = path.join(userData, "mongodb-data");
    fs.mkdirSync(path.join(old, "journal"), { recursive: true });
    fs.writeFileSync(path.join(old, "WiredTiger"), "wt");
    fs.writeFileSync(path.join(old, "mongod.lock"), "1234");
    fs.writeFileSync(path.join(old, "journal", "WiredTigerLog.0000000001"), "log");
    const before = fs.readdirSync(old, { recursive: true } as any).sort().map((name) => [name, fs.statSync(path.join(old, name as string)).mtimeMs]);

    const copy = await mongoImport.copyOldFolder(userData);
    expect(copy).toBe(path.join(userData, "mongo-import-copy"));
    expect(fs.readFileSync(path.join(copy, "journal", "WiredTigerLog.0000000001"), "utf8")).toBe("log");
    expect(fs.existsSync(path.join(copy, "mongod.lock"))).toBe(false);
    // what mongod does to its folder on start happens to the copy
    fs.writeFileSync(path.join(copy, "WiredTiger"), "changed by mongod");
    mongoImport.removeCopy(userData);
    expect(fs.existsSync(copy)).toBe(false);
    expect(fs.readFileSync(path.join(old, "WiredTiger"), "utf8")).toBe("wt");
    expect(fs.readdirSync(old, { recursive: true } as any).sort().map((name) => [name, fs.statSync(path.join(old, name as string)).mtimeMs])).toEqual(before);
  });

  test("a junction at mongodb-data (and junctions inside it) gives a real, independent copy; the original is never written to or removed @negative", async () => {
    const userData = tmp();
    // The "owner's" folder lives elsewhere (scratch, nothing real); mongodb-data is a junction to it, and one subfolder is a junction too.
    const target = fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-junction-target-"));
    const inner = fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-junction-inner-"));
    cleanups.push(() => fs.rmSync(target, { recursive: true, force: true }));
    cleanups.push(() => fs.rmSync(inner, { recursive: true, force: true }));
    fs.mkdirSync(path.join(target, "journal"));
    fs.writeFileSync(path.join(target, "WiredTiger"), "wt");
    fs.writeFileSync(path.join(target, "mongod.lock"), "1234");
    fs.writeFileSync(path.join(target, "journal", "WiredTigerLog.0000000001"), "log");
    fs.writeFileSync(path.join(inner, "collection-1.wt"), "inner data");
    fs.symlinkSync(inner, path.join(target, "linked-part"), "junction");
    fs.symlinkSync(target, path.join(userData, "mongodb-data"), "junction");
    expect(mongoImport.needsImport(userData)).toBe(true);
    const manifest = (dir: string) =>
      (fs.readdirSync(dir, { recursive: true }) as string[])
        .map((name) => [name, fs.statSync(path.join(dir, name)).isDirectory() ? "dir" : crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, name))).digest("hex")])
        .sort();
    const targetBefore = manifest(target);
    const innerBefore = manifest(inner);

    // a stale link left where the copy goes (a quit during an earlier import could leave anything): it must be replaced, never followed
    fs.symlinkSync(target, path.join(userData, "mongo-import-copy"), "junction");
    const copy = await mongoImport.copyOldFolder(userData);

    expect(fs.lstatSync(copy).isSymbolicLink()).toBe(false);
    expect(fs.lstatSync(copy).isDirectory()).toBe(true);
    for (const name of fs.readdirSync(copy, { recursive: true }) as string[]) expect(fs.lstatSync(path.join(copy, name)).isSymbolicLink(), name).toBe(false);
    expect(fs.realpathSync(copy).toLowerCase().startsWith(fs.realpathSync(target).toLowerCase())).toBe(false);
    expect(fs.readFileSync(path.join(copy, "WiredTiger"), "utf8")).toBe("wt");
    expect(fs.readFileSync(path.join(copy, "journal", "WiredTigerLog.0000000001"), "utf8")).toBe("log");
    expect(fs.readFileSync(path.join(copy, "linked-part", "collection-1.wt"), "utf8")).toBe("inner data"); // the inner junction was followed into real files
    expect(fs.existsSync(path.join(copy, "mongod.lock"))).toBe(false);

    // what mongod does to its folder (writes, replays a journal) happens to the copy only
    fs.writeFileSync(path.join(copy, "WiredTiger"), "changed by mongod");
    fs.writeFileSync(path.join(copy, "linked-part", "collection-1.wt"), "changed by mongod");
    fs.writeFileSync(path.join(copy, "new-file"), "x");
    expect(manifest(target)).toEqual(targetBefore);
    expect(manifest(inner)).toEqual(innerBefore);

    mongoImport.removeCopy(userData);
    expect(fs.existsSync(copy)).toBe(false);
    expect(manifest(target)).toEqual(targetBefore);
    expect(manifest(inner)).toEqual(innerBefore);
    expect(fs.existsSync(path.join(userData, "mongodb-data"))).toBe(true); // the junction itself is untouched too

    // removing a copy that is itself a link (or holds one) removes the link, never what it points at
    fs.symlinkSync(target, path.join(userData, "mongo-import-copy"), "junction");
    mongoImport.removeCopy(userData);
    expect(fs.existsSync(path.join(userData, "mongo-import-copy"))).toBe(false);
    expect(manifest(target)).toEqual(targetBefore);
    fs.mkdirSync(path.join(userData, "mongo-import-copy"));
    fs.symlinkSync(inner, path.join(userData, "mongo-import-copy", "part"), "junction");
    mongoImport.removeCopy(userData);
    expect(fs.existsSync(path.join(userData, "mongo-import-copy"))).toBe(false);
    expect(manifest(inner)).toEqual(innerBefore);
  });

  test("a read-only file in the copy is cleared and removed, and a link is still never followed @negative", () => {
    const userData = tmp();
    const copy = path.join(userData, "mongo-import-copy");
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-readonly-outside-"));
    cleanups.push(() => fs.rmSync(outside, { recursive: true, force: true }));
    fs.writeFileSync(path.join(outside, "keep.wt"), "outside data");
    fs.mkdirSync(path.join(copy, "journal"), { recursive: true });
    fs.writeFileSync(path.join(copy, "WiredTiger.turtle"), "x");
    fs.writeFileSync(path.join(copy, "journal", "WiredTigerLog.0000000001"), "y");
    fs.symlinkSync(outside, path.join(copy, "linked-part"), "junction");
    fs.chmodSync(path.join(copy, "WiredTiger.turtle"), 0o444); // read-only attribute on Windows
    fs.chmodSync(path.join(copy, "journal", "WiredTigerLog.0000000001"), 0o444);
    mongoImport.removeCopy(userData);
    expect(fs.existsSync(copy)).toBe(false);
    expect(fs.readFileSync(path.join(outside, "keep.wt"), "utf8")).toBe("outside data"); // the target of the link was never touched
  });

  test("a delete refused with EPERM gets one retry after the read-only attribute is cleared; a link is never chmod-ed @negative", () => {
    // Node's own unlink already clears read-only on this Windows, so the retry is proven with a stand-in file system that refuses like an ACL would.
    const readOnly = new Set(["/copy/a.wt", "/copy/sub"]);
    const removed: string[] = [];
    const chmods: string[] = [];
    const kinds: Record<string, "dir" | "file" | "link"> = { "/copy": "dir", "/copy/a.wt": "file", "/copy/sub": "dir", "/copy/link": "link" };
    const children: Record<string, string[]> = { "/copy": ["a.wt", "sub", "link"], "/copy/sub": [] };
    const toKey = (p: string) => p.replace(/\\/g, "/").replace(/^[A-Za-z]:/, "");
    const refuse = (p: string) => {
      if (readOnly.has(toKey(p))) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
    };
    const io = {
      lstatSync: (p: string) => ({ isSymbolicLink: () => kinds[toKey(p)] === "link", isDirectory: () => kinds[toKey(p)] === "dir" }),
      readdirSync: (p: string) => children[toKey(p)] ?? [],
      rmdirSync: (p: string) => {
        if (kinds[toKey(p)] === "link") return void removed.push(`link:${toKey(p)}`);
        refuse(p);
        removed.push(toKey(p));
      },
      unlinkSync: (p: string) => {
        refuse(p);
        removed.push(toKey(p));
      },
      chmodSync: (p: string) => {
        chmods.push(toKey(p));
        readOnly.delete(toKey(p));
      },
    };
    mongoImport.removeTreeNoFollow("/copy", io);
    expect(removed.sort()).toEqual(["/copy", "/copy/a.wt", "/copy/sub", "link:/copy/link"]);
    expect(chmods.sort()).toEqual(["/copy/a.wt", "/copy/sub"]); // the link was removed as a link, never chmod-ed
    // a refusal that survives the retry (or is not a permission error) still surfaces
    readOnly.add("/copy/b.wt");
    kinds["/copy/b.wt"] = "file";
    io.chmodSync = () => {};
    expect(() => mongoImport.removeTreeNoFollow("/copy/b.wt", io)).toThrow("EPERM");
  });

  test("a copy that cannot be removed is logged and never throws from the start-up helper @negative", async () => {
    const userData = tmp();
    const copy = path.join(userData, "mongo-import-copy");
    fs.mkdirSync(copy, { recursive: true });
    // a process whose working folder is the copy: Windows refuses to delete that folder while it runs
    const holder = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: copy, stdio: "ignore" });
    cleanups.push(() => holder.kill());
    await new Promise((resolve) => setTimeout(resolve, 500));
    const lines: string[] = [];
    expect(() => mongoImport.removeCopy(userData)).toThrow();
    expect(() => mongoImport.removeCopyQuietly(userData, (...parts: unknown[]) => lines.push(parts.join(" ")))).not.toThrow();
    expect(mongoImport.removeCopyQuietly(userData, () => undefined)).toBe(false);
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain("could not remove");
    holder.kill();
    await new Promise((resolve) => holder.once("exit", resolve));
    expect(mongoImport.removeCopyQuietly(userData, () => undefined)).toBe(true); // once it lets go the next start removes it
    expect(fs.existsSync(copy)).toBe(false);
  });

  test("the import-failure dialog gives no reinstall advice and main.js never lets copy cleanup block the start @negative", () => {
    const main = fs.readFileSync(path.join(root, "desktop", "main.js"), "utf8");
    const text = /const IMPORT_FAILED_TEXT =\s*"([^"]*)"/.exec(main)?.[1];
    expect(text).toBe(
      "RoninArc couldn't move your library to the new database. Nothing was changed, and your library is still safe on this PC. A problem report was sent automatically (if you're offline, it goes the next time you're online), and a fix will come in an update.",
    );
    expect(text).not.toMatch(/please send/i); // nothing is asked of the person: the report goes by itself
    expect(main).not.toMatch(/Reinstall RoninArc/i);
    expect(main).toContain("mongoImport.removeCopyQuietly(userData, debugLog)");
    expect(main).not.toMatch(/else mongoImport\.removeCopy\(userData\);/);
  });

  test("the failed import is reported (and awaited) BEFORE the dialog and the quit, with the importer's own error, the stage and the version @positive", () => {
    const main = fs.readFileSync(path.join(root, "desktop", "main.js"), "utf8");
    const at = (needle: string) => {
      const i = main.indexOf(needle);
      expect(i, needle).toBeGreaterThan(-1);
      return i;
    };
    expect(at("await reportCrash(")).toBeLessThan(at("await settleReports()"));
    expect(at("await settleReports()")).toBeLessThan(at("dialog.showErrorBox(\"RoninArc\", IMPORT_FAILED_TEXT)"));
    expect(main).toContain("mongoImport.importFailureReport({ error: err, importError: failureCapture.text(), stage, version: app.getVersion() })");
    expect(main).toContain("importWatch.failure.line(line, kind)");
  });

  test("the failure report carries the importer's error, the stage and the app version, scrubbed @positive", () => {
    const { buildEvent } = desktopRequire("./services/crashReporter.js");
    // what the backend prints on stdout when the import fails, over several lines (a database error does)
    const capture = mongoImport.createFailureCapture();
    const feed = (line: string) => capture.line(line, mongoImport.classifyLine(line));
    feed("06:30:01 INFO  import started");
    feed("06:30:02 ERROR import failed: Invalid insert: games.releaseDate (document 5f1a2b3c4d5e6f7a8b9c0d1e): not a date");
    feed("duplicate key value violates unique constraint \"users_username_key\"");
    feed("Key (username)=(RealPlayerName) already exists. owner jane@example.com in C:\\Users\\jane\\AppData");
    feed("06:30:03 INFO  something else");
    feed("this line is no part of the failure");
    const report = mongoImport.importFailureReport({ error: new Error("The backend stopped while starting (exit code 1)."), importError: capture.text(), stage: "import", version: "3.0.0" });
    expect(report.where).toBe("import.failed");
    expect(report.level).toBe("fatal");
    expect(report.message).toContain("Library import failed (import)");
    expect(report.message).toContain("games.releaseDate (document 5f1a2b3c4d5e6f7a8b9c0d1e)");
    expect(report.message).not.toContain("no part of the failure");
    const event = buildEvent({ ...report, release: "roninarc@3.0.0", environment: "desktop" });
    expect(event.tags).toMatchObject({ where: "import.failed", import_stage: "import", app_version: "3.0.0" });
    expect(event.release).toBe("roninarc@3.0.0");
    expect(event.extra.stage).toBe("import");
    expect(event.extra.importError).toContain("games.releaseDate (document 5f1a2b3c4d5e6f7a8b9c0d1e)");
    expect(event.extra.startError).toContain("exit code 1");
    const text = JSON.stringify(event);
    expect(text).not.toMatch(/RealPlayerName|jane/);
    expect(text).toContain("Key (username)=([redacted])");
  });

  test("the failure capture reads the JSON log format and never grows without end @negative", () => {
    const capture = mongoImport.createFailureCapture();
    capture.line('{"level":50,"msg":"import failed: users.email (document 5f1a2b3c4d5e6f7a8b9c0d1e): missing"}', "failed");
    expect(capture.text()).toBe("users.email (document 5f1a2b3c4d5e6f7a8b9c0d1e): missing");
    const flood = mongoImport.createFailureCapture();
    flood.line("06:30:02 ERROR import failed: x", "failed");
    for (let i = 0; i < 500; i++) flood.line("y".repeat(200), null);
    expect(flood.text().length).toBeLessThanOrEqual(3000);
    expect(flood.text().split(" | ").length).toBeLessThanOrEqual(20);
    expect(mongoImport.createFailureCapture().text()).toBe(""); // nothing printed: empty, the report falls back to the start error
    expect(mongoImport.importFailureReport({ error: new Error("copy broke"), stage: "copy", version: "3.0.0" }).message).toBe("Library import failed (copy): copy broke");
  });

  test("only a log line whose message is an import marker counts, even split across chunks @negative", () => {
    const seen: Array<string | null> = [];
    const read = mongoImport.lineReader((line: string) => seen.push(mongoImport.classifyLine(line)));
    read("06:30:01 INFO  import star");
    read("ted\n06:30:02 ERROR import failed: the import done flag was never written\n06:30:03 INFO  import report {}\n");
    read('{"level":30,"msg":"import done"}\nnot a marker: import done\n');
    expect(seen).toEqual(["started", "failed", null, "done", null]);
  });
});

test.describe("offline test mode, desktop side (services/offline.js)", () => {
  const offline = desktopRequire("./services/offline.js");

  test("only loopback and local pages are allowed @negative", () => {
    for (const url of ["http://localhost:5000/game", "http://127.0.0.1:5199/health", "http://[::1]:5000/", "file:///C:/app/index.html", "data:text/html,hi", "devtools://devtools/x"]) expect(offline.isBlockedUrl(url), url).toBe(false);
    for (const url of ["https://roninarc-cloud.onrender.com/auth/login", "https://images.igdb.com/a.jpg", "http://203.0.113.5/", "http://localhost.evil.test/", "http://127.0.0.1.evil.test/", "not a url"]) expect(offline.isBlockedUrl(url), url).toBe(true);
  });
});
