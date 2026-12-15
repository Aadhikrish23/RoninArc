// The sync wire format is a hard contract (installed PCs and the phone app speak it). test/fixtures/sync-wire-mongo.json was
// captured from the MongoDB-era sync code before the port (docs/postgres-spike/capture-sync-wire-mongo.ts). Every collection's
// documents go through the ported cloud code (push, then pull) and the ported PC code (pull, then what a PC would push), and
// the EJSON must match the fixture: keys, {$oid}/{$date} wrapping, absent versus null.
import test from "node:test";
import assert from "node:assert/strict";
import fixture from "./fixtures/sync-wire-mongo.json";
import { initDb, db, closeDb } from "../src/db/client";
import { workspaceIdFor } from "../src/db/workspace";
import { applyPush, pull } from "../src/modules/sync/cloudSync";
import { applyPull } from "../src/modules/sync/localSync";
import { SYNCED } from "../src/modules/sync/syncCollections";
import { fromWire, toWire, wireDate } from "../src/modules/sync/syncWire";
import { testEnv } from "./helpers";

const F = fixture as any;
const USER: string = F.userId;
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/;

async function withDb(run: () => Promise<void>) {
  const { env, cleanup } = await testEnv();
  try {
    await initDb(env);
    await db().user.create({ data: { id: USER, username: "capture", displayName: "Capture", email: "capture@example.com", passwordHash: "x" } });
    await workspaceIdFor(USER);
    await run();
  } finally {
    await closeDb();
    await cleanup();
  }
}

/** The server's own clock values are different every run: check they are well-formed dates, then blank them. */
function blankClocks(doc: any, keys: string[]) {
  const copy = structuredClone(doc);
  for (const k of keys) {
    if (copy[k] === undefined) continue;
    assert.match(copy[k].$date, ISO, `${k} is a {$date} with ISO text`);
    copy[k] = "<server time>";
  }
  return copy;
}
const CLOCKS = ["updatedAt", "_appliedAt"];

test("the fixture covers every synced collection, full and minimal documents", () => {
  assert.deepEqual(Object.keys(F.pushed).sort(), SYNCED.map((c) => c.name).sort());
  assert.ok(F.pushed.games.length >= 3 && F.pushed.collections.length >= 2);
});

test("wireDate writes ISO text and leaves off the .000 of a whole second, like the BSON library did", () => {
  assert.deepEqual(wireDate(new Date("2026-11-30T20:15:00.000Z")), { $date: "2026-11-30T20:15:00Z" });
  assert.deepEqual(wireDate(new Date("2026-12-01T10:00:00.123Z")), { $date: "2026-12-01T10:00:00.123Z" });
});

test("cloud: pushing what a PC sent answers like the Mongo cloud did (accepted, rejected, remapped, deletes)", async () => {
  await withDb(async () => {
    const result = await applyPush(USER, { changes: F.pushed, deletes: [] });
    assert.deepEqual(result, F.pushResult);
  });
});

test("cloud: every pushed document comes back from a pull as the Mongo cloud sent it (with _changedAt and _appliedAt)", async () => {
  await withDb(async () => {
    await applyPush(USER, { changes: F.pushed, deletes: [] });
    const pulled = await pull(USER);
    assert.deepEqual(Object.keys(pulled).sort(), Object.keys(F.pulled).sort());
    assert.deepEqual(Object.keys(pulled.changes).sort(), Object.keys(F.pulled.changes).sort());
    for (const name of Object.keys(F.pulled.changes)) {
      const got = (pulled.changes[name] as any[]).map((d) => ({ ...d })).sort((a, b) => a._id.$oid.localeCompare(b._id.$oid));
      const want = (F.pulled.changes[name] as any[]).slice().sort((a, b) => a._id.$oid.localeCompare(b._id.$oid));
      assert.equal(got.length, want.length, name);
      got.forEach((doc, i) => {
        // The cloud stamps updatedAt and _appliedAt with its own clock, the same value; _changedAt is the device's time.
        assert.deepEqual(doc.updatedAt, doc._appliedAt, `${name}: updatedAt is when the cloud applied it`);
        assert.deepEqual(blankClocks(doc, CLOCKS), blankClocks(want[i], CLOCKS), `${name} ${doc._id.$oid}`);
      });
    }
    assert.deepEqual(pulled.deletes, F.pulled.deletes);
    assert.deepEqual(Object.keys(pulled.user), Object.keys(F.pulled.user));
    assert.equal(pulled.hasMore, false);
    assert.match(pulled.serverTime, ISO);
    assert.match(pulled.cursor, ISO);
  });
});

