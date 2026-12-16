// The one-time Mongo -> Postgres importer, on a made-up dump (test/fixtures/mongo-dump: nothing in it is real data).
// The fixture is canonical EJSON, one file per collection, the format of the 15 Dec backup.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import jwt from "jsonwebtoken";
import { initDb, db, closeDb } from "../src/db/client";
import { isId } from "../src/db/ids";
import { ALREADY_IMPORTED, COLLECTIONS, EmptySourceError, TABLES, arrayLiteral, dryRunFromMongo, emptySourceMessage, importFromMongo, importStatus, redactSecrets, type ImportReport } from "../src/db/importMongo";
import { loginUser } from "../src/modules/auth/authService";
import { testEnv } from "./helpers";

process.env.JWT_SECRET ||= "unit-test-secret";
delete process.env.CLOUD_API_URL;

const DUMP = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "mongo-dump");
const PASSWORD = "Fixture-pass-77";
const hex = (n: number) => n.toString(16).padStart(24, "0");
const [OWNER, LEGACY] = [hex(0xa1), hex(0xa2)];

/** `cloud`: the sign-in test must not reach for a RoninArc Cloud (the fixture's sync link points at a dead local port anyway). */
async function withDb(run: () => Promise<void>, { cloud = false } = {}) {
  const { env, cleanup } = await testEnv();
  const before = process.env.CLOUD_MODE;
  if (cloud) process.env.CLOUD_MODE = "true";
  try {
    await initDb(env);
    await run();
  } finally {
    if (before === undefined) delete process.env.CLOUD_MODE;
    else process.env.CLOUD_MODE = before;
    await closeDb();
    await cleanup();
  }
}

const rows = (sql: string, ...params: unknown[]) => db().$queryRawUnsafe<any[]>(sql, ...params);
const fixtureCounts = () => Object.fromEntries(COLLECTIONS.map((name) => [name, JSON.parse(fs.readFileSync(path.join(DUMP, `${name}.ejson`), "utf8")).length as number]));

/** Every table the importer writes (and workspaces and the marker), with its row count: "nothing changed" is this staying the same. */
async function snapshot() {
  const out: Record<string, number> = {};
  for (const table of [...TABLES.map((t) => t.table), "workspaces", "meta"]) out[table] = Number((await rows(`SELECT count(*)::int AS n FROM roninarc.${table}`))[0].n);
  return out;
}

const importDump = (dir = DUMP, opts: Parameters<typeof importFromMongo>[2] = {}) => importFromMongo({ kind: "dump", dir }, db(), opts);

test("imports every collection of the fixture with matching counts", () =>
  withDb(async () => {
    assert.equal(await importStatus(db()), "none");
    const expected = fixtureCounts();
    const report: ImportReport = await importDump();
    assert.deepEqual(Object.keys(report.counts).sort(), [...COLLECTIONS].sort());
    for (const name of COLLECTIONS) assert.deepEqual(report.counts[name], { source: expected[name], imported: expected[name] }, name);
    assert.equal(expected.users, 2);
    assert.equal(expected.gamelibraries, 5);
    assert.ok(report.durationMs >= 0);
    const snap = await snapshot();
    for (const def of TABLES) assert.equal(snap[def.table], expected[def.coll], def.table);
    assert.equal(snap.workspaces, 2, "one personal workspace per account");
    assert.equal(snap.meta, 1);
    assert.equal(await importStatus(db()), "done");
    const marker = (await rows(`SELECT value FROM roninarc.meta WHERE key = 'mongo_import'`))[0].value;
    assert.equal(marker.source, "dump");
    assert.equal(marker.counts.gamelibraries, 5);
  }));

