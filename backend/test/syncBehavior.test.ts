// What the sync code does with the rows: merges, this PC's own fields, deletes that must not echo back, foreign references,
// the daily AI count. (The wire format itself is in syncWire.test.ts; two real servers syncing are in the e2e suite.)
import test from "node:test";
import assert from "node:assert/strict";
import { initDb, db, closeDb } from "../src/db/client";
import { newId } from "../src/db/ids";
import { workspaceIdFor } from "../src/db/workspace";
import { applyPush, pull } from "../src/modules/sync/cloudSync";
import { applyPull, applyRemap } from "../src/modules/sync/localSync";
import { countUse, saveLink, findLink } from "../src/modules/sync/syncStore";
import { wireDate } from "../src/modules/sync/syncWire";
import { testEnv, ID } from "./helpers";

async function withDb(run: () => Promise<void>) {
  const { env, cleanup } = await testEnv();
  try {
    await initDb(env);
    await run();
  } finally {
    await closeDb();
    await cleanup();
  }
}

const makeUser = async (n: number) => {
  const id = ID(n);
  await db().user.create({ data: { id, username: `u-${n}`, passwordHash: "x" } });
  await workspaceIdFor(id);
  return id;
};

const T = (iso: string) => new Date(iso);
const oid = (id: string) => ({ $oid: id });
const at = (iso: string) => wireDate(T(iso));

/** A game row as this PC has it. `synced: true` = the cloud has this version. */
async function localGame(userId: string, id: string, data: Record<string, unknown> = {}, synced = false) {
  const updatedAt = (data.updatedAt as Date) ?? T("2026-12-01T10:00:00.000Z");
  return db().game.create({
    data: { id, userId, workspaceId: await workspaceIdFor(userId), title: "Hades", createdAt: updatedAt, ...data, updatedAt, syncedUpdatedAt: synced ? updatedAt : null } as never,
  });
}

/** A game as the cloud sends it. */
const cloudGame = (userId: string, id: string, extra: Record<string, unknown> = {}, updated = "2026-12-05T10:00:00.000Z") => ({
  _id: oid(id),
  userId: oid(userId),
  title: "Hades",
  createdAt: at("2026-12-01T10:00:00.000Z"),
  updatedAt: at(updated),
  ...extra,
});

test("a pulled twin that merges into a local game keeps this PC's .exe path, rewrites what pointed at it, and leaves no tombstone", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    // Made here offline, not pushed yet, with the game's location; a note and a collection point at it.
    await localGame(user, ID(10), { igdbId: 77, exePath: "C:\\Games\\Hades\\Hades.exe" });
    await db().note.create({ data: { id: ID(20), userId: user, workspaceId: await workspaceIdFor(user), gameId: ID(10), content: "n", updatedAt: T("2026-12-01T10:00:00.000Z") } });
    await db().collection.create({ data: { id: ID(30), userId: user, workspaceId: await workspaceIdFor(user), name: "C", gameIds: [ID(10), ID(11)], updatedAt: T("2026-12-01T10:00:00.000Z") } });

    // The same game, added on the phone under another id, arrives from the cloud.
    await applyPull({ changes: { games: [cloudGame(user, ID(99), { igdbId: 77, progressStatus: "playing" })] }, deletes: [] });

    const games = await db().game.findMany({ where: { userId: user } });
    assert.equal(games.length, 1);
    assert.equal(games[0].id, ID(99));
    assert.equal(games[0].progressStatus, "playing", "the cloud's content");
    assert.equal(games[0].exePath, "C:\\Games\\Hades\\Hades.exe", "this PC's own field");
    assert.equal(games[0].igdbId, 77);
    assert.equal(+games[0].syncedUpdatedAt!, +games[0].updatedAt, "it is the cloud's version: nothing to push");
    assert.equal((await db().note.findUnique({ where: { id: ID(20) } }))!.gameId, ID(99));
    assert.deepEqual((await db().collection.findUnique({ where: { id: ID(30) } }))!.gameIds, [ID(99), ID(11)]);
    assert.equal(await db().tombstone.count(), 0, "a merge is not a delete the cloud should hear");
  });
});

