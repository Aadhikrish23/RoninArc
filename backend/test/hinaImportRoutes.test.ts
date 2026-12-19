// The module's side of moving a standalone library in: what a signed-in caller can send to /m/roninarc/import, over real HTTP.
// Everything a caller sends is treated as hostile. The sender that reads a standalone database is hinaSendLibrary.test.ts.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { person, postgresAvailable, startFakeHina, type Person } from "./hinaHarness";

let hina: Awaited<ReturnType<typeof startFakeHina>> | undefined;
before(async () => {
  if (await postgresAvailable()) hina = await startFakeHina();
});
after(async () => {
  await (await adminClient)?.end();
  await hina?.stop();
});

const t = (name: string, fn: () => Promise<void>) =>
  test(name, async (context) => {
    if (!hina) return context.skip("no scratch Postgres (HINA_TEST_DATABASE_URL)");
    await fn();
  });

/** One administrator connection for the file: opening one per statement is slow on Windows. */
let adminClient: Promise<pg.Client> | undefined;
async function admin<T = any>(text: string, params: unknown[] = []): Promise<T[]> {
  adminClient ??= (async () => {
    const client = new pg.Client({ connectionString: hina!.adminDatabaseUrl, options: "-c TimeZone=UTC" });
    await client.connect();
    return client;
  })();
  const result = await (await adminClient).query(text, params.length ? params : undefined);
  return result.rows as T[];
}

const TABLES = ["games", "collections", "epic_ownerships", "play_sessions", "notes", "reviews", "activities", "recommendation_feedbacks", "profile"];
const wipe = () => admin([...TABLES, "library_import", "import_staging"].map((name) => `delete from roninarc.${name};`).join(""));
const count = async (table: string, who?: Person) =>
  Number((await admin(`select count(*) n from roninarc.${table}${who ? " where workspace_id = $1" : ""}`, who ? [who.workspaceId] : []))[0].n);

const hex = (letter: string, n: number) => letter.repeat(23) + n;
const at = "2026-01-02T03:04:05.678+00:00";
const game = (n: number, extra: object = {}) => ({
  id: hex("a", n), rawg_id: null, igdb_id: null, title: `Game ${n}`, description: "", tags: ["RPG"], style_tags: [], artwork: { selectedSource: "manual", sources: {} }, developer: "",
  exe_path: "C:\\Games\\g.exe", custom: false, prior_minutes: 0, last_played_at: null, progress_status: "none", providers: {}, provider: "manual", provider_game_id: null,
  provider_title: null, normalized_title: null, metadata_synced_at: null, screenshots: [], trailers: [], community_rating: 0, critic_score: null, website: "", playtime: 0,
  developers: [], series: [], publishers: [], metadata_state: { status: "none" }, created_at: at, updated_at: at, changed_at: null, applied_at: null, synced_updated_at: null, ...extra,
});
const stamps = { created_at: at, updated_at: at, changed_at: null, applied_at: null, synced_updated_at: null };
const note = (n: number, gameId = hex("a", 1), extra: object = {}) => ({ id: hex("d", n), game_id: gameId, content: "secret-note-text", ...stamps, ...extra });
const profile = { display_name: "Alice A", providers: { epic: { refreshToken: "epic-refresh-secret" } } };

type Rows = Partial<Record<(typeof TABLES)[number], object[]>>;
const library = (): Rows => ({ games: [game(1), game(2)], notes: [note(1)], profile: [profile] });

const post = (who: Person | null, route: string, body: unknown) => hina!.call(who, "POST", `/import/${route}`, body);
const batch = (who: Person, runId: string, seq: number, table: string, rows: unknown) => post(who, "batch", { runId, seq, table, rows: typeof rows === "string" ? rows : JSON.stringify(rows) });