test("keeps ids, the empty email, both duplicate-igdbId games, the exePath and the synced mark", () =>
  withDb(async () => {
    await importDump();
    // ids are the old 24-hex values, unchanged
    const users = await rows(`SELECT id, username, email, personal_workspace_id FROM roninarc.users ORDER BY id`);
    assert.deepEqual(users.map((u) => u.id), [OWNER, LEGACY]);
    assert.equal(users[1].email, "", "the legacy account keeps its empty email");
    assert.equal(users[0].email, "fixture.owner@example.test");
    // each account has its own personal workspace, and its rows carry it
    for (const user of users) {
      assert.ok(isId(user.personal_workspace_id));
      const ws = (await rows(`SELECT owner_user_id FROM roninarc.workspaces WHERE id = $1`, user.personal_workspace_id))[0];
      assert.equal(ws.owner_user_id, user.id);
    }
    const games = await rows(`SELECT * FROM roninarc.games ORDER BY id`);
    assert.equal(games.length, 5);
    assert.deepEqual(games.map((g) => g.id), [1, 2, 3, 4, 5].map((n) => hex(0xb0 + n)));
    const twins = games.filter((g) => g.user_id === OWNER && g.igdb_id === 2002);
    assert.equal(twins.length, 2, "both games with the same igdbId survive");
    const quest = games[0];
    assert.equal(quest.exe_path, "C:\\Games\\Fixture Quest\\quest.exe");
    assert.equal(quest.synced_updated_at.toISOString(), "2026-03-05T10:00:00.123Z");
    assert.equal(quest.prior_minutes, 90);
    assert.equal(quest.community_rating, 87.5);
    assert.equal(quest.playtime, 12.5);
    assert.equal(quest.critic_score, 80);
    assert.equal(quest.workspace_id, users[0].personal_workspace_id);
    assert.equal(games[4].workspace_id, users[1].personal_workspace_id);
    assert.equal(quest.created_at.toISOString(), "2026-03-01T10:00:00.123Z");
    assert.equal(quest.updated_at.toISOString(), "2026-03-05T10:00:00.123Z");
    // nested objects are JSON, their dates ISO strings
    assert.deepEqual(quest.artwork, { selectedSource: "igdb", sources: { igdb: "https://img.example.test/q.jpg" } });
    assert.equal(quest.metadata_state.lastAttempt, "2026-03-03T10:00:00.123Z");
    assert.equal(games[3].providers.epic.syncedAt, "2026-03-03T10:00:00.123Z");
    // a game without the sync mark has none; missing arrays are empty, not NULL
    assert.equal(games[1].synced_updated_at, null);
    assert.deepEqual(games[1].tags, []);
    // arrays with quotes, commas, braces and backslashes round-trip
    assert.deepEqual(games[3].tags, ['Say "hi"', "back\\slash", "a, b", "{curly}", ""]);
    assert.equal(games[3].title, 'Odd "Quoted" \\ Title, {braces}');
    // the user's nested provider data and the sync link
    const owner = (await rows(`SELECT * FROM roninarc.users WHERE id = $1`, OWNER))[0];
    assert.equal(owner.providers.epic.accessTokenExpiresAt, "2026-03-04T10:00:00.123Z");
    assert.deepEqual(owner.providers.steam.extraAppIds, [10, 20, 30]);
    assert.equal(owner.tokens_valid_after.toISOString(), "2026-03-02T10:00:00.123Z");
    assert.equal((await rows(`SELECT providers FROM roninarc.users WHERE id = $1`, LEGACY))[0].providers, null);
    const link = (await rows(`SELECT * FROM roninarc.sync_links`))[0];
    assert.equal(link.user_id, OWNER);
    assert.equal(link.cloud_url, "http://127.0.0.1:1");
    assert.equal(link.cursor, null);
    // the other collections
    assert.equal(Number((await rows(`SELECT rating FROM roninarc.reviews`))[0].rating), 7.5);
    const note = (await rows(`SELECT * FROM roninarc.notes`))[0];
    assert.equal(note.changed_at.toISOString(), "2026-03-05T10:00:00.123Z", "_changedAt -> changed_at");
    assert.equal(note.applied_at.toISOString(), "2026-03-05T10:00:00.123Z", "_appliedAt -> applied_at");
    assert.deepEqual((await rows(`SELECT game_ids FROM roninarc.collections`))[0].game_ids, [hex(0xb1), hex(0xb2), hex(0xdead)]);
    assert.equal((await rows(`SELECT count(*)::int AS n FROM roninarc.epic_ownerships WHERE catalog_item_id IS NULL`))[0].n, 1);
    const tomb = (await rows(`SELECT * FROM roninarc.tombstones`))[0];
    assert.deepEqual([tomb.id, tomb.coll, tomb.doc_id, tomb.user_id, tomb.pushed], [hex(0xe8), "games", hex(0xbeef), OWNER, false]);
    assert.equal(tomb.workspace_id, owner.personal_workspace_id);
    const token = (await rows(`SELECT token, user_id FROM roninarc.refresh_tokens`))[0];
    assert.equal(token.token, "f".repeat(64), "stored refresh-token hashes are copied as they are");
  }));