test("two games of one igdbId that the cloud already has stay two games on a new PC (the owner's real data has such a pair)", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    await applyPull({ changes: { games: [cloudGame(user, ID(1), { igdbId: 5, title: "A" }), cloudGame(user, ID(2), { igdbId: 5, title: "B" })] }, deletes: [] });
    const games = await db().game.findMany({ where: { userId: user }, orderBy: { id: "asc" } });
    assert.deepEqual(games.map((g) => g.title), ["A", "B"]);
  });
});

test("a pulled twin is left for the push when the local one was edited later", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    await localGame(user, ID(10), { igdbId: 77, updatedAt: T("2026-12-09T10:00:00.000Z") });
    await applyPull({ changes: { games: [cloudGame(user, ID(99), { igdbId: 77 }, "2026-12-05T10:00:00.000Z")] }, deletes: [] });
    // The cloud's copy isn't written: the push merges the two in the cloud and the answer tells this PC which id won.
    assert.deepEqual((await db().game.findMany({ where: { userId: user } })).map((g) => g.id), [ID(10)]);
  });
});

test("a pulled collection of the same name merges into the local one (one list from both) whichever way it clashes", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    const ws = await workspaceIdFor(user);
    await db().collection.create({ data: { id: ID(30), userId: user, workspaceId: ws, name: "Soulslikes", gameIds: [ID(1), ID(2)], updatedAt: T("2026-12-01T10:00:00.000Z") } });
    const remote = (id: string, gameIds: string[]) => ({ _id: oid(id), userId: oid(user), name: "Soulslikes", gameIds: gameIds.map(oid), createdAt: at("2026-12-01T10:00:00.000Z"), updatedAt: at("2026-12-05T10:00:00.000Z") });
    // Another id, same name: the twin.
    await applyPull({ changes: { collections: [remote(ID(31), [ID(2), ID(3)])] }, deletes: [] });
    let all = await db().collection.findMany({ where: { userId: user } });
    assert.equal(all.length, 1);
    assert.equal(all[0].id, ID(31));
    assert.deepEqual(all[0].gameIds, [ID(2), ID(3), ID(1)]);
    // A second local collection, then the cloud's copy of it is renamed onto the first one's name: also a clash, also merged.
    await db().collection.create({ data: { id: ID(32), userId: user, workspaceId: ws, name: "Other", gameIds: [ID(4)], updatedAt: T("2026-12-01T10:00:00.000Z"), syncedUpdatedAt: T("2026-12-01T10:00:00.000Z") } });
    await applyPull({ changes: { collections: [{ ...remote(ID(32), [ID(5)]), updatedAt: at("2026-12-06T10:00:00.000Z") }] }, deletes: [] });
    all = await db().collection.findMany({ where: { userId: user } });
    assert.equal(all.length, 1);
    assert.equal(all[0].id, ID(32));
    assert.deepEqual(all[0].gameIds.sort(), [ID(1), ID(2), ID(3), ID(5)].sort());
  });
});

test("a delete that came down from the cloud is not pushed back, and a newer local edit survives it", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    await localGame(user, ID(1), {}, true);
    await localGame(user, ID(2), { updatedAt: T("2026-12-09T10:00:00.000Z") }, false); // edited here after the delete
    await applyPull({
      changes: {},
      deletes: [
        { coll: "games", id: ID(1), deletedAt: "2026-12-05T10:00:00.000Z" },
        { coll: "games", id: ID(2), deletedAt: "2026-12-05T10:00:00.000Z" },
      ],
    });
    assert.deepEqual((await db().game.findMany({ where: { userId: user } })).map((g) => g.id), [ID(2)]);
    assert.equal(await db().tombstone.count(), 0);
  });
});

