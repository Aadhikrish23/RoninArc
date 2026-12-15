import test from "node:test";
import assert from "node:assert/strict";
import { runMigrations } from "../src/db/migrate";
import { withTombstones } from "../src/db/tombstones";
import { memoryClient, ID } from "./helpers";

const USER = ID(1), WS = ID(900);

async function setup() {
  const m = await memoryClient();
  await runMigrations(m.client);
  const db = withTombstones(m.client);
  const note = (n: number, userId = USER) => ({ id: ID(n), userId, workspaceId: WS, gameId: ID(50), content: "n" + n, updatedAt: new Date() });
  return { ...m, db, note };
}

test("deleteMany of 2 notes writes 2 tombstones with coll notes and the row's workspace", async () => {
  const { client, db, note, close } = await setup();
  await client.note.createMany({ data: [note(1), note(2), note(3)] });
  const out = await db.note.deleteMany({ where: { id: { in: [ID(1), ID(2)] } } });
  assert.equal(out.count, 2);
  const t = await client.tombstone.findMany({ orderBy: { docId: "asc" } });
  assert.deepEqual(t.map((x) => [x.coll, x.docId, x.userId, x.workspaceId, x.pushed]), [
    ["notes", ID(1), USER, WS, false],
    ["notes", ID(2), USER, WS, false],
  ]);
  assert.ok(t.every((x) => /^[0-9a-f]{24}$/.test(x.id) && Math.abs(x.deletedAt.getTime() - Date.now()) < 60_000));
  assert.equal(await client.note.count(), 1);
  await close();
});

test("delete of one game writes one tombstone in the games collection", async () => {
  const { client, db, close } = await setup();
  await client.game.create({ data: { id: ID(7), userId: USER, workspaceId: WS, title: "G", updatedAt: new Date() } });
  const deleted = await db.game.delete({ where: { id: ID(7) } });
  assert.equal(deleted.title, "G");
  const t = await client.tombstone.findMany();
  assert.deepEqual(t.map((x) => [x.coll, x.docId]), [["games", ID(7)]]);
  await close();
});

test("every tombstoned model maps to its collection name", async () => {
  const { client, db, close } = await setup();
  const base = { userId: USER, workspaceId: WS, updatedAt: new Date() };
  await client.collection.create({ data: { id: ID(1), name: "c", ...base } });
  await client.review.create({ data: { id: ID(2), gameId: ID(50), rating: 7.5, ...base } });
  await client.playSession.create({ data: { id: ID(3), gameId: ID(50), startedAt: new Date(), ...base } });
  await client.activity.create({ data: { id: ID(4), type: "t", message: "m", ...base } });
  await client.recommendationFeedback.create({ data: { id: ID(5), igdbId: 5, ...base } });
  await db.collection.deleteMany({});
  await db.review.deleteMany({});
  await db.playSession.deleteMany({});
  await db.activity.deleteMany({});
  await db.recommendationFeedback.deleteMany({});
  const t = await client.tombstone.findMany({ orderBy: { docId: "asc" } });
  assert.deepEqual(t.map((x) => x.coll), ["collections", "reviews", "playSessions", "activities", "feedback"]);
  await close();
});

test("deleting a model that is not synced writes no tombstone", async () => {
  const { client, db, close } = await setup();
  await client.user.create({ data: { id: ID(1), username: "u", passwordHash: "x" } });
  await db.user.delete({ where: { id: ID(1) } });
  assert.equal(await client.tombstone.count(), 0);
  assert.equal(await client.user.count(), 0);
  await close();
});

test("a failing delete writes no tombstone", async () => {
  const { client, db, note, close } = await setup();
  await client.note.create({ data: note(1) });
  await assert.rejects(db.note.delete({ where: { id: ID(2) } })); // no such row
  assert.equal(await client.tombstone.count(), 0);
  assert.equal(await client.note.count(), 1);
  await close();
});

test("deleteMany that matches nothing writes nothing", async () => {
  const { client, db, close } = await setup();
  const out = await db.note.deleteMany({ where: { userId: ID(77) } });
  assert.equal(out.count, 0);
  assert.equal(await client.tombstone.count(), 0);
  await close();
});