test("reports references that point nowhere and fields without a column, and imports those rows anyway", () =>
  withDb(async () => {
    const report = await importDump();
    assert.equal(report.danglingRefs["playsessions.gameId -> gamelibraries"], 1);
    assert.equal(report.danglingRefs["collections.gameIds[] -> gamelibraries"], 1);
    assert.equal(report.danglingRefs["activities.collectionId -> collections"], undefined, "the activity's collection exists");
    assert.equal((await rows(`SELECT count(*)::int AS n FROM roninarc.play_sessions WHERE game_id = $1`, hex(0xdead)))[0].n, 1);
    const note = report.warnings.find((w) => w.startsWith("gamelibraries: fields with no column"));
    assert.ok(note?.includes("metacritic") && note.includes("rawgRating"), note);
    assert.ok(!report.warnings.some((w) => w.includes("__v")), "the Mongoose version counter is silently dropped");
  }));

test("a second run refuses and changes nothing @negative", () =>
  withDb(async () => {
    await importDump();
    const before = await snapshot();
    const marker = await rows(`SELECT value, updated_at FROM roninarc.meta`);
    await assert.rejects(importDump(), new RegExp(ALREADY_IMPORTED));
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(await rows(`SELECT value, updated_at FROM roninarc.meta`), marker);
  }));

test("a failure halfway leaves no imported rows and no marker, and a rerun succeeds @negative", () =>
  withDb(async () => {
    const empty = await snapshot();
    // 2 rows per INSERT and a failure after 9 rows: it dies inside the games table, after users and tokens were written
    await assert.rejects(importDump(DUMP, { failAfter: 9, batchSize: 2 }), /injected failure/);
    assert.deepEqual(await snapshot(), empty, "every table is back to how it was, workspaces and marker included");
    assert.equal(await importStatus(db()), "none");
    const report = await importDump();
    for (const name of COLLECTIONS) assert.equal(report.counts[name].imported, report.counts[name].source, name);
    assert.equal(await importStatus(db()), "done");
  }));

test("a conversion error names the collection, the field and the document's _id, never its content @negative", () =>
  withDb(async () => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-badimport-"));
    try {
      for (const name of fs.readdirSync(DUMP)) fs.copyFileSync(path.join(DUMP, name), path.join(copy, name));
      const games = JSON.parse(fs.readFileSync(path.join(copy, "gamelibraries.ejson"), "utf8"));
      const secretWords = "SECRET-CONTENT-NOT-A-NUMBER";
      games[1].communityRating = secretWords;
      fs.writeFileSync(path.join(copy, "gamelibraries.ejson"), JSON.stringify(games));
      const wantedId = games[1]._id.$oid.toLowerCase();
      const error = await importDump(copy).then(
        () => assert.fail("the import should have failed"),
        (e: Error) => e,
      );
      assert.match(error.message, /gamelibraries\.communityRating \(document [0-9a-f]{24}\): not a number/);
      assert.ok(error.message.includes(wantedId), "the message carries the document's _id");
      assert.ok(!error.message.includes(secretWords), "the message does not carry the value");
      assert.equal(await importStatus(db()), "none");
    } finally {
      fs.rmSync(copy, { recursive: true, force: true });
    }
  }));

test("a clash with rows already in the database rolls everything back @negative", () =>
  withDb(async () => {
    // an existing account with the same user name (an index the import would break)
    await db().user.create({ data: { id: hex(0x99), username: "legacyfixture", passwordHash: "x" } });
    const before = await snapshot();
    await assert.rejects(importDump());
    assert.deepEqual(await snapshot(), before);
    assert.equal(await importStatus(db()), "none");
  }));

