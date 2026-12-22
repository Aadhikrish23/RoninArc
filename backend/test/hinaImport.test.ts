import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { importLibrary, openSource, type ImportOptions, type ImportResult } from "../src/hina/importLibrary";
import { importData } from "../src/hina/importEntry";
import { HINA_TEST_DATABASE_URL, person, postgresAvailable, startFakeHina, type Person } from "./hinaHarness";
import { ALICE, BOB, seedStandalone, SECRETS } from "./fixtures/standaloneLibrary";

let hina: Awaited<ReturnType<typeof startFakeHina>> | undefined;
let folder = "";
let sourceDbUrl = "";
const sourceDb = `import_source_${process.pid}`;

async function admin<T>(url: string, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Every file of a folder with its content hash: "the source is unchanged" means this is identical. */
function fingerprint(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .sort()
    .filter((name) => statSync(path.join(dir, name)).isFile())
    .map((name) => `${name} ${createHash("sha256").update(readFileSync(path.join(dir, name))).digest("hex")}`);
}

before(async () => {
  if (!(await postgresAvailable())) return;
  hina = await startFakeHina();
  folder = mkdtempSync(path.join(os.tmpdir(), "roninarc-import-source-"));
  const lite = await PGlite.create(folder);
  await seedStandalone((sql) => lite.exec(sql));
  await lite.close();
  await admin(HINA_TEST_DATABASE_URL, (c) => c.query(`create database ${sourceDb}`));
  const url = new URL(HINA_TEST_DATABASE_URL);
  url.pathname = `/${sourceDb}`;
  sourceDbUrl = url.toString();
  await admin(sourceDbUrl, (c) => seedStandalone((sql) => c.query(sql)));
});
after(async () => {
  await hina?.stop();
  if (sourceDbUrl) await admin(HINA_TEST_DATABASE_URL, (c) => c.query(`drop database ${sourceDb} with (force)`));
  if (folder) rmSync(folder, { recursive: true, force: true });
});

const t = (name: string, fn: () => Promise<void>) =>
  test(name, async (context) => {
    if (!hina) return context.skip("no scratch Postgres (HINA_TEST_DATABASE_URL)");
    await fn();
  });

const run = (who: Person, extra: Partial<ImportOptions> = {}) =>
  importLibrary({ source: { kind: "pglite", dir: folder }, account: ALICE, target: hina!.databaseUrl, userId: who.userId, workspaceId: who.workspaceId, ...extra });

/** Row ids are unique across the whole target, so each successful import is removed before the next one. */
const wipe = () =>
  admin(hina!.adminDatabaseUrl, (c) =>
    c.query(["games", "epic_ownerships", "play_sessions", "notes", "reviews", "collections", "activities", "recommendation_feedbacks", "profile", "library_import"].map((table) => `delete from roninarc.${table};`).join("")),
  );

const count = (table: string) => admin(hina!.adminDatabaseUrl, async (c) => Number((await c.query(`select count(*) n from roninarc.${table}`)).rows[0].n));

const failed = (result: ImportResult) => {
  assert.equal(result.status, "failed", JSON.stringify(result));
  return result as Extract<ImportResult, { status: "failed" }>;
};
const rowsOf = (result: ImportResult) => {
  assert.ok(result.status !== "failed", JSON.stringify(result));
  return Object.fromEntries((result as Exclude<ImportResult, { status: "failed" }>).tables.map((r) => [r.table, r.rows]));
};
const EXPECTED = { games: 2, epic_ownerships: 1, play_sessions: 2, notes: 2, reviews: 1, collections: 1, activities: 1, recommendation_feedbacks: 1 };

t("a dry run checks everything and writes nothing", async () => {
  const who = person();
  const result = await run(who, { dryRun: true });
  assert.equal(result.status, "dry_run", JSON.stringify(result));
  assert.deepEqual(rowsOf(result), EXPECTED);
  for (const table of [...Object.keys(EXPECTED), "profile", "library_import"]) assert.equal(await count(table), 0, table);
});

for (const kind of ["pglite", "postgres"] as const) {
  t(`imports one account from a ${kind} source, keeping ids, values and exe paths, and leaves the source unchanged`, async () => {
    await wipe();
    const who = person();
    const source = kind === "pglite" ? ({ kind, dir: folder } as const) : ({ kind, url: sourceDbUrl } as const);
    const dump = () => admin(sourceDbUrl, async (c) => JSON.stringify((await c.query(`select (select json_agg(g order by id) from roninarc.games g) g, (select json_agg(u order by id) from roninarc.users u) u, (select json_agg(s order by id) from roninarc.play_sessions s) s`)).rows));
    const beforeFiles = fingerprint(folder);
    const beforeRows = await dump();
    const phases: string[] = [];
    const result = await run(who, { source, batchSize: 1, onProgress: (p) => void phases.push(p.phase) });
    assert.equal(result.status, "imported", JSON.stringify(result));
    assert.deepEqual(rowsOf(result), EXPECTED);
    assert.deepEqual([...new Set(phases)], ["check", "copy", "verify", "commit"]);
    assert.deepEqual(fingerprint(folder), beforeFiles);
    assert.equal(await dump(), beforeRows);

    const games = await admin(hina!.adminDatabaseUrl, async (c) => (await c.query("select * from roninarc.games order by id")).rows);
    assert.deepEqual(games.map((g) => g.id), ["a".repeat(23) + "1", "a".repeat(23) + "2"]);
    assert.equal(games[0].exe_path, "C:\\Games\\Ünï \"Code\"\\game.exe");
    assert.deepEqual(games[0].tags, ["RPG", "a,b", "{x}"]);
    assert.equal(games[0].critic_score, 87.30000000000001);
    assert.equal(games[0].last_played_at.toISOString(), "2026-02-03T04:05:06.789Z");
    assert.ok(games.every((g) => g.user_id === who.userId && g.workspace_id === who.workspaceId));

    // The module serves what was imported, and the linked store arrives with its token.
    const listed = await hina!.call(who, "GET", "/game");
    assert.equal(listed.body.Data.length, 2);
    const profile = await admin(hina!.adminDatabaseUrl, async (c) => (await c.query("select * from roninarc.profile where user_id = $1", [who.userId])).rows[0]);
    assert.equal(profile.display_name, "Alice A");
    assert.equal(profile.providers.epic.refreshToken, SECRETS[0]);
    assert.equal(profile.providers.steam.steamId64, "7656119");
    for (const secret of [...SECRETS, "Alice A"]) assert.ok(!JSON.stringify(result).includes(secret), "no secret or personal value in the result");
  });
}

t("a second run refuses, even after the person emptied their library", async () => {
  await wipe();
  const who = person();
  assert.equal((await run(who)).status, "imported");
  const again = await run(who);
  assert.equal(again.status, "already_imported", JSON.stringify(again));
  assert.deepEqual(rowsOf(again), EXPECTED);
  await admin(hina!.adminDatabaseUrl, (c) => c.query("delete from roninarc.games"));
  assert.equal((await run(who)).status, "already_imported");
});

t("a workspace that already holds data is left alone", async () => {
  await wipe();
  const who = person();
  await hina!.call(who, "POST", "/game/add", { title: "Added in Hina", tags: [], custom: true });
  const result = failed(await run(who));
  assert.equal(result.code, "target_not_empty");
  assert.equal(await count("games"), 1);
  assert.equal(await count("notes"), 0);
});

t("an interrupted import leaves nothing behind and the next run succeeds", async () => {
  await wipe();
  const who = person();
  const thrown = failed(
    await run(who, {
      onProgress: (p) => {
        if (p.phase === "copy" && p.table === "notes") throw new Error("closed by the person");
      },
    }),
  );
  assert.equal(thrown.code, "interrupted");
  assert.equal(thrown.retryable, true);
  assert.equal(await count("games"), 0);

  // The target connection is cut mid copy.
  const cut = failed(
    await run(who, {
      onProgress: async (p) => {
        if (p.phase !== "copy" || p.table !== "notes") return;
        await admin(hina!.adminDatabaseUrl, (c) => c.query("select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and application_name = 'roninarc-import'"));
      },
    }),
  );
  assert.equal(cut.retryable, true);
  assert.equal(await count("games"), 0);
  assert.equal(await count("library_import"), 0);
  assert.equal((await run(who)).status, "imported");
});

t("rows that changed on the way fail verification and nothing is kept", async () => {
  await wipe();
  await admin(hina!.adminDatabaseUrl, (c) =>
    c.query(`create function roninarc.tamper() returns trigger language plpgsql as $$ begin new.content := new.content || '!'; return new; end $$;
             create trigger tamper before insert on roninarc.notes for each row execute function roninarc.tamper()`),
  );
  try {
    const result = failed(await run(person()));
    assert.equal(result.code, "verification_failed");
    assert.match(result.message, /notes/);
    assert.equal(await count("games"), 0);
  } finally {
    await admin(hina!.adminDatabaseUrl, (c) => c.query("drop function roninarc.tamper() cascade"));
  }
});

t("the account is chosen by id, email or username; with several and none chosen it refuses", async () => {
  await wipe();
  assert.equal(failed(await run(person(), { account: undefined })).code, "account_required");
  assert.equal(failed(await run(person(), { account: "nobody@example.test" })).code, "account_not_found");
  for (const account of ["ALICE@example.test", "alice"]) assert.equal((await run(person(), { account, dryRun: true })).status, "dry_run", account);
  const bob = await run(person(), { account: BOB });
  assert.equal(bob.status, "imported");
  assert.equal(rowsOf(bob).games, 1);
});

t("the source handle cannot write", async () => {
  for (const source of [{ kind: "pglite", dir: folder } as const, { kind: "postgres", url: sourceDbUrl } as const]) {
    const handle = await openSource(source);
    try {
      await assert.rejects(handle.query("delete from roninarc.games"), /read-only/);
    } finally {
      await handle.close();
    }
  }
});

t("bad sources and targets are reported without their addresses", async () => {
  const who = person();
  const secret = "sup3rsecretpw";
  const nowhere = `postgres://u:${secret}@127.0.0.1:1/x`;
  const results = [
    failed(await run(who, { source: { kind: "postgres", url: nowhere } })),
    failed(await run(who, { target: nowhere })),
    failed(await run(who, { target: "not a url " + secret })),
    failed(await run(who, { source: { kind: "pglite", dir: path.join(folder, "nope") } })),
    failed(await run(who, { target: sourceDbUrl })),
  ];
  assert.deepEqual(results.map((r) => r.code), ["source_unreachable", "target_unreachable", "target_unreachable", "source_unreachable", "target_schema_missing"]);
  assert.ok(!JSON.stringify(results).includes(secret));
  assert.equal(failed(await run(who, { userId: "nope" })).code, "invalid_input");
});

t("an older source database is refused instead of being copied partly", async () => {
  await admin(sourceDbUrl, (c) => c.query("alter table roninarc.games drop column exe_path"));
  const result = failed(await run(person(), { source: { kind: "postgres", url: sourceDbUrl } }));
  assert.equal(result.code, "source_schema_mismatch");
  assert.match(result.message, /exe_path/);
});

t("the command line reports counts and never prints an address", async () => {
  await wipe();
  const who = person();
  const cli = (args: string[], env: Record<string, string>) =>
    new Promise<{ code: number; out: string }>((resolve) =>
      execFile(process.execPath, [require.resolve("tsx/cli"), path.resolve(__dirname, "..", "src", "hina", "importCli.ts"), ...args], { env: { ...process.env, ...env } }, (error, stdout, stderr) =>
        resolve({ code: error ? Number((error as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
      ),
    );
  const args = ["--hina-user", who.userId, "--workspace", who.workspaceId, "--source-pglite", folder, "--account", ALICE];
  const env = { TARGET_DATABASE_URL: hina!.databaseUrl, SOURCE_DATABASE_URL: "" };
  const dry = await cli([...args, "--dry-run"], env);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /games\s+2/);
  assert.equal(await count("games"), 0);
  const real = await cli(args, env);
  assert.equal(real.code, 0, real.out);
  assert.equal(await count("games"), 2);
  const bad = await cli(args, { ...env, TARGET_DATABASE_URL: "postgres://u:sup3rsecretpw@127.0.0.1:1/x" });
  assert.equal(bad.code, 1, bad.out);
  for (const output of [dry.out, real.out, bad.out]) assert.ok(!/postgres(ql)?:\/\/|sup3rsecretpw/.test(output), output);
});

t("the Hina import entry takes a PGlite folder or a file naming the database, and reports table rows", async () => {
  const own = await startFakeHina(); // its own database: ids are unique across the whole of Hina
  const who = person();
  const args = { account: "alice", targetUrl: own.databaseUrl, userId: who.userId, workspaceId: who.workspaceId };
  const fromFolder = await importData({ ...args, source: folder, dryRun: true });
  assert.equal(fromFolder.ok, true, fromFolder.message);
  assert.deepEqual(fromFolder.tables!.find((row) => row.name === "games"), { name: "games", rows: 2 });

  const file = path.join(folder, "..", `roninarc-source-${process.pid}.json`);
  // Its own source: an earlier test leaves the shared one deliberately out of date.
  const name = `import_entry_${process.pid}`;
  await admin(HINA_TEST_DATABASE_URL, (c) => c.query(`create database ${name}`));
  const url = new URL(HINA_TEST_DATABASE_URL);
  url.pathname = `/${name}`;
  await admin(url.toString(), (c) => seedStandalone((sql) => c.query(sql)));
  writeFileSync(file, JSON.stringify({ url: url.toString() }));
  try {
    const real = await importData({ ...args, source: file, dryRun: false });
    assert.equal(real.ok, true, real.message);
    const again = await importData({ ...args, source: file, dryRun: false });
    assert.equal(again.ok, true);
    assert.match(again.message, /Already imported/);
  } finally {
    rmSync(file, { force: true });
    await own.stop();
    await admin(HINA_TEST_DATABASE_URL, (c) => c.query(`drop database ${name} with (force)`));
  }
  const missing = await importData({ ...args, source: `${file}.gone.json`, dryRun: true });
  assert.equal(missing.ok, false);
});