/** Sends every table of `rows` and returns the manifest, with the checksums Postgres itself makes of these rows. */
async function upload(who: Person, rows: Rows, runId = randomUUID()) {
  let seq = 0;
  const tables = [];
  for (const table of TABLES) {
    const own = (rows as Record<string, object[]>)[table] ?? [];
    if (own.length) {
      const sent = await batch(who, runId, seq++, table, own);
      assert.equal(sent.status, 200, JSON.stringify(sent.body));
    }
    const [{ sum }] = await admin<{ sum: string }>(
      `select md5(coalesce(string_agg(md5(j::text), '' order by j ->> 'id' collate "C"), '')) as sum from jsonb_array_elements($1::jsonb) as x(j)`,
      [JSON.stringify(own)],
    );
    tables.push({ table, rows: own.length, checksum: sum });
  }
  return { runId, batches: seq, tables, sourceKind: "pglite" as const };
}
const commit = (who: Person, manifest: object) => post(who, "commit", manifest);
const nothingImported = async (who: Person) => {
  for (const table of [...TABLES, "library_import"]) assert.equal(await count(table, who), 0, table);
};

t("signing in is required, and identity is never read from what is sent", async () => {
  await wipe();
  for (const [method, route] of [["GET", "status"], ["POST", "batch"], ["POST", "commit"], ["DELETE", ""]]) {
    const res = await hina!.call(null, method, `/import/${route}`, method === "POST" ? {} : undefined);
    assert.equal(res.status, 401, `${method} ${route}`);
  }
  const who = person();
  const other = person();
  const forged = await post(who, "batch", { runId: randomUUID(), seq: 0, table: "games", rows: "[]", workspaceId: other.workspaceId });
  assert.equal(forged.status, 400);
  for (const column of ["user_id", "workspace_id"]) {
    const res = await batch(who, randomUUID(), 0, "games", [{ ...game(1), [column]: other.workspaceId }]);
    assert.equal(res.status, 422, column);
    assert.match(res.type, /problem\+json/);
  }
  assert.equal(await count("import_staging"), 0);
});

t("only the library's own tables and columns, with their types, are accepted", async () => {
  await wipe();
  const who = person();
  const bad: [string, unknown][] = [
    ["users", [{ id: hex("a", 1) }]],
    ["library_import", [{}]],
    ["import_staging", [{}]],
    ["games; drop table roninarc.games", [game(1)]],
    ["games", [{ ...game(1), extra: 1 }]],
    ["games", [(({ title: _gone, ...rest }) => rest)(game(1))]],
    ["games", [game(1, { title: 5 })]],
    ["games", [game(1, { title: null })]],
    ["games", [game(1, { id: "nope" })]],
    ["games", [game(1, { prior_minutes: 1.5 })]],
    ["games", [game(1, { prior_minutes: 3_000_000_000 })]],
    ["games", [game(1, { custom: "yes" })]],
    ["games", [game(1, { tags: [1] })]],
    ["games", [game(1, { artwork: "x" })]],
    ["games", [game(1, { updated_at: "tomorrow" })]],
    ["games", [game(1, { updated_at: "2026-13-45T00:00:00+00:00" })]],
    ["games", [game(1, { title: "a\u0000b" })]],
    ["games", JSON.stringify([game(1)]).replace('{"id"', '{"__proto__":{},"id"')],
    ["games", "{}"],
    ["games", "[1]"],
    ["games", "not json"],
    ["games", []],
    ["profile", [{ ...profile, providers: [] }]],
    ["profile", [{ ...profile, providers: { epic: "token" } }]],
    ["profile", [profile, profile]],
  ];
  for (const [table, rows] of bad) {
    const res = await batch(who, randomUUID(), 0, table, rows);
    assert.ok(res.status === 422 || res.status === 400, `case ${bad.findIndex((b) => b[1] === rows)} ${table} -> ${res.status} ${JSON.stringify(res.body)}`);
    assert.match(res.type, /problem\+json/);
    assert.ok(!JSON.stringify(res.body).includes("secret"));
  }
  assert.equal((await post(who, "batch", { runId: "x", seq: 0, table: "games", rows: "[]" })).status, 400);
  assert.equal((await batch(who, randomUUID(), -1, "games", [game(1)])).status, 400);
  assert.equal((await batch(who, randomUUID(), 1e9, "games", [game(1)])).status, 400);
  assert.equal(await count("import_staging"), 0);
});