test("rows whose owner has no account still import, with a workspace of their own", () =>
  withDb(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-import-"));
    try {
      for (const file of fs.readdirSync(DUMP)) fs.copyFileSync(path.join(DUMP, file), path.join(dir, file));
      const orphan = hex(0xf00d);
      fs.writeFileSync(
        path.join(dir, "notes.ejson"),
        JSON.stringify([
          ...JSON.parse(fs.readFileSync(path.join(DUMP, "notes.ejson"), "utf8")),
          { _id: { $oid: hex(0xf1) }, userId: { $oid: orphan }, gameId: { $oid: hex(0xb1) }, content: "Orphan", createdAt: { $date: "2026-03-01T00:00:00Z" }, updatedAt: { $date: "2026-03-01T00:00:00Z" } },
        ]),
      );
      const report = await importDump(dir);
      assert.deepEqual(report.counts.notes, { source: 2, imported: 2 });
      assert.equal(report.danglingRefs["notes.userId -> users"], 1);
      assert.ok(report.warnings.some((w) => w.includes("no account")));
      const note = (await rows(`SELECT user_id, workspace_id FROM roninarc.notes WHERE id = $1`, hex(0xf1)))[0];
      assert.equal(note.user_id, orphan);
      assert.equal((await rows(`SELECT owner_user_id FROM roninarc.workspaces WHERE id = $1`, note.workspace_id))[0].owner_user_id, orphan);
      assert.equal(Number((await snapshot()).workspaces), 3);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }));

test("the imported user can sign in with the same password", () =>
  withDb(
    async () => {
      await importDump();
      const result = await loginUser("Fixture.Owner@example.test", PASSWORD);
      assert.equal(result.userdata.email, "fixture.owner@example.test");
      assert.equal((jwt.verify(result.accessToken, process.env.JWT_SECRET!) as { id: string }).id, OWNER);
      const issued = await rows(`SELECT workspace_id FROM roninarc.refresh_tokens WHERE user_id = $1`, OWNER);
      assert.equal(issued.length, 2, "the imported token and the new one");
      assert.equal(new Set(issued.map((t) => t.workspace_id)).size, 1, "both in the account's personal workspace");
      await assert.rejects(loginUser("fixture.owner@example.test", "not the password"), (e) => (e as { statusCode?: number }).statusCode === 401);
    },
    { cloud: true },
  ));

test("array literals quote every element; secrets are hidden in error text", () => {
  assert.equal(arrayLiteral([]), "{}");
  assert.equal(arrayLiteral(["a", 'b"c', "d\\e", null]), '{"a","b\\"c","d\\\\e",NULL}');
  const uri = "mongodb://someone:s3cret@db.example.test:27017/app";
  assert.equal(redactSecrets(`failed to reach ${uri} (${uri})`, [uri]), "failed to reach <hidden> (<hidden>)");
  assert.ok(!redactSecrets("connect mongodb+srv://u:p@cluster.example.test/x?retryWrites=true timed out", []).includes("p@"));
});

test("a dry run counts every collection like the real import would, with no database at all and nothing written", async () => {
  const report = await dryRunFromMongo({ kind: "dump", dir: DUMP });
  assert.deepEqual(report.counts, fixtureCounts());
  assert.ok(report.sourceBytes > 1000);
  // It converts every row, so a bad value is found by the dry run too, with the real importer's message.
  const bad = fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-dry-"));
  try {
    for (const name of COLLECTIONS) fs.copyFileSync(path.join(DUMP, `${name}.ejson`), path.join(bad, `${name}.ejson`));
    const users = JSON.parse(fs.readFileSync(path.join(bad, "users.ejson"), "utf8"));
    users[0]._id = "not-an-id";
    fs.writeFileSync(path.join(bad, "users.ejson"), JSON.stringify(users));
    const found = await dryRunFromMongo({ kind: "dump", dir: bad });
    assert.deepEqual(found.errors, ["users._id (document with no usable _id): not a 24-character hex id"]);
  } finally {
    fs.rmSync(bad, { recursive: true, force: true });
  }
});