test("a copy coming down for something deleted here (not pushed yet) is not written back", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    await db().tombstone.create({ data: { id: newId(), coll: "games", docId: ID(1), userId: user, workspaceId: await workspaceIdFor(user), deletedAt: T("2026-12-06T10:00:00.000Z"), pushed: false } });
    await applyPull({ changes: { games: [cloudGame(user, ID(1))] }, deletes: [] });
    assert.equal(await db().game.count(), 0);
    // A change made elsewhere after the delete does arrive.
    await applyPull({ changes: { games: [cloudGame(user, ID(1), {}, "2026-12-07T10:00:00.000Z")] }, deletes: [] });
    assert.equal(await db().game.count(), 1);
  });
});

test("a pulled copy never takes the .exe path from the wire, and never loses the one here", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    await localGame(user, ID(1), { exePath: "D:\\mine.exe" }, true);
    await applyPull({ changes: { games: [cloudGame(user, ID(1), { exePath: "C:\\theirs.exe", progressStatus: "completed" })] }, deletes: [] });
    const game = (await db().game.findUnique({ where: { id: ID(1) } }))!;
    assert.equal(game.exePath, "D:\\mine.exe");
    assert.equal(game.progressStatus, "completed");
  });
});

test("a pulled copy replaces the row: what the cloud leaves out goes back to its default", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    await localGame(user, ID(1), { developer: "Supergiant", lastPlayedAt: T("2026-11-01T00:00:00.000Z"), tags: ["RPG"] }, true);
    await applyPull({ changes: { games: [cloudGame(user, ID(1))] }, deletes: [] });
    const game = (await db().game.findUnique({ where: { id: ID(1) } }))!;
    assert.equal(game.developer, "");
    assert.equal(game.lastPlayedAt, null);
    assert.deepEqual(game.tags, []);
  });
});

test("a cloud merge (remap) removes this PC's copy and moves its .exe path to the survivor, or to a stand-in", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    await localGame(user, ID(1), { igdbId: 5, exePath: "C:\\a.exe" });
    await localGame(user, ID(3), { igdbId: 6, exePath: "C:\\c.exe" });
    await db().note.create({ data: { id: ID(20), userId: user, workspaceId: await workspaceIdFor(user), gameId: ID(1), content: "n", updatedAt: T("2026-12-01T10:00:00.000Z") } });
    // The survivor is already here (without a path): it gets this PC's.
    await localGame(user, ID(2), { igdbId: 5 }, true);
    await applyRemap({ coll: "games", from: ID(1), to: ID(2) });
    assert.equal(await db().game.findUnique({ where: { id: ID(1) } }), null);
    assert.equal((await db().game.findUnique({ where: { id: ID(2) } }))!.exePath, "C:\\a.exe");
    assert.equal((await db().note.findUnique({ where: { id: ID(20) } }))!.gameId, ID(2));
    // The survivor isn't here yet: a stand-in under its id, marked synced, holds the path until the pull replaces it.
    await applyRemap({ coll: "games", from: ID(3), to: ID(4) });
    const standIn = (await db().game.findUnique({ where: { id: ID(4) } }))!;
    assert.equal(standIn.exePath, "C:\\c.exe");
    assert.equal(+standIn.syncedUpdatedAt!, +standIn.updatedAt);
    assert.equal(await db().tombstone.count(), 0);
    await applyPull({ changes: { games: [cloudGame(user, ID(4), { igdbId: 6, progressStatus: "playing" })] }, deletes: [] });
    const after = (await db().game.findUnique({ where: { id: ID(4) } }))!;
    assert.equal(after.progressStatus, "playing");
    assert.equal(after.exePath, "C:\\c.exe");
  });
});

test("cloud: references to someone else's documents are dropped, a document pointing only at them is not taken", async () => {
  await withDb(async () => {
    const alice = await makeUser(1);
    const bob = await makeUser(2);
    await localGame(alice, ID(10), { title: "Alice's" });
    await localGame(bob, ID(11), { title: "Bob's" });
    const result = await applyPush(bob, {
      changes: {
        collections: [{ _id: oid(ID(40)), name: "Stolen", gameIds: [oid(ID(10)), oid(ID(11))], updatedAt: at("2026-12-01T10:00:00.000Z") }],
        notes: [{ _id: oid(ID(41)), gameId: oid(ID(10)), content: "mine now", updatedAt: at("2026-12-01T10:00:00.000Z") }],
      },
    });
    assert.deepEqual(Object.keys(result.accepted), ["collections"]);
    assert.deepEqual((await db().collection.findUnique({ where: { id: ID(40) } }))!.gameIds, [ID(11)]);
    assert.equal(await db().note.count(), 0);
  });
});

