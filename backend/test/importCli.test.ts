// The importer command refuses what it does not understand before it reads or writes anything (a typo like --dryrun used to start a REAL import).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