test("PC: a pull from the cloud is stored, and what the PC pushes next is the document the Mongo PC pushed", async () => {
  await withDb(async () => {
    await applyPull({ changes: F.pulled.changes, deletes: [] });
    for (const coll of SYNCED) {
      const rows: any[] = await (db() as any)[coll.model].findMany({ where: { userId: USER }, orderBy: { id: "asc" } });
      const want = (F.pushed[coll.name] as any[]).slice().sort((a, b) => a._id.$oid.localeCompare(b._id.$oid));
      assert.deepEqual(rows.map((r) => toWire(coll, r)), want, coll.name);
      // The PC's own bookkeeping never goes up: the cloud's times are dropped, the row is marked as synced.
      for (const r of rows) {
        assert.equal(r.changedAt, null);
        assert.equal(r.appliedAt, null);
        assert.equal(+r.syncedUpdatedAt, +r.updatedAt);
      }
    }
  });
});

test("cloud: a stale push gets the cloud's newer copy back, in the wire format of the Mongo cloud", async () => {
  await withDb(async () => {
    await applyPush(USER, { changes: F.pushed, deletes: [] });
    const stale = structuredClone(F.pushed.games[0]);
    stale.updatedAt = { $date: "2020-01-01T00:00:00.000Z" };
    const staleCollection = { ...structuredClone(F.pushed.collections[0]), updatedAt: { $date: "2020-01-01T00:00:00.000Z" } };
    const result = await applyPush(USER, { changes: { games: [stale], collections: [staleCollection] }, deletes: [] });
    assert.deepEqual(Object.keys(result.accepted), []);
    assert.deepEqual(Object.keys(result.rejected).sort(), ["collections", "games"]);
    assert.deepEqual(blankClocks(result.rejected.games[0], CLOCKS), blankClocks(F.rejected.rejected.games[0], CLOCKS));
    assert.deepEqual(blankClocks(result.rejected.collections[0], CLOCKS), blankClocks(F.rejected.rejected.collections[0], CLOCKS));
  });
});

test("cloud: a delete from a PC is accepted, and the cloud hands it out as { coll, id, deletedAt } with plain text", async () => {
  await withDb(async () => {
    await applyPush(USER, { changes: F.pushed, deletes: [] });
    const result = await applyPush(USER, { changes: {}, deletes: [{ coll: "notes", id: "6a0000000000000000000e01", deletedAt: new Date(Date.now() + 1000).toISOString() }] });
    assert.deepEqual(result, F.deletes.pushResult);
    const pulled = await pull(USER);
    assert.equal(pulled.deletes.length, 1);
    assert.deepEqual(Object.keys(pulled.deletes[0]), Object.keys(F.deletes.pulled[0]));
    assert.deepEqual({ ...pulled.deletes[0], deletedAt: "<time>" }, { ...F.deletes.pulled[0], deletedAt: "<time>" });
    assert.match(pulled.deletes[0].deletedAt, ISO);
    // Ids may also come as {$oid} and dates as {$date}, as before.
    const again = await applyPush(USER, { changes: {}, deletes: [{ coll: "reviews", id: { $oid: "6a0000000000000000000d02" } as any, deletedAt: { $date: new Date(Date.now() + 1000).toISOString() } as any }] });
    assert.deepEqual(again.deletesAccepted, ["6a0000000000000000000d02"]);
  });
});

test("cloud: the same game added under another id merges, and the merged copy has the Mongo cloud's shape", async () => {
  await withDb(async () => {
    await applyPush(USER, { changes: F.pushed, deletes: [] });
    const twin = structuredClone(F.pushed.games[0]);
    twin._id = { $oid: "6a0000000000000000000b99" };
    twin.updatedAt = { $date: new Date(Date.now() + 5000).toISOString() };
    const result = await applyPush(USER, { changes: { games: [twin] }, deletes: [] });
    assert.deepEqual(result.remapped, F.merged.remapped);
    assert.deepEqual(Object.keys(result.accepted), Object.keys(F.merged.accepted));
    const game = (await pull(USER)).changes.games.find((g: any) => g._id.$oid === "6a0000000000000000000b01");
    assert.deepEqual(blankClocks(game, [...CLOCKS, "_changedAt"]), blankClocks(F.mergedGame, [...CLOCKS, "_changedAt"]));
  });
});

test("fromWire drops what the columns don't know and what has the wrong type; absent fields stay absent", () => {
  const games = SYNCED[0];
  const doc = fromWire(games, {
    _id: { $oid: "6a0000000000000000000b01" },
    userId: { $oid: USER },
    title: "T",
    igdbId: "not a number",
    tags: ["a", 1],
    exePath: "C:\\x.exe",
    $where: "1",
    "a.b": 1,
    unknown: true,
    updatedAt: { $date: "2026-12-02T11:30:45.678Z" },
    _changedAt: { $date: { $numberLong: "1700000000000" } },
  });
  assert.equal(doc.id, "6a0000000000000000000b01");
  assert.equal(doc.title, "T");
  assert.equal("igdbId" in doc, false);
  assert.equal("tags" in doc, false);
  assert.equal("exePath" in doc, false, "this-PC-only fields never come off the wire");
  assert.equal("unknown" in doc, false);
  assert.equal(+doc.changedAt, 1700000000000);
});