test("cloud: an id that belongs to another account is ignored, and a future clock is capped at five minutes ahead", async () => {
  await withDb(async () => {
    const alice = await makeUser(1);
    const bob = await makeUser(2);
    await localGame(alice, ID(10), { title: "Alice's" });
    const taken = await applyPush(bob, { changes: { games: [{ _id: oid(ID(10)), title: "pwned", updatedAt: at("2030-01-01T00:00:00.000Z") }] } });
    assert.deepEqual(taken.accepted, {});
    assert.equal((await db().game.findUnique({ where: { id: ID(10) } }))!.title, "Alice's");

    const far = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const out = await applyPush(bob, { changes: { games: [{ _id: oid(ID(12)), title: "Future", updatedAt: { $date: far } }] } });
    const authored = new Date(out.accepted.games[0].updatedAt).getTime();
    assert.ok(authored <= Date.now() + 5 * 60_000 + 1000 && authored > Date.now() + 4 * 60_000);
  });
});

test("cloud: merging the same game under a new id rewrites what pointed at the old id, here and in the rest of the push", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    await applyPush(user, { changes: { games: [{ _id: oid(ID(1)), title: "Hades", igdbId: 9, updatedAt: at("2026-12-01T10:00:00.000Z") }] } });
    const result = await applyPush(user, {
      changes: {
        games: [{ _id: oid(ID(2)), title: "Hades", igdbId: 9, rawgId: 4, updatedAt: at("2026-12-02T10:00:00.000Z") }],
        notes: [{ _id: oid(ID(50)), gameId: oid(ID(2)), content: "n", updatedAt: at("2026-12-02T10:00:00.000Z") }],
      },
    });
    assert.deepEqual(result.remapped, [{ coll: "games", from: ID(2), to: ID(1) }]);
    assert.equal((await db().note.findUnique({ where: { id: ID(50) } }))!.gameId, ID(1), "a later document in the push uses the survivor");
    const game = (await db().game.findUnique({ where: { id: ID(1) } }))!;
    assert.equal(game.rawgId, 4, "the merged copy keeps both database ids");
    assert.equal(await db().game.count(), 1);
    const pulled = await pull(user);
    assert.equal(pulled.changes.games.length, 1);
  });
});

test("cloud: a delete older than the cloud's copy is refused and the copy is sent back; a newer one removes it and leaves a tombstone", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    await applyPush(user, { changes: { notes: [{ _id: oid(ID(50)), gameId: oid(ID(1)), content: "n", updatedAt: at("2026-12-02T10:00:00.000Z") }] } });
    const old = await applyPush(user, { deletes: [{ coll: "notes", id: ID(50), deletedAt: "2026-12-01T10:00:00.000Z" }] });
    assert.deepEqual(old.deletesAccepted, []);
    assert.equal(old.rejected.notes.length, 1);
    assert.equal(await db().note.count(), 1);
    const fresh = await applyPush(user, { deletes: [{ coll: "notes", id: ID(50), deletedAt: new Date().toISOString() }] });
    assert.deepEqual(fresh.deletesAccepted, [ID(50)]);
    assert.equal(await db().note.count(), 0);
    assert.deepEqual((await pull(user)).deletes.map((d) => [d.coll, d.id]), [["notes", ID(50)]]);
  });
});

test("cloud: a push of more than 5000 changes is refused", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    const notes = Array.from({ length: 5001 }, (_, i) => ({ _id: oid(ID(i + 1)) }));
    await assert.rejects(applyPush(user, { changes: { notes } }), { statusCode: 413 });
  });
});