test("a big deleteMany (1,200 rows) leaves 1,200 tombstones", async () => {
  const { pg, client, db, close } = await setup();
  await pg.exec(
    `insert into roninarc.notes (id, user_id, workspace_id, game_id, content, updated_at)
     select lpad(to_hex(g), 24, '0'), '${USER}', '${WS}', '${ID(50)}', 'x', now() from generate_series(1, 1200) g`,
  );
  const out = await db.note.deleteMany({ where: { userId: USER } });
  assert.equal(out.count, 1200);
  assert.equal(await client.tombstone.count(), 1200);
  await close();
});

test("deletes made inside an outer transaction work and roll back with it", async () => {
  const { client, db, note, close } = await setup();
  await client.note.createMany({ data: [note(1), note(2)] });
  await db.$transaction(async (tx) => {
    await tx.note.deleteMany({ where: { id: ID(1) } });
  });
  assert.equal(await client.tombstone.count(), 1);
  await assert.rejects(
    db.$transaction(async (tx) => {
      await tx.note.deleteMany({ where: { id: ID(2) } });
      throw new Error("abort");
    }),
  );
  assert.equal(await client.note.count(), 1, "rolled back");
  assert.equal(await client.tombstone.count(), 1, "tombstone rolled back with it");
  await close();
});

test("a synced delete inside a batch $transaction([...]) is refused with a clear message and deletes nothing", async () => {
  const { client, db, note, close } = await setup();
  await client.note.create({ data: note(1) });
  await assert.rejects(db.$transaction([db.note.deleteMany({ where: { id: ID(1) } })]), /callback form/);
  assert.equal(await client.note.count(), 1);
  assert.equal(await client.tombstone.count(), 0);
  await close();
});

test("deleteMany with limit is refused with a clear message and deletes nothing", async () => {
  const { client, db, note, close } = await setup();
  await client.note.createMany({ data: [note(1), note(2), note(3)] });
  await assert.rejects(db.note.deleteMany({ where: { userId: USER }, limit: 1 } as any), /deleteMany with `limit` is not supported on synced models/);
  await assert.rejects(db.$transaction(async (tx) => tx.note.deleteMany({ where: { userId: USER }, limit: 1 } as any)), /not supported/);
  assert.equal(await client.note.count(), 3);
  assert.equal(await client.tombstone.count(), 0);
  // The same call on a model that is not synced is not affected.
  await client.user.createMany({ data: [{ id: ID(1), username: "a", passwordHash: "x" }, { id: ID(2), username: "b", passwordHash: "x" }] });
  assert.equal((await db.user.deleteMany({ limit: 1 } as any)).count, 1);
  await close();
});

test("delete with select returns only the selected fields and still writes the tombstone", async () => {
  const { client, db, note, close } = await setup();
  await client.note.create({ data: note(1) });
  const deleted = await db.note.delete({ where: { id: ID(1) }, select: { content: true } });
  assert.deepEqual(deleted, { content: "n1" });
  const t = await client.tombstone.findMany();
  assert.deepEqual(t.map((x) => [x.coll, x.docId, x.userId, x.workspaceId]), [["notes", ID(1), USER, WS]]);
  await close();
});

test("two deleteMany calls racing for the same rows leave exactly one tombstone per row", async () => {
  const { pg, client, db, close } = await setup();
  await pg.exec(
    `insert into roninarc.notes (id, user_id, workspace_id, game_id, content, updated_at)
     select lpad(to_hex(g), 24, '0'), '${USER}', '${WS}', '${ID(50)}', 'x', now() from generate_series(1, 3000) g`,
  );
  for (let round = 0; round < 3; round++) {
    const [a, b] = await Promise.all([db.note.deleteMany({ where: { userId: USER } }), db.note.deleteMany({ where: { userId: USER } })]);
    assert.equal(a.count + b.count, round === 0 ? 3000 : 0, "every row is deleted by exactly one of the calls");
    if (round === 0) {
      assert.equal(await client.tombstone.count(), 3000, "one tombstone per deleted row, none doubled");
      assert.equal((await client.tombstone.groupBy({ by: ["docId"], _count: true })).length, 3000);
    }
  }
  await close();
});
