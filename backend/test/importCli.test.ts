// The importer command refuses what it does not understand before it reads or writes anything (a typo like --dryrun used to start a REAL import).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { closeDb, db, initDb } from "../src/db/client";
import { importStatus } from "../src/db/importMongo";

const backend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DUMP = path.join(backend, "test", "fixtures", "mongo-dump");

function run(...args: string[]) {
  // No database is configured on purpose: anything that got past the argument check would fail differently (and a real import needs one).
  const env = { ...process.env, DATABASE_URL: "", DATABASE_DIRECT_URL: "", PGLITE_DIR: "" };
  return spawnSync(process.execPath, ["--import", "tsx", "scripts/import-mongo.ts", ...args], { cwd: backend, env, encoding: "utf8", timeout: 60_000 });
}

test("an unknown flag such as --dryrun exits 2 and names only the flag @negative", () => {
  const result = run("--dryrun", "--from-dump", DUMP);
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /Unknown option --dryrun/);
  assert.match(result.stderr, /Usage:/);
  assert.equal(result.stdout, "");
});

test("a flag with a value glued on never prints the value @negative", () => {
  const result = run("--from-uri=mongodb://someone:s3cret@db.example.test/app", "--db", "x");
  assert.equal(result.status, 2);
  assert.ok(!result.stderr.includes("s3cret") && !result.stderr.includes("someone"), result.stderr);
  assert.match(result.stderr, /Unknown option --from-uri/);
});

test("stray values, a missing value and a doubled flag are refused too @negative", () => {
  for (const args of [["--from-dump", DUMP, "extra"], ["--from-dump"], ["--from-dump", DUMP, "--from-dump", DUMP], ["--from-dump", DUMP, "--from-uri", "mongodb://u:p@h/x", "--db", "x"], []]) {
    const result = run(...args);
    assert.equal(result.status, 2, `${args.join(" ")}: ${result.stderr}`);
    assert.ok(!result.stderr.includes("u:p@"), result.stderr);
  }
});

test("--dry-run with a dump still works and writes nothing @positive", () => {
  const result = run("--from-dump", DUMP, "--dry-run");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Dry run: nothing was written/);
});

const WRONG_DB_HINT = /holds no RoninArc data\. Check (the database name|that --from-dump)/;

function emptyDump() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-cli-empty-"));
}

test("an empty source with --dry-run prints the table, then the hint, and exits 1 @negative", () => {
  const dir = emptyDump();
  try {
    const result = run("--from-dump", dir, "--dry-run");
    assert.equal(result.status, 1, result.stderr + result.stdout);
    assert.match(result.stdout, /Dry run: nothing was written/);
    assert.match(result.stdout, /total\s+0 documents/);
    assert.match(result.stdout, WRONG_DB_HINT);
    assert.ok(result.stdout.indexOf("Dry run") < result.stdout.search(WRONG_DB_HINT), "the table comes first");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an empty source without --dry-run is refused with the hint, exits 1, and writes nothing @negative", async () => {
  const dir = emptyDump();
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-cli-target-"));
  try {
    const env = { ...process.env, DATABASE_URL: "", DATABASE_DIRECT_URL: "", PGLITE_DIR: target };
    const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/import-mongo.ts", "--from-dump", dir], { cwd: backend, env, encoding: "utf8", timeout: 120_000 });
    assert.equal(result.status, 1, result.stderr + result.stdout);
    assert.match(result.stderr, WRONG_DB_HINT);
    assert.ok(!result.stdout.includes("Import finished"), result.stdout);
    // the database the command was pointed at holds no import marker and no rows
    await initDb({ PGLITE_DIR: target } as NodeJS.ProcessEnv);
    try {
      assert.equal(await importStatus(db()), "none");
      assert.equal(Number((await db().$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM roninarc.users`))[0].n), 0);
      assert.equal(Number((await db().$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM roninarc.workspaces`))[0].n), 0);
    } finally {
      await closeDb();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test("a dry run lists every bad document (up to 50, then how many more), exits 1, and prints no values @negative", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-cli-bad-"));
  try {
    fs.copyFileSync(path.join(DUMP, "users.ejson"), path.join(dir, "users.ejson"));
    const games = Array.from({ length: 53 }, (_, i) => ({ _id: { $oid: (0x100 + i).toString(16).padStart(24, "0") }, title: "SECRET-TITLE", communityRating: "SECRET-VALUE", userId: { $oid: "0000000000000000000000a1" } }));
    fs.writeFileSync(path.join(dir, "gamelibraries.ejson"), JSON.stringify(games));
    const result = run("--from-dump", dir, "--dry-run");
    assert.equal(result.status, 1, result.stderr);
    const listed = result.stdout.split("\n").filter((line) => /^\s+gamelibraries\.communityRating \(document [0-9a-f]{24}\): not a number$/.test(line));
    assert.equal(listed.length, 50);
    assert.match(result.stdout, /… and 3 more/);
    assert.match(result.stdout, /53 problem\(s\)/);
    assert.match(result.stdout, /gamelibraries\s+53 documents/);
    assert.ok(!result.stdout.includes("SECRET"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a dry run of data with early-schema games shows how many would be skipped and exits 0 @positive", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-cli-legacy-"));
  try {
    fs.copyFileSync(path.join(DUMP, "users.ejson"), path.join(dir, "users.ejson"));
    fs.writeFileSync(path.join(dir, "gamelibraries.ejson"), JSON.stringify([{ _id: { $oid: "0000000000000000000000c1" }, title: "Old", userid: { $oid: "0000000000000000000000a1" } }]));
    const result = run("--from-dump", dir, "--dry-run");
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /gamelibraries\s+1 documents, 1 would be skipped/);
    assert.match(result.stdout, /1 game\(s\) in the old "userid" format were skipped/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