test("the daily AI count adds up under requests at once", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    const counts = await Promise.all(Array.from({ length: 8 }, () => countUse(user, "ai", "2026-12-15")));
    assert.deepEqual([...counts].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.equal(await countUse(user, "ai", "2026-12-16"), 1);
    assert.equal(await db().dailyUsage.count(), 2);
  });
});

test("saving a link twice renews it (a new sign-in clears 'needs sign in') and keeps one row per account", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    const cloud = { cloudUrl: "http://cloud.test", username: "u", email: "u@example.com" };
    await saveLink(user, cloud, { accessToken: "a1", refreshToken: "r1" });
    const first = (await findLink(user))!;
    await db().syncLink.updateMany({ where: { userId: user }, data: { needsSignIn: true, lastError: "x", cursor: T("2026-12-01T00:00:00.000Z") } });
    await saveLink(user, cloud, { accessToken: "a2", refreshToken: "r2" });
    const again = (await findLink(user))!;
    assert.equal(again.id, first.id);
    assert.equal(again.accessToken, "a2");
    assert.equal(again.needsSignIn, false);
    assert.equal(again.lastError, null);
    assert.equal(+again.cursor!, +T("2026-12-01T00:00:00.000Z"), "the cursor is kept");
    assert.equal(await db().syncLink.count(), 1);
  });
});

test("the cloud's profile does not overwrite an account edit made while the pull was on its way", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    const askedAt = new Date(Date.now() - 5_000);
    await db().user.update({ where: { id: user }, data: { displayName: "New name" } }); // edited after the pull was asked for
    const profile = { id: user, username: `u-1`, displayName: "Old name", email: null, passwordHash: "x" };
    await applyPull({ changes: {}, deletes: [], user: profile }, askedAt);
    assert.equal((await db().user.findUnique({ where: { id: user } }))!.displayName, "New name");
    await applyPull({ changes: {}, deletes: [], user: profile }, new Date(Date.now() + 5_000));
    assert.equal((await db().user.findUnique({ where: { id: user } }))!.displayName, "Old name", "a pull asked for after the edit is applied");
  });
});

const feedbackDoc = (id: string, ids: Record<string, number>, iso = "2026-12-02T10:00:00.000Z") => ({ _id: oid(id), title: "T", ...ids, updatedAt: at(iso) });

test("cloud: a collection renamed onto a name another row has merges into that row, tells the sender, and leaves a tombstone for the old id", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    await applyPush(user, { changes: { collections: [{ _id: oid(ID(40)), name: "Old name", gameIds: [oid(ID(1))], updatedAt: at("2026-12-01T10:00:00.000Z") }] } });
    // Made on the phone meanwhile, under the name the PC is about to take.
    await applyPush(user, { changes: { collections: [{ _id: oid(ID(41)), name: "Favorites", gameIds: [oid(ID(2))], updatedAt: at("2026-12-02T10:00:00.000Z") }] } });
    await applyPush(user, { changes: { activities: [{ _id: oid(ID(60)), type: "COLLECTION_CREATED", message: "m", collectionId: oid(ID(40)), updatedAt: at("2026-12-02T10:00:00.000Z") }] } });

    const result = await applyPush(user, { changes: { collections: [{ _id: oid(ID(40)), name: "Favorites", gameIds: [oid(ID(1))], updatedAt: at("2026-12-03T10:00:00.000Z") }] } });
    assert.deepEqual(result.remapped, [{ coll: "collections", from: ID(40), to: ID(41) }]);
    assert.deepEqual(result.accepted.collections.map((a) => a.id), [ID(40)]);
    assert.deepEqual(result.rejected, {});
    const all = await db().collection.findMany({ where: { userId: user } });
    assert.deepEqual(all.map((c) => c.id), [ID(41)]);
    assert.deepEqual([...all[0].gameIds].sort(), [ID(1), ID(2)].sort(), "one list from both");
    assert.equal((await db().activity.findUnique({ where: { id: ID(60) } }))!.collectionId, ID(41), "what pointed at the old id follows");
    assert.deepEqual((await pull(user)).deletes.map((d) => [d.coll, d.id]), [["collections", ID(40)]], "the other devices are told the old id is gone");
  });
});