test("a dry run leaves the target database untouched", () =>
  withDb(async () => {
    const before = await snapshot();
    await dryRunFromMongo({ kind: "dump", dir: DUMP });
    assert.deepEqual(await snapshot(), before);
    assert.equal(await importStatus(db()), "none");
  }));

/** The fixture dump in a scratch folder, with extra accounts appended to users.ejson. */
function dumpWithExtraUsers(extra: Array<Record<string, unknown>>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-dup-email-"));
  for (const name of COLLECTIONS) fs.copyFileSync(path.join(DUMP, `${name}.ejson`), path.join(dir, `${name}.ejson`));
  const users = JSON.parse(fs.readFileSync(path.join(dir, "users.ejson"), "utf8"));
  fs.writeFileSync(path.join(dir, "users.ejson"), JSON.stringify([...users, ...extra]));
  return dir;
}
const extraUser = (id: number, email: string) => ({
  _id: { $oid: hex(id) },
  username: `dup.user.${id}`,
  email,
  displayName: `Dup ${id}`,
  passwordHash: "$2b$04$MtcXuBFxlzrEX7ICHw07RuqIu.GIAiDQaCEArn4weIIO6vZfA9wh2",
  createdAt: { $date: "2026-03-01T10:00:00.000Z" },
  updatedAt: { $date: "2026-03-01T10:00:00.000Z" },
});