t("a batch and a run have size limits", async () => {
  await wipe();
  const who = person();
  const many = Array.from({ length: 1001 }, (_, i) => note(1, hex("a", 1), { id: i.toString(16).padStart(24, "0") }));
  assert.equal((await batch(who, randomUUID(), 0, "notes", many)).status, 413);
  assert.equal((await batch(who, randomUUID(), 0, "notes", [note(1, hex("a", 1), { content: "x".repeat(960_000) })])).status, 413);
  const runId = randomUUID();
  assert.equal((await batch(who, runId, 0, "notes", [note(1)])).status, 200);
  await admin("update roninarc.import_staging set row_count = 500000");
  assert.equal((await batch(who, runId, 1, "notes", [note(2)])).status, 413);
});

t("a repeated batch changes nothing; the same number with other rows is refused; a new run replaces the old one", async () => {
  await wipe();
  const who = person();
  const runId = randomUUID();
  assert.equal((await batch(who, runId, 0, "games", [game(1)])).status, 200);
  const again = await batch(who, runId, 0, "games", [game(1)]);
  assert.equal(again.status, 200);
  assert.equal(await count("import_staging"), 1);
  const other = await batch(who, runId, 0, "games", [game(2)]);
  assert.equal(other.status, 409);
  assert.equal(other.body.code, "batch_conflict");
  const status = await hina!.call(who, "GET", `/import/status?runId=${runId}`);
  assert.deepEqual(status.body.Data.received, [0]);
  assert.equal(status.body.Data.imported, null);
  assert.equal(status.body.Data.empty, true);
  assert.ok(status.body.Data.columns.games.includes("exe_path") && !status.body.Data.columns.games.includes("user_id"));
  await batch(who, randomUUID(), 0, "games", [game(2)]);
  assert.equal(await count("import_staging"), 1);
  assert.deepEqual((await hina!.call(who, "GET", `/import/status?runId=${runId}`)).body.Data.received, []);
});

t("commit writes the whole run at once for the signed-in person, empties staging and happens once", async () => {
  await wipe();
  const who = person();
  const manifest = await upload(who, library());
  await nothingImported(who);
  const dry = await commit(who, { ...manifest, dryRun: true });
  assert.equal(dry.body.Data?.status, "dry_run", JSON.stringify(dry.body));
  await nothingImported(who);
  const done = await commit(who, manifest);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.Data.status, "imported");
  assert.equal(await count("games", who), 2);
  assert.equal(await count("import_staging"), 0);
  const rows = await admin("select * from roninarc.games");
  assert.ok(rows.every((r) => r.user_id === who.userId && r.workspace_id === who.workspaceId));
  assert.equal((await admin("select providers from roninarc.profile"))[0].providers.epic.refreshToken, "epic-refresh-secret");
  assert.ok(!JSON.stringify([done.body, hina!.logged]).includes("secret"), "no row value in an answer or a log line");

  const again = await commit(who, manifest);
  assert.equal(again.body.Data.status, "already_imported");
  const late = await batch(who, randomUUID(), 0, "games", [game(3)]);
  assert.equal(late.status, 409);
  assert.equal(late.body.code, "already_imported");
  await admin("delete from roninarc.games");
  assert.equal((await commit(who, manifest)).body.Data.status, "already_imported", "even after the library was emptied");
  assert.equal((await hina!.call(who, "GET", "/import/status")).body.Data.imported.tables.find((r: any) => r.table === "games").rows, 2);
});