test("cloud: a dismissed game whose IGDB id is on one row and RAWG id on another merges all three into one, and lists every remap", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    await applyPush(user, { changes: { feedback: [feedbackDoc(ID(70), { igdbId: 1 }), feedbackDoc(ID(71), { rawgId: 2 })] } });
    const result = await applyPush(user, { changes: { feedback: [feedbackDoc(ID(72), { igdbId: 1, rawgId: 2 }, "2026-12-03T10:00:00.000Z")] } });
    assert.deepEqual(result.remapped, [
      { coll: "feedback", from: ID(72), to: ID(70) },
      { coll: "feedback", from: ID(71), to: ID(70) },
    ]);
    assert.deepEqual(result.accepted.feedback.map((a) => a.id), [ID(72)]);
    const rows = await db().recommendationFeedback.findMany({ where: { userId: user } });
    assert.deepEqual(rows.map((r) => [r.id, r.igdbId, r.rawgId]), [[ID(70), 1, 2]]);
    assert.deepEqual((await pull(user)).deletes.map((d) => d.id), [ID(71)]);
  });
});

test("cloud: a document that lacks a required field is refused in `rejected`, not skipped and not remapped or accepted", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    const bad = { _id: oid(ID(80)), gameId: oid(ID(1)), updatedAt: at("2026-12-02T10:00:00.000Z") }; // a note with no content
    const first = await applyPush(user, { changes: { notes: [bad] } });
    assert.deepEqual(first.accepted, {});
    assert.deepEqual(first.remapped, []);
    assert.deepEqual(first.rejected.notes, [bad], "answered with the document itself: the cloud has nothing else for it");
    assert.equal(await db().note.count(), 0);

    // Where the cloud has a copy, that copy comes back (the cloud wins).
    await applyPush(user, { changes: { notes: [{ ...bad, content: "ok" }] } });
    const again = await applyPush(user, { changes: { notes: [{ ...bad, updatedAt: at("2026-12-04T10:00:00.000Z") }] } });
    assert.deepEqual(again.accepted, {});
    assert.equal(again.rejected.notes.length, 1);
    assert.equal(again.rejected.notes[0].content, "ok");
    assert.equal((await db().note.findUnique({ where: { id: ID(80) } }))!.content, "ok");
  });
});

test("cloud: a refused merge lists no remap (the sender keeps its copy)", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    await applyPush(user, { changes: { reviews: [{ _id: oid(ID(90)), gameId: oid(ID(1)), rating: 8, updatedAt: at("2026-12-01T10:00:00.000Z") }] } });
    // The same game's review under a new id, but without a rating: it would merge, and can't be written.
    const result = await applyPush(user, { changes: { reviews: [{ _id: oid(ID(91)), gameId: oid(ID(1)), updatedAt: at("2026-12-03T10:00:00.000Z") }] } });
    assert.deepEqual(result.remapped, []);
    assert.deepEqual(result.accepted, {});
    assert.equal(result.rejected.reviews.length, 1);
    assert.equal(result.rejected.reviews[0]._id.$oid, ID(90), "the cloud's own review of that game is what comes back");
  });
});

test("cloud: a push can't rewrite a row that belongs to another account, even by id", async () => {
  await withDb(async () => {
    const alice = await makeUser(1);
    const bob = await makeUser(2);
    await localGame(alice, ID(10), { title: "Alice's" });
    const result = await applyPush(bob, { changes: { games: [{ _id: oid(ID(10)), title: "pwned", updatedAt: at("2030-01-01T00:00:00.000Z") }] } });
    assert.deepEqual(result.accepted, {});
    const row = (await db().game.findUnique({ where: { id: ID(10) } }))!;
    assert.equal(row.title, "Alice's");
    assert.equal(row.userId, alice);
  });
});