test("accounts that share an email (ignoring case) import: the lowest id keeps it, the others get none, the warning names ids only", async () => {
  // b2 is listed before b1 on purpose: the order in the file must not decide; the owner's email is repeated by a3 (other case) and a legacy-style "" twice.
  const dir = dumpWithExtraUsers([extraUser(0xb2, "Dup@Example.test"), extraUser(0xb1, "dup@example.TEST"), extraUser(0xa3, "FIXTURE.owner@example.test"), extraUser(0xc1, ""), extraUser(0xc2, "")]);
  try {
    const expected = { ...fixtureCounts(), users: 7 };
    const dry = await dryRunFromMongo({ kind: "dump", dir });
    assert.equal(dry.counts.users, 7);
    const warning = dry.warnings.find((w) => w.includes("shared an email"));
    assert.ok(warning, "the dry run reports it");
    assert.match(warning, new RegExp(`${hex(0xa3)}, ${hex(0xb2)}`));
    assert.ok(!warning.includes(hex(0xb1)) && !warning.includes(hex(0xa1)) && !warning.includes(hex(0xc1)), "only the accounts that lost the email are named");
    assert.ok(!/@|example/i.test(warning.replace(/\(ignoring case\)/, "")), "no email text in the warning");

    await withDb(async () => {
      const report = await importDump(dir);
      for (const name of COLLECTIONS) assert.deepEqual(report.counts[name], { source: expected[name], imported: expected[name] }, name);
      assert.ok(report.warnings.some((w) => w.includes("shared an email") && w.includes(hex(0xb2)) && w.includes(hex(0xa3))));
      const byId = Object.fromEntries((await rows(`SELECT id, email FROM roninarc.users`)).map((u) => [u.id, u.email]));
      assert.equal(byId[OWNER], "fixture.owner@example.test", "the lowest id keeps its email");
      assert.equal(byId[hex(0xa3)], "");
      assert.equal(byId[hex(0xb1)], "dup@example.TEST", "b1 (lower id) keeps it although it is listed after b2");
      assert.equal(byId[hex(0xb2)], "");
      assert.equal(byId[LEGACY], "");
      assert.equal(byId[hex(0xc1)], "");
      assert.equal(byId[hex(0xc2)], "", "two accounts with no email do not clash");
      assert.equal(await importStatus(db()), "done");
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ---- Task 17: the 18 games of the early schema, every error in a dry run, an empty source ---- */

const oid = (n: number) => ({ $oid: hex(n) });
const at = { $date: "2026-03-01T10:00:00Z" };
const NOTE_LEGACY = (n: number) => `${n} game(s) in the old "userid" format were skipped (made before RoninArc Cloud; never shown by 2.x)`;

/** A scratch dump: the fixture's accounts, plus the given collections (the others are left out and read as empty). */
function scratchDump(files: Record<string, unknown[]>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-task17-"));
  fs.copyFileSync(path.join(DUMP, "users.ejson"), path.join(dir, "users.ejson"));
  for (const [name, docs] of Object.entries(files)) fs.writeFileSync(path.join(dir, `${name}.ejson`), JSON.stringify(docs));
  return dir;
}
const game = (id: number, extra: Record<string, unknown>) => ({ _id: oid(id), title: `Game ${id}`, createdAt: at, updatedAt: at, ...extra });
const legacyGame = (id: number) => game(id, { userid: oid(0xa1), status: "playing", exePath: "C:\\old.exe" });

/** Two early-schema games (c1, c2), one normal game (b1), and a collection, activity, playsession, note and review pointing at c1. */
const legacyDump = () =>
  scratchDump({
    gamelibraries: [legacyGame(0xc1), game(0xb1, { userId: oid(0xa1) }), legacyGame(0xc2)],
    collections: [{ _id: oid(0xe3), userId: oid(0xa1), name: "Shelf", gameIds: [oid(0xb1), oid(0xc1), oid(0xc2)], createdAt: at, updatedAt: at }],
    activities: [{ _id: oid(0xe4), userId: oid(0xa1), type: "GAME_ADDED", message: "Added", gameId: oid(0xc1), createdAt: at, updatedAt: at }],
    playsessions: [{ _id: oid(0xd1), userId: oid(0xa1), gameId: oid(0xc1), startedAt: at, durationMinutes: 10, createdAt: at, updatedAt: at }],
    notes: [{ _id: oid(0xd2), userId: oid(0xa1), gameId: oid(0xc2), content: "old note", createdAt: at, updatedAt: at }],
    reviews: [{ _id: oid(0xd3), userId: oid(0xa1), gameId: oid(0xb1), rating: 8, createdAt: at, updatedAt: at }],
  });

test("games in the old lower-case \"userid\" format are skipped: counts read N, skipped K, written N-K, a note, and references to them do not fail", () =>
  withDb(async () => {
    const dir = legacyDump();
    try {
      const report = await importDump(dir);
      assert.deepEqual(report.counts.gamelibraries, { source: 3, imported: 1, skipped: 2 });
      assert.deepEqual(report.counts.users, { source: 2, imported: 2 }, "other collections carry no skipped count");
      assert.ok(report.warnings.includes(NOTE_LEGACY(2)), report.warnings.join(" | "));
      assert.deepEqual((await rows(`SELECT id FROM roninarc.games`)).map((g) => g.id), [hex(0xb1)], "only the normal game was written");
      // Ruling: the schema has no foreign keys and already keeps references to games that do not exist, so these stay as they are.
      assert.equal((await rows(`SELECT count(*)::int AS n FROM roninarc.play_sessions WHERE game_id = $1`, hex(0xc1)))[0].n, 1);
      assert.equal((await rows(`SELECT count(*)::int AS n FROM roninarc.notes WHERE game_id = $1`, hex(0xc2)))[0].n, 1);
      assert.equal((await rows(`SELECT count(*)::int AS n FROM roninarc.activities WHERE game_id = $1`, hex(0xc1)))[0].n, 1);
      assert.deepEqual((await rows(`SELECT game_ids FROM roninarc.collections`))[0].game_ids, [hex(0xb1), hex(0xc1), hex(0xc2)]);
      // they are counted apart from references that were already broken
      assert.equal(report.danglingRefs["playsessions.gameId -> gamelibraries (skipped legacy game)"], 1);
      assert.equal(report.danglingRefs["notes.gameId -> gamelibraries (skipped legacy game)"], 1);
      assert.equal(report.danglingRefs["activities.gameId -> gamelibraries (skipped legacy game)"], 1);
      assert.equal(report.danglingRefs["collections.gameIds[] -> gamelibraries (skipped legacy game)"], 2);
      assert.equal(report.danglingRefs["playsessions.gameId -> gamelibraries"], undefined);
      // the marker records both numbers
      const marker = (await rows(`SELECT value FROM roninarc.meta WHERE key = 'mongo_import'`))[0].value;
      assert.equal(marker.counts.gamelibraries, 1);
      assert.deepEqual(marker.skipped, { gamelibraries: 2 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }));

test("a clean import records no skipped games and adds no skipped count", () =>
  withDb(async () => {
    const report = await importDump();
    assert.ok(!("skipped" in report.counts.gamelibraries));
    assert.ok(!report.warnings.some((w) => w.includes("old \"userid\" format")));
    assert.deepEqual((await rows(`SELECT value FROM roninarc.meta WHERE key = 'mongo_import'`))[0].value.skipped, {});
  }));

test("a game with neither userId nor userid still fails with its collection, field and _id @negative", () =>
  withDb(async () => {
    const dir = scratchDump({ gamelibraries: [legacyGame(0xc1), game(0xb7, {})] });
    try {
      const error = await importDump(dir).then(
        () => assert.fail("should fail"),
        (e: Error) => e,
      );
      assert.equal(error.message, `gamelibraries.userId (document ${hex(0xb7)}): not a 24-character hex id`);
      assert.equal(await importStatus(db()), "none");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }));

test("a dry run reports the skipped games and still lists every error, not only the first @negative", async () => {
  const dir = scratchDump({
    gamelibraries: [legacyGame(0xc1), game(0xb1, { userId: oid(0xa1) }), game(0xb7, {}), game(0xb8, { userId: oid(0xa1), communityRating: "SECRET-TEXT" }), game(0xb9, { userId: "not-an-id" })],
  });
  try {
    const report = await dryRunFromMongo({ kind: "dump", dir });
    assert.deepEqual(report.errors.sort(), [
      `gamelibraries.communityRating (document ${hex(0xb8)}): not a number`,
      `gamelibraries.userId (document ${hex(0xb7)}): not a 24-character hex id`,
      `gamelibraries.userId (document ${hex(0xb9)}): not a 24-character hex id`,
    ]);
    assert.ok(!report.errors.join("").includes("SECRET-TEXT"));
    assert.equal(report.counts.gamelibraries, 5);
    assert.deepEqual(report.skipped, { gamelibraries: 1 });
    assert.ok(report.warnings.includes(NOTE_LEGACY(1)));
    // the real import of the same data stops at the first one and writes nothing
    await withDb(async () => {
      await assert.rejects(importDump(dir), /gamelibraries\./);
      assert.equal(await importStatus(db()), "none");
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a dry run of good data has no errors", async () => {
  const report = await dryRunFromMongo({ kind: "dump", dir: DUMP });
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.skipped, {});
});

test("an empty source: the importer still takes it unless it is told to refuse, and refuses before writing @negative", () =>
  withDb(async () => {
    const dir = scratchDump({});
    fs.rmSync(path.join(dir, "users.ejson"));
    try {
      // the desktop first start: a PC with an empty library must still start, and gets the finished marker
      const report = await importDump(dir);
      assert.deepEqual(Object.values(report.counts).map((n) => n.source + n.imported), COLLECTIONS.map(() => 0));
      assert.equal(await importStatus(db()), "done");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }));

test("with refuseEmptySource an empty source throws EmptySourceError with the database hint and writes nothing @negative", () =>
  withDb(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-task17-empty-"));
    try {
      const before = await snapshot();
      await assert.rejects(importDump(dir, { refuseEmptySource: true }), (e: Error) => e instanceof EmptySourceError && e.message === emptySourceMessage({ kind: "dump", dir }));
      assert.deepEqual(await snapshot(), before);
      assert.equal(await importStatus(db()), "none");
      assert.equal(
        emptySourceMessage({ kind: "uri", uri: "mongodb://u:s3cret@h/x", dbName: "test" }),
        'The database "test" holds no RoninArc data. Check the database name: it is the part after the last "/" in the connection string; with nothing there, MongoDB uses "test".',
      );
      // a source with data is not refused
      await importDump(DUMP, { refuseEmptySource: true });
      assert.equal(await importStatus(db()), "done");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }));