t("a manifest that does not match what is staged changes nothing", async () => {
  await wipe();
  const who = person();
  const manifest = await upload(who, library());
  const alter = (table: string, patch: object) => ({ ...manifest, tables: manifest.tables.map((r) => (r.table === table ? { ...r, ...patch } : r)) });
  for (const [name, wrong, status] of [
    ["count", alter("games", { rows: 3 }), 422],
    ["checksum", alter("notes", { checksum: "0".repeat(32) }), 422],
    ["profile", alter("profile", { checksum: "0".repeat(32) }), 422],
    ["a table missing", { ...manifest, tables: manifest.tables.slice(1) }, 400],
    ["a table twice", { ...manifest, tables: [...manifest.tables, manifest.tables[0]] }, 400],
    ["batches short", { ...manifest, batches: manifest.batches + 1 }, 409],
    ["unknown member", { ...manifest, userId: who.userId }, 400],
  ] as const) {
    const res = await commit(who, wrong);
    assert.equal(res.status, status, `${name}: ${JSON.stringify(res.body)}`);
    assert.match(res.type, /problem\+json/);
    await nothingImported(who);
  }
  assert.equal((await commit(who, manifest)).body.Data.status, "imported");
});

t("every reference has to point at a game or collection of the same run", async () => {
  await wipe();
  const who = person();
  const elsewhere = hex("a", 7);
  const session = { id: hex("c", 1), game_id: elsewhere, started_at: at, ended_at: null, duration_minutes: 1, manual: false, precision: "day", ...stamps };
  const activity = { id: hex("3", 1), type: "x", message: "y", game_id: null, collection_id: hex("f", 1), ...stamps };
  const collection = { id: hex("f", 2), name: "n", description: "", game_ids: [hex("a", 1), elsewhere], ...stamps };
  const review = { id: hex("e", 1), game_id: elsewhere, rating: 5, review_text: "", ...stamps };
  for (const extra of [{ notes: [note(1, elsewhere)] }, { play_sessions: [session] }, { reviews: [review] }, { activities: [activity] }, { activities: [{ ...activity, game_id: elsewhere, collection_id: null }] }, { collections: [collection] }]) {
    const res = await commit(who, await upload(who, { ...library(), ...extra }));
    assert.equal(res.status, 422, JSON.stringify([extra, res.body]));
    assert.equal(res.body.code, "unresolved_reference");
    await nothingImported(who);
  }
});

t("another workspace can neither see a run nor use it, and an id it already holds fails without saying whose", async () => {
  await wipe();
  const alice = person();
  const mallory = person();
  const manifest = await upload(alice, library());

  assert.deepEqual((await hina!.call(mallory, "GET", `/import/status?runId=${manifest.runId}`)).body.Data.received, []);
  const stolen = await commit(mallory, manifest);
  assert.equal(stolen.status, 409);
  assert.equal(stolen.body.code, "incomplete_upload");
  assert.equal((await hina!.call(mallory, "DELETE", "/import")).status, 200);
  assert.equal(await count("import_staging", alice), manifest.batches, "another workspace's abandon leaves it");
  // The same run id and number in another workspace is its own batch.
  assert.equal((await batch(mallory, manifest.runId, 0, "games", [game(9)])).status, 200);
  assert.equal((await commit(alice, manifest)).body.Data.status, "imported");

  // Mallory sends rows whose ids are Alice's: a game id, and a note on her game.
  const taken = await commit(mallory, await upload(mallory, { games: [game(1, { title: "Mine now" })], profile: [profile] }));
  assert.equal(taken.status, 409, JSON.stringify(taken.body));
  assert.equal(taken.body.code, "rows_rejected");
  assert.ok(!JSON.stringify(taken.body).match(/aaaa|games_pkey|Game 1|already exists/i), JSON.stringify(taken.body));
  const onHers = await commit(mallory, await upload(mallory, { games: [game(5)], notes: [note(5, hex("a", 1))], profile: [profile] }));
  assert.equal(onHers.body.code, "unresolved_reference");
  await nothingImported(mallory);
  assert.equal((await admin("select title from roninarc.games where id = $1", [hex("a", 1)]))[0].title, "Game 1");
  assert.equal(await count("games", alice), 2);
});

