// The standalone side of moving a library into Hina: it reads a standalone database strictly read only and sends it to
// the module's import routes over real HTTP, into a scratch database where row-level security is forced. Synthetic data.
import { after, before, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { openSource, sendLibrary, type SendOptions, type SendResult } from "../src/hina/sendLibrary";
import { HINA_TEST_DATABASE_URL, person, postgresAvailable, startFakeHina, tokenOf, type Person } from "./hinaHarness";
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
const inHina = <T = any>(sql: string, params?: unknown[]) => admin(hina!.adminDatabaseUrl, async (c) => (await c.query(sql, params)).rows as T[]);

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

const t = (name: string, fn: (context: TestContext) => Promise<void>) =>
  test(name, async (context) => {
    if (!hina) return context.skip("no scratch Postgres (HINA_TEST_DATABASE_URL)");
    await fn(context);
  });

const run = (who: Person, extra: Partial<SendOptions> = {}) =>
  sendLibrary({ source: { kind: "pglite", dir: folder }, account: ALICE, baseUrl: hina!.origin, getToken: () => tokenOf(who), retry: { baseMs: 1 }, ...extra });

const TABLES = ["games", "epic_ownerships", "play_sessions", "notes", "reviews", "collections", "activities", "recommendation_feedbacks", "profile", "library_import", "import_staging"];
/** Row ids are unique across the whole target, so each successful import is removed before the next one. */
const wipe = () => inHina(TABLES.map((table) => `delete from roninarc.${table};`).join(""));
const count = async (table: string) => Number((await inHina(`select count(*) n from roninarc.${table}`))[0].n);

const failed = (result: SendResult) => {
  assert.equal(result.status, "failed", JSON.stringify(result));
  return result as Extract<SendResult, { status: "failed" }>;
};
const rowsOf = (result: SendResult) => {
  assert.ok(result.status !== "failed", JSON.stringify(result));
  return Object.fromEntries((result as Exclude<SendResult, { status: "failed" }>).tables.map((r) => [r.table, r.rows]));
};
const EXPECTED = { games: 2, collections: 1, epic_ownerships: 1, play_sessions: 2, notes: 1, reviews: 1, activities: 2, recommendation_feedbacks: 1, profile: 1 };

/** A network that fails: `plan` answers for a request (by its number), or lets it through by returning nothing. */
function flaky(plan: (n: number, url: string, init: RequestInit) => Response | Error | void) {
  const seen: string[] = [];
  const fetcher = (async (url: string | URL, init: RequestInit) => {
    seen.push(`${init.method ?? "GET"} ${new URL(url).pathname.replace("/m/roninarc/import", "") || "/"}`);
    const answer = plan(seen.length, String(url), init);
    if (answer instanceof Error) throw answer;
    return answer ?? fetch(url, init);
  }) as typeof fetch;
  return { fetch: fetcher, seen };
}

t("a dry run checks everything and writes nothing", async () => {
  await wipe();
  const result = await run(person(), { dryRun: true });
  assert.equal(result.status, "dry_run", JSON.stringify(result));
  assert.deepEqual(rowsOf(result), EXPECTED);
  for (const table of TABLES) assert.equal(await count(table), 0, table);
});

for (const kind of ["pglite", "postgres"] as const) {
  t(`moves one account from a ${kind} source, keeping ids, values and exe paths, and leaves the source unchanged`, async () => {
    await wipe();
    const who = person();
    const source = kind === "pglite" ? ({ kind, dir: folder } as const) : ({ kind, url: sourceDbUrl } as const);
    const dump = () => admin(sourceDbUrl, async (c) => JSON.stringify((await c.query(`select (select json_agg(g order by id) from roninarc.games g) g, (select json_agg(u order by id) from roninarc.users u) u, (select json_agg(s order by id) from roninarc.play_sessions s) s`)).rows));
    const beforeFiles = fingerprint(folder);
    const beforeRows = await dump();
    const phases: string[] = [];
    const result = await run(who, { source, limits: { batchRows: 1 }, onProgress: (p) => void phases.push(p.phase) });
    assert.equal(result.status, "imported", JSON.stringify(result));
    assert.deepEqual(rowsOf(result), EXPECTED);
    assert.deepEqual([...new Set(phases)], ["check", "read", "upload", "commit"]);
    assert.deepEqual(fingerprint(folder), beforeFiles);
    assert.equal(await dump(), beforeRows);

    const games = await inHina("select * from roninarc.games order by id");
    assert.deepEqual(games.map((g) => g.id), ["a".repeat(23) + "1", "a".repeat(23) + "2"]);
    assert.equal(games[0].exe_path, "C:\\Games\\Ünï \"Code\"\\game.exe");
    assert.deepEqual(games[0].tags, ["RPG", "a,b", "{x}"]);
    assert.equal(games[0].critic_score, 87.30000000000001);
    assert.equal(games[0].last_played_at.toISOString(), "2026-02-03T04:05:06.789Z");
    assert.ok(games.every((g) => g.user_id === who.userId && g.workspace_id === who.workspaceId));
    assert.equal((await inHina("select content from roninarc.notes"))[0].content, "line one\nline two 'quoted' \\ 漢字");

    // What pointed at a removed game is not carried as a dangling reference, and the result says so.
    const [collection] = await inHina("select game_ids from roninarc.collections");
    assert.deepEqual(collection.game_ids, ["a".repeat(23) + "2", "a".repeat(23) + "1"]);
    assert.deepEqual((await inHina("select game_id from roninarc.activities order by id")).map((a) => a.game_id), ["a".repeat(23) + "1", null]);
    assert.ok(result.status === "imported");
    const left = Object.fromEntries(result.leftBehind.map((l) => [l.table, l.rows]));
    assert.deepEqual([left.notes, left.play_sessions, left.reviews, left["activities.game_id"], left["collections.game_ids"], left.tombstones, left.sync_links], [1, 1, 0, 1, 1, 1, 1]);
    assert.ok(result.requests > 8 && result.bytes > 1000);

    // The module serves what was moved, and the linked store arrives with its token.
    const listed = await hina!.call(who, "GET", "/game");
    assert.equal(listed.body.Data.length, 2);
    const [profile] = await inHina("select * from roninarc.profile where user_id = $1", [who.userId]);
    assert.equal(profile.display_name, "Alice A");
    assert.equal(profile.providers.epic.refreshToken, SECRETS[0]);
    assert.equal(profile.providers.steam.steamId64, "7656119");
    for (const secret of [...SECRETS, "Alice A", tokenOf(who)]) assert.ok(!JSON.stringify([result, hina!.logged]).includes(secret), "no secret or personal value in the result or a log");
    assert.equal(await count("import_staging"), 0);
  });
}

t("calling again is safe: it says the library is already there, even after it was emptied", async () => {
  await wipe();
  const who = person();
  assert.equal((await run(who)).status, "imported");
  const again = flaky(() => {});
  const result = await run(who, { fetch: again.fetch });
  assert.equal(result.status, "already_imported", JSON.stringify(result));
  assert.deepEqual(rowsOf(result), EXPECTED);
  assert.deepEqual(again.seen, ["GET /status"], "nothing is sent again");
  await inHina("delete from roninarc.games");
  assert.equal((await run(who)).status, "already_imported");
});

t("a workspace that already holds data is left alone, before anything is sent", async () => {
  await wipe();
  const who = person();
  await hina!.call(who, "POST", "/game/add", { title: "Added in Hina", tags: [], custom: true });
  const net = flaky(() => {});
  assert.equal(failed(await run(who, { fetch: net.fetch })).code, "target_not_empty");
  assert.deepEqual(net.seen, ["GET /status"]);
  assert.equal(await count("games"), 1);
});

t("a dropped connection leaves nothing behind, and the next call sends only what is missing", async () => {
  await wipe();
  const who = person();
  const cut = flaky((n) => (n >= 6 ? new TypeError("fetch failed") : undefined));
  const first = failed(await run(who, { fetch: cut.fetch, limits: { batchRows: 1 } }));
  assert.equal(first.code, "hina_unreachable");
  assert.equal(first.retryable, true);
  assert.equal(await count("games"), 0);
  assert.equal(await count("library_import"), 0);
  const staged = await count("import_staging");
  assert.equal(staged, 3);

  const second = flaky(() => {});
  const result = await run(who, { fetch: second.fetch, limits: { batchRows: 1 } });
  assert.equal(result.status, "imported", JSON.stringify(result));
  assert.equal(second.seen.filter((r) => r === "POST /batch").length, 12 - staged);
});

t("a commit whose answer was lost is found on the next try", async () => {
  await wipe();
  const who = person();
  let lost = false;
  const fetcher = (async (url: string, init: RequestInit) => {
    const res = await fetch(url, init);
    if (!lost && String(url).endsWith("/commit")) {
      lost = true;
      throw new TypeError("fetch failed");
    }
    return res;
  }) as typeof fetch;
  const result = await run(who, { fetch: fetcher });
  assert.equal(result.status, "already_imported", JSON.stringify(result));
  assert.equal(await count("games"), 2);
});

t("too many requests is waited out and an expired token is asked for again", async () => {
  await wipe();
  const who = person();
  const limited = flaky((n) => (n === 2 ? new Response("{}", { status: 429, headers: { "retry-after": "0" } }) : n === 4 ? new Response("{}", { status: 502 }) : undefined));
  const asked: boolean[] = [];
  let expired = true;
  const result = await run(who, {
    fetch: (async (url: string, init: RequestInit) => {
      if (String(url).endsWith("/batch") && expired) {
        expired = false;
        return new Response(JSON.stringify({ code: "unauthorized" }), { status: 401 });
      }
      return limited.fetch(url, init);
    }) as typeof fetch,
    getToken: (options) => {
      asked.push(options?.refresh === true);
      return tokenOf(who);
    },
  });
  assert.equal(result.status, "imported", JSON.stringify(result));
  assert.equal(asked.filter(Boolean).length, 1);

  await wipe();
  const refused = failed(await run(who, { getToken: () => "not a token" }));
  assert.equal(refused.code, "unauthorized");
  assert.equal(refused.retryable, true);
});

t("being stopped by the caller writes nothing and the next call succeeds", async () => {
  await wipe();
  const who = person();
  const stopped = failed(
    await run(who, {
      onProgress: (p) => {
        if (p.phase === "upload") throw new Error("closed by the person");
      },
    }),
  );
  assert.equal(stopped.code, "interrupted");
  assert.equal(stopped.retryable, true);
  assert.equal(await count("games"), 0);
  assert.equal((await run(who)).status, "imported");
});

t("rows that change on the way fail verification, and what was staged is taken back", async () => {
  await wipe();
  await inHina(`create function roninarc.tamper() returns trigger language plpgsql as $$ begin new.content := new.content || '!'; return new; end $$;
                create trigger tamper before insert on roninarc.notes for each row execute function roninarc.tamper()`);
  try {
    const result = failed(await run(person()));
    assert.equal(result.code, "rejected");
    assert.equal(result.retryable, false);
    assert.match(result.message, /notes/);
    assert.equal(await count("games"), 0);
    assert.equal(await count("import_staging"), 0);
  } finally {
    await inHina("drop function roninarc.tamper() cascade");
  }
});

t("the account is chosen by id, email or username; with several and none chosen it refuses", async () => {
  await wipe();
  assert.equal(failed(await run(person(), { account: undefined })).code, "account_required");
  assert.equal(failed(await run(person(), { account: "nobody@example.test" })).code, "account_not_found");
  for (const account of ["ALICE@example.test", "alice"]) assert.equal((await run(person(), { account, dryRun: true })).status, "dry_run", account);
  const bob = await run(person(), { account: BOB });
  assert.equal(bob.status, "imported", JSON.stringify(bob));
  assert.equal(rowsOf(bob).games, 1);
  // A store that was never really linked (null in the source) does not stop the move and is not carried.
  assert.deepEqual((await inHina("select providers from roninarc.profile"))[0].providers, {});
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

t("bad sources and addresses are reported without quoting them", async () => {
  await wipe();
  const who = person();
  const secret = "sup3rsecretpw";
  const results = [
    failed(await run(who, { source: { kind: "postgres", url: `postgres://u:${secret}@127.0.0.1:1/x` } })),
    failed(await run(who, { source: { kind: "pglite", dir: path.join(folder, "nope") } })),
    failed(await run(who, { baseUrl: "http://127.0.0.1:1" })),
    failed(await run(who, { baseUrl: `not an address ${secret}` })),
    // A token is not sent in the clear to another machine.
    failed(await run(who, { baseUrl: "http://hina.example.test", fetch: (async () => assert.fail("nothing is sent")) as typeof fetch })),
    failed(await run(who, { baseUrl: `https://u:${secret}@hina.example.test` })),
  ];
  assert.deepEqual(results.map((r) => r.code), ["source_unreachable", "source_unreachable", "hina_unreachable", "invalid_input", "invalid_input", "invalid_input"]);
  assert.ok(!JSON.stringify(results).includes(secret));
});

t("an older source database is refused instead of being copied partly", async () => {
  await wipe();
  await admin(sourceDbUrl, (c) => c.query("alter table roninarc.reviews drop column review_text"));
  try {
    const net = flaky(() => {});
    const result = failed(await run(person(), { source: { kind: "postgres", url: sourceDbUrl }, fetch: net.fetch }));
    assert.equal(result.code, "source_schema_mismatch");
    assert.match(result.message, /review_text/);
    assert.deepEqual(net.seen, ["GET /status"]);
  } finally {
    await admin(sourceDbUrl, (c) => c.query("alter table roninarc.reviews add column review_text text not null default ''"));
  }
});

t("the command line reports counts, and prints no token and no address", async () => {
  await wipe();
  const who = person();
  const cli = (args: string[], env: Record<string, string>) =>
    new Promise<{ code: number; out: string }>((resolve) =>
      execFile(process.execPath, [require.resolve("tsx/cli"), path.resolve(__dirname, "..", "src", "hina", "importCli.ts"), ...args], { env: { ...process.env, ...env } }, (error, stdout, stderr) =>
        resolve({ code: error ? Number((error as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
      ),
    );
  const args = ["--hina", hina!.origin, "--source-pglite", folder, "--account", ALICE];
  const env = { HINA_ACCESS_TOKEN: tokenOf(who), SOURCE_DATABASE_URL: "" };
  const dry = await cli([...args, "--dry-run"], env);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /games\s+2/);
  assert.equal(await count("games"), 0);
  const real = await cli(args, env);
  assert.equal(real.code, 0, real.out);
  assert.equal(await count("games"), 2);
  await wipe();
  const bad = await cli(["--hina", "http://hina.example.test", "--source-pglite", folder, "--account", ALICE], env);
  assert.equal(bad.code, 1, bad.out);
  const typo = await cli([...args, "--dryrun"], env);
  assert.equal(typo.code, 2, typo.out);
  const noToken = await cli(args, { ...env, HINA_ACCESS_TOKEN: "" });
  assert.equal(noToken.code, 2, noToken.out);
  for (const output of [dry.out, real.out, bad.out, typo.out]) assert.ok(!/fake\.|127\.0\.0\.1|hina\.example|postgres(ql)?:\/\//.test(output), output);
});

t("a large library (500 games, 20,000 sessions) goes in batches under the body limit", async (context) => {
  await wipe();
  const big = mkdtempSync(path.join(os.tmpdir(), "roninarc-import-big-"));
  try {
    const lite = await PGlite.create(big);
    await seedStandalone((sql) => lite.exec(sql));
    await lite.exec(`
      insert into roninarc.games (id, user_id, workspace_id, title, description, updated_at)
        select lpad(to_hex(1000000 + n), 24, '0'), '${ALICE}', '${"9".repeat(24)}', 'Game ' || n, repeat('A long description. ', 40), now() from generate_series(1, 498) n;
      insert into roninarc.play_sessions (id, user_id, workspace_id, game_id, started_at, ended_at, duration_minutes, updated_at)
        select lpad(to_hex(2000000 + n), 24, '0'), '${ALICE}', '${"9".repeat(24)}', lpad(to_hex(1000000 + 1 + n % 498), 24, '0'), now(), now(), 30, now() from generate_series(1, 19998) n;`);
    await lite.close();
    let largest = 0;
    const net = flaky((_n, _url, init) => void (largest = Math.max(largest, Buffer.byteLength(String(init.body ?? "")))));
    const result = await run(person(), { source: { kind: "pglite", dir: big }, fetch: net.fetch });
    assert.equal(result.status, "imported", JSON.stringify(result));
    assert.equal(rowsOf(result).games, 500);
    assert.equal(rowsOf(result).play_sessions, 20_000);
    assert.ok(result.status === "imported");
    assert.ok(largest < 1_000_000, String(largest));
    assert.ok(net.seen.length < 100, String(net.seen.length));
    context.diagnostic(`500 games, 20,000 sessions: ${result.durationMs} ms, ${result.requests} requests, ${result.bytes} bytes, largest body ${largest}`);
  } finally {
    rmSync(big, { recursive: true, force: true });
  }
});