t("a workspace that already holds data is left alone", async () => {
  await wipe();
  const who = person();
  await hina!.call(who, "POST", "/game/add", { title: "Added in Hina", tags: [], custom: true });
  assert.equal((await hina!.call(who, "GET", "/import/status")).body.Data.empty, false);
  const res = await commit(who, await upload(who, library()));
  assert.equal(res.status, 409);
  assert.equal(res.body.code, "target_not_empty");
  assert.equal(await count("games", who), 1);
  assert.equal(await count("notes", who), 0);
});

t("rows that change on the way in fail verification and nothing is kept", async () => {
  await wipe();
  await admin(`create function roninarc.tamper() returns trigger language plpgsql as $$ begin new.content := new.content || '!'; return new; end $$;
               create trigger tamper before insert on roninarc.notes for each row execute function roninarc.tamper()`);
  try {
    const who = person();
    const res = await commit(who, await upload(who, library()));
    assert.equal(res.body.code, "verification_failed", JSON.stringify(res.body));
    assert.match(res.body.detail, /notes/);
    await nothingImported(who);
  } finally {
    await admin("drop function roninarc.tamper() cascade");
  }
});

t("an unexpected database failure is answered and logged without any row value", async () => {
  await wipe();
  await admin(`create function roninarc.boom() returns trigger language plpgsql as $$ begin raise exception 'bad value %', new.content using errcode = 'XX000'; end $$;
               create trigger boom before insert on roninarc.notes for each row execute function roninarc.boom()`);
  try {
    const who = person();
    const res = await commit(who, await upload(who, library()));
    assert.equal(res.status, 500);
    assert.ok(!JSON.stringify([res.body, hina!.logged]).includes("secret-note-text"));
    await nothingImported(who);
  } finally {
    await admin("drop function roninarc.boom() cascade");
  }
});

t("staged rows go when abandoned, and when a day old", async () => {
  await wipe();
  const who = person();
  await upload(who, library());
  assert.equal((await hina!.call(who, "DELETE", "/import")).status, 200);
  assert.equal(await count("import_staging"), 0);

  const manifest = await upload(who, library());
  await admin("update roninarc.import_staging set created_at = now() - interval '25 hours'");
  assert.deepEqual((await hina!.call(who, "GET", `/import/status?runId=${manifest.runId}`)).body.Data.received, []);
  assert.equal(await count("import_staging"), 0);

  // And without anyone coming back: the module's own hourly job.
  await upload(who, library());
  const fresh = person();
  await upload(fresh, library());
  await admin("update roninarc.import_staging set created_at = now() - interval '25 hours' where workspace_id = $1", [who.workspaceId]);
  await hina!.schedules.get("import-staging-sweep")!();
  assert.equal(await count("import_staging", who), 0);
  assert.ok((await count("import_staging", fresh)) > 0);
});

/** Every source file the module's entry point pulls in, following relative imports. */
function moduleTree(entry: string, seen = new Set<string>()): Set<string> {
  if (seen.has(entry)) return seen;
  seen.add(entry);
  for (const [, from] of readFileSync(entry, "utf8").matchAll(/(?:from|import\()\s*["'](\.[^"']+)["']/g)) {
    const base = path.resolve(path.dirname(entry), from);
    const file = [`${base}.ts`, path.join(base, "index.ts")].find(existsSync);
    if (file) moduleTree(file, seen);
  }
  return seen;
}

test("what Hina loads holds no standalone sender and reads no environment", () => {
  const src = path.resolve(__dirname, "..", "src");
  const files = [...moduleTree(path.join(src, "hina.ts"))].map((f) => path.relative(src, f).replaceAll("\\", "/"));
  assert.ok(files.includes("hina/import.ts") && files.includes("hina/libraryTables.ts"), "the walk found the importer");
  for (const file of files) {
    assert.ok(!/sendLibrary|importCli|importLibrary/.test(file), file);
    if (file !== "shared/config.ts" && !file.startsWith("generated/")) assert.ok(!/process\.env/.test(readFileSync(path.join(src, file), "utf8").replace(/^\s*(\/\/|\*|\/\*).*$/gm, "")), file);
  }
});
