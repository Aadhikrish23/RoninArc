// Notes, reviews, collections and activities on Postgres: the JSON the API sends, the duplicate rules (one review per game,
// one collection name per user), the sync tombstones and the activity entries each write leaves.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { initDb, db, closeDb } from "../src/db/client";
import { isUniqueViolation } from "../src/modules/auth/userStore";
import { newId } from "../src/db/ids";
import { touch } from "../src/db/touch";
import { workspaceIdFor } from "../src/db/workspace";
import noteService from "../src/modules/notes/noteService";
import reviewService from "../src/modules/review/reviewService";
import collectionService from "../src/modules/collection/collectionService";
import activityService from "../src/modules/activity/activityService";
import { testEnv } from "./helpers";
import { makeActivity, makeCollection, makeNote, makeReview } from "./rows";

async function withDb(run: () => Promise<void>) {
  const { env, cleanup } = await testEnv();
  try {
    await initDb(env);
    await run();
  } finally {
    mock.restoreAll();
    await closeDb();
    await cleanup();
  }
}

const makeUser = async () => {
  const id = newId();
  await db().user.create({ data: { id, username: `u-${id}`, passwordHash: "x" } });
  await workspaceIdFor(id);
  return id;
};

const makeGame = async (userId: string, title = "Hades") =>
  db().game.create({ data: touch({ id: newId(), userId, workspaceId: await workspaceIdFor(userId), title }) as never });

/** What `res.json` would send. */
const sent = (value: unknown) => JSON.parse(JSON.stringify(value));

const activityMessages = async (userId: string) =>
  (await db().activity.findMany({ where: { userId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })).map((a) => [a.type, a.message]);

/* ---------------------------------- notes ---------------------------------- */

test("a note is sent with _id, userId, gameId, content and ISO dates, and nothing from the storage side", () =>
  withDb(async () => {
    const userId = await makeUser();
    const game = await makeGame(userId);
    const note = sent(await noteService.createNote(userId, game.id, "  Beat the first boss  "));
    assert.deepEqual(Object.keys(note).sort(), ["_id", "content", "createdAt", "gameId", "updatedAt", "userId"]);
    assert.match(note._id, /^[0-9a-f]{24}$/);
    assert.equal(note.content, "Beat the first boss");
    assert.equal(note.userId, userId);
    assert.equal(note.gameId, game.id);
    assert.match(note.createdAt, /^\d{4}-\d\d-\d\dT.*Z$/);
    const row = await db().note.findUniqueOrThrow({ where: { id: note._id } });
    assert.equal(row.workspaceId, await workspaceIdFor(userId));
    assert.deepEqual(await activityMessages(userId), [["NOTE_CREATED", "Added a note to Hades"]]);
  }));

test("notes list newest first, update in place, and a deleted note leaves a tombstone and an activity", () =>
  withDb(async () => {
    const userId = await makeUser();
    const stranger = await makeUser();
    const game = await makeGame(userId, "Celeste");
    const first = await noteService.createNote(userId, game.id, "first");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await noteService.createNote(userId, game.id, "second");
    assert.deepEqual((await noteService.getNotesForGame(userId, game.id)).map((n) => n.content), ["second", "first"]);
    assert.deepEqual(await noteService.getNotesForGame(stranger, game.id), []);
    assert.deepEqual(await noteService.getNotesForGame(userId, "nope"), []);

    await new Promise((resolve) => setTimeout(resolve, 5));
    const edited = (await noteService.updateNote(userId, first._id, "  edited "))!;
    assert.equal(edited.content, "edited");
    assert.equal(edited.createdAt.getTime(), first.createdAt.getTime());
    assert.ok(edited.updatedAt.getTime() > first.updatedAt.getTime(), "an edit moves updatedAt, for sync");
    assert.equal(await noteService.updateNote(stranger, first._id, "mine now"), null);
    assert.equal(await noteService.updateNote(userId, "nope", "x"), null);
    await assert.rejects(noteService.updateNote(userId, first._id, "   "), /Note content is required/);
    await assert.rejects(noteService.createNote(userId, game.id, "x".repeat(2001)), /2000 characters/);
    await assert.rejects(noteService.createNote(userId, "nope", "x"), /Invalid game id/);

    assert.equal(await noteService.deleteNote(stranger, second._id), null);
    const removed = await noteService.deleteNote(userId, second._id);
    assert.equal(removed?._id, second._id);
    assert.equal(await noteService.deleteNote(userId, second._id), null);
    assert.deepEqual((await db().tombstone.findMany({ where: { userId } })).map((t) => [t.coll, t.docId]), [["notes", second._id]]);
    assert.deepEqual((await activityMessages(userId)).map((a) => a[0]), ["NOTE_CREATED", "NOTE_CREATED", "NOTE_DELETED"]);
  }));

/* --------------------------------- reviews --------------------------------- */

test("a review is sent with _id, userId, gameId, rating, reviewText and ISO dates; rating and text updates are logged once", () =>
  withDb(async () => {
    const userId = await makeUser();
    const game = await makeGame(userId);
    assert.equal(await reviewService.getReview(userId, game.id), null);
    const created = sent(await reviewService.upsertReview(userId, game.id, 7.5, "  Tight  "));
    assert.deepEqual(Object.keys(created).sort(), ["_id", "createdAt", "gameId", "rating", "reviewText", "updatedAt", "userId"]);
    assert.equal(created.rating, 7.5);
    assert.equal(created.reviewText, "Tight");

    // No text given keeps the text; the same rating and text again changes nothing and logs nothing.
    const updated = (await reviewService.upsertReview(userId, game.id, 9))!;
    assert.equal(updated.reviewText, "Tight");
    assert.equal(updated._id, created._id);
    await reviewService.upsertReview(userId, game.id, 9, "Tight");
    assert.deepEqual(await activityMessages(userId), [
      ["REVIEW_CREATED", "Rated Hades 7.5/10"],
      ["REVIEW_UPDATED", "Updated rating for Hades to 9/10"],
    ]);
    assert.equal(await db().review.count({ where: { userId } }), 1);
    assert.equal((await reviewService.getReview(userId, game.id))?.rating, 9);
    assert.equal(await reviewService.getReview(await makeUser(), game.id), null);
    await assert.rejects(reviewService.upsertReview(userId, game.id, 11), /Rating must be from 1 to 10/);
    await assert.rejects(reviewService.upsertReview(userId, "nope", 5), /Invalid game id/);
  }));

test("a second review of one game by one user is refused by the table, and two people may review the same game", () =>
  withDb(async () => {
    const userId = await makeUser();
    const other = await makeUser();
    const game = await makeGame(userId);
    await makeReview(userId, game.id);
    await assert.rejects(makeReview(userId, game.id), (error) => isUniqueViolation(error));
    await makeReview(other, game.id);
    assert.equal(await db().review.count(), 2);
  }));

test("two ratings of one game at once make one review, and a deleted review leaves a tombstone", () =>
  withDb(async () => {
    const userId = await makeUser();
    const game = await makeGame(userId);
    await Promise.all([reviewService.upsertReview(userId, game.id, 6, "a"), reviewService.upsertReview(userId, game.id, 8, "b")]);
    const rows = await db().review.findMany({ where: { userId } });
    assert.equal(rows.length, 1);
    assert.ok([6, 8].includes(rows[0].rating));
    assert.equal(await reviewService.deleteReview(await makeUser(), game.id), null);
    const removed = await reviewService.deleteReview(userId, game.id);
    assert.equal(removed?._id, rows[0].id);
    assert.equal(await reviewService.deleteReview(userId, game.id), null);
    assert.deepEqual((await db().tombstone.findMany({ where: { userId } })).map((t) => [t.coll, t.docId]), [["reviews", rows[0].id]]);
  }));

/* ------------------------------- collections ------------------------------- */

test("a collection is sent with _id, userId, name, description, game ids and ISO dates", () =>
  withDb(async () => {
    const userId = await makeUser();
    const created = sent(await collectionService.createCollection(userId, "  Roguelikes ", " Run-based "));
    assert.deepEqual(Object.keys(created).sort(), ["_id", "createdAt", "description", "gameIds", "name", "updatedAt", "userId"]);
    assert.equal(created.name, "Roguelikes");
    assert.equal(created.description, "Run-based");
    assert.deepEqual(created.gameIds, []);
    assert.deepEqual(await activityMessages(userId), [["COLLECTION_CREATED", 'Created collection "Roguelikes"']]);
    await assert.rejects(collectionService.createCollection(userId, "   "), /Collection name is required/);
    await assert.rejects(collectionService.createCollection(userId, 42 as never), /Collection name is required/);
  }));

test("creating a name that exists (any letter case, any characters) returns the existing collection; another user may use it", () =>
  withDb(async () => {
    const userId = await makeUser();
    const other = await makeUser();
    const first = await collectionService.createCollection(userId, "Cozy Games");
    assert.equal((await collectionService.createCollection(userId, " cozy games "))._id, first._id);
    const odd = await collectionService.createCollection(userId, "100%_(A+)");
    assert.notEqual(odd._id, first._id);
    // % and _ are not wildcards, and + ( ) are not pattern characters.
    const near = await collectionService.createCollection(userId, "100x_(A+)");
    assert.notEqual(near._id, odd._id);
    assert.equal((await collectionService.createCollection(userId, "100%_(a+)"))._id, odd._id);
    assert.equal(await db().collection.count({ where: { userId } }), 3);
    const theirs = await collectionService.createCollection(other, "Cozy Games");
    assert.notEqual(theirs._id, first._id);
    assert.equal(theirs.userId, other);
    // Only the created ones are logged.
    assert.equal((await activityMessages(userId)).length, 3);
  }));

test("a name used twice by one user is refused by the table; by two users it is allowed", () =>
  withDb(async () => {
    const userId = await makeUser();
    const other = await makeUser();
    await makeCollection(userId, "Same");
    await assert.rejects(makeCollection(userId, "Same"), (error) => isUniqueViolation(error));
    await makeCollection(other, "Same");
    assert.equal(await db().collection.count(), 2);
  }));

test("two creates of one name at once make one collection and both get it back", () =>
  withDb(async () => {
    const userId = await makeUser();
    const [a, b] = await Promise.all([collectionService.createCollection(userId, "Race"), collectionService.createCollection(userId, "Race")]);
    assert.equal(a._id, b._id);
    assert.equal(await db().collection.count({ where: { userId } }), 1);
  }));

test("renaming to a name the user already has is refused with today's message, whatever the race", () =>
  withDb(async () => {
    const userId = await makeUser();
    const other = await makeUser();
    const a = await collectionService.createCollection(userId, "A");
    const b = await collectionService.createCollection(userId, "B");
    await assert.rejects(collectionService.updateCollection(userId, b._id, " A "), /^Error: Collection with this name already exists$/);
    // Another user's "C" is not a clash.
    await collectionService.createCollection(other, "C");
    const renamed = await collectionService.updateCollection(userId, b._id, "C", "  now C ");
    assert.equal(renamed.name, "C");
    assert.equal(renamed.description, "now C");
    // Renaming to its own name is fine.
    assert.equal((await collectionService.updateCollection(userId, b._id, "C")).description, "");
    await assert.rejects(collectionService.updateCollection(userId, a._id, ""), /Collection name is required/);
    await assert.rejects(collectionService.updateCollection(userId, newId(), "Z"), /Collection not found/);
    await assert.rejects(collectionService.updateCollection(userId, "nope", "Z"), /Collection not found/);
    await assert.rejects(collectionService.updateCollection(other, a._id, "Z"), /Collection not found/);

    // The same rename by two requests at once: one wins, the other gets the message (not a database error).
    const c = await collectionService.createCollection(userId, "Race 1");
    const d = await collectionService.createCollection(userId, "Race 2");
    const results = await Promise.allSettled([collectionService.updateCollection(userId, c._id, "Winner"), collectionService.updateCollection(userId, d._id, "Winner")]);
    assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
    const lost = results.find((r): r is PromiseRejectedResult => r.status === "rejected")!;
    assert.equal(lost.reason.message, "Collection with this name already exists");
    assert.equal(await db().collection.count({ where: { userId, name: "Winner" } }), 1);
  }));

test("games go in and out of a collection once, in order, populated, with one activity each way", () =>
  withDb(async () => {
    const userId = await makeUser();
    const stranger = await makeUser();
    const hades = await makeGame(userId, "Hades");
    const celeste = await makeGame(userId, "Celeste");
    const theirs = await makeGame(stranger, "Theirs");
    const col = await collectionService.createCollection(userId, "Favourites");

    const afterAdd = sent(await collectionService.addGameToCollection(userId, col._id, hades.id));
    assert.deepEqual(afterAdd.gameIds.map((g: any) => g._id), [hades.id]);
    assert.equal(afterAdd.gameIds[0].title, "Hades");
    assert.equal(afterAdd.gameIds[0].imageURL, "");
    await collectionService.addGameToCollection(userId, col._id, hades.id);
    await Promise.all([collectionService.addGameToCollection(userId, col._id, celeste.id), collectionService.addGameToCollection(userId, col._id, celeste.id)]);
    assert.deepEqual((await db().collection.findUniqueOrThrow({ where: { id: col._id } })).gameIds, [hades.id, celeste.id]);
    assert.deepEqual((await activityMessages(userId)).filter(([type]) => type === "GAME_ADDED_TO_COLLECTION"), [
      ["GAME_ADDED_TO_COLLECTION", "Added Hades to Favourites"],
      ["GAME_ADDED_TO_COLLECTION", "Added Celeste to Favourites"],
    ]);

    await assert.rejects(collectionService.addGameToCollection(userId, newId(), hades.id), /Collection not found/);
    await assert.rejects(collectionService.addGameToCollection(userId, col._id, undefined as never), /A valid gameId is required/);
    await assert.rejects(collectionService.addGameToCollection(userId, col._id, "nope"), /A valid gameId is required/);
    await assert.rejects(collectionService.addGameToCollection(userId, col._id, theirs.id), /Game not found in your library/);
    await assert.rejects(collectionService.addGameToCollection(stranger, col._id, theirs.id), /Collection not found/);

    // Removing: once, and only what is there.
    const afterRemove = await collectionService.removeGameFromCollection(userId, col._id, hades.id);
    assert.deepEqual(afterRemove.gameIds.map((g: any) => g._id), [celeste.id]);
    await collectionService.removeGameFromCollection(userId, col._id, hades.id);
    await collectionService.removeGameFromCollection(userId, col._id, newId());
    assert.deepEqual((await activityMessages(userId)).filter(([type]) => type === "GAME_REMOVED_FROM_COLLECTION"), [["GAME_REMOVED_FROM_COLLECTION", "Removed Hades from Favourites"]]);
    await assert.rejects(collectionService.removeGameFromCollection(userId, newId(), hades.id), /Collection not found/);
  }));

test("collections list newest first with their games (a game that is gone drops out), one reads by id, and a deleted one leaves a tombstone", () =>
  withDb(async () => {
    const userId = await makeUser();
    const hades = await makeGame(userId, "Hades");
    const older = await collectionService.createCollection(userId, "Older");
    await new Promise((resolve) => setTimeout(resolve, 5));
    await collectionService.createCollection(userId, "Newer");
    await collectionService.addGameToCollection(userId, older._id, hades.id);
    // A game id with no game behind it (another account's, or deleted): never shown.
    await db().collection.update({ where: { id: older._id }, data: { gameIds: [newId(), hades.id] } });

    const list = sent(await collectionService.getCollections(userId));
    assert.deepEqual(list.map((c: any) => c.name), ["Newer", "Older"]);
    assert.deepEqual(list[1].gameIds.map((g: any) => g.title), ["Hades"]);
    assert.deepEqual(sent(await collectionService.getCollectionById(userId, older._id)).gameIds.map((g: any) => g._id), [hades.id]);
    await assert.rejects(collectionService.getCollectionById(userId, newId()), /Collection not found/);
    await assert.rejects(collectionService.getCollectionById(userId, "nope"), /Collection not found/);
    await assert.rejects(collectionService.getCollectionById(await makeUser(), older._id), /Collection not found/);

    await collectionService.deleteCollection(userId, older._id);
    await assert.rejects(collectionService.deleteCollection(userId, older._id), /Collection not found/);
    assert.deepEqual((await db().tombstone.findMany({ where: { userId } })).map((t) => [t.coll, t.docId]), [["collections", older._id]]);
    assert.ok((await activityMessages(userId)).some(([type, message]) => type === "COLLECTION_DELETED" && message === 'Deleted collection "Older"'));
  }));

/* -------------------------------- activities -------------------------------- */

test("an activity is sent with _id, userId, type, message and ISO dates; gameId and collectionId only when it has them", () =>
  withDb(async () => {
    const userId = await makeUser();
    const game = await makeGame(userId);
    const plain = sent(await activityService.createActivity(userId, "GAME_LAUNCHED", "  Launched Hades  "));
    assert.deepEqual(Object.keys(plain).sort(), ["_id", "createdAt", "message", "type", "updatedAt", "userId"]);
    assert.equal(plain.message, "Launched Hades");
    const withGame = sent(await activityService.createActivity(userId, "GAME_ADDED", "Added Hades to library", game.id));
    assert.equal(withGame.gameId, game.id);
    assert.equal("collectionId" in withGame, false);
    await assert.rejects(activityService.createActivity(userId, "GAME_ADDED", "  "), /needs a message/);
    const row = await db().activity.findUniqueOrThrow({ where: { id: plain._id } });
    assert.equal(row.workspaceId, await workspaceIdFor(userId));
  }));

test("recent activities come newest first, cut at the limit, with the game and the collection filled in (null once they are gone)", () =>
  withDb(async () => {
    const userId = await makeUser();
    const stranger = await makeUser();
    const game = await makeGame(userId, "Hades");
    const col = await makeCollection(userId, "Mine");
    const t = (minutes: number) => new Date(Date.UTC(2026, 11, 1, 12, minutes));
    const oldest = await makeActivity(userId, { message: "oldest", createdAt: t(0) });
    const forGame = await makeActivity(userId, { message: "for game", gameId: game.id, createdAt: t(1) });
    const forCollection = await makeActivity(userId, { type: "COLLECTION_CREATED", message: "for collection", collectionId: col.id, createdAt: t(2) });
    const orphan = await makeActivity(userId, { id: "000000000000000000000001", message: "orphan", gameId: newId(), collectionId: newId(), createdAt: t(3) });
    await makeActivity(stranger, { message: "someone else's", createdAt: t(4) });
    const sameTime = await makeActivity(userId, { id: "000000000000000000000002", message: "same time, later id", createdAt: t(3) });

    const recent = sent(await activityService.getRecentActivities(userId));
    assert.deepEqual(recent.map((a: any) => a.message), ["same time, later id", "orphan", "for collection", "for game", "oldest"]);
    assert.deepEqual(sent(await activityService.getRecentActivities(userId, 2)).map((a: any) => a._id), [sameTime.id, orphan.id]);
    assert.equal(recent[3].gameId.title, "Hades");
    assert.equal(recent[3].gameId._id, game.id);
    assert.equal(recent[2].collectionId._id, col.id);
    assert.equal(recent[2].collectionId.name, "Mine");
    assert.deepEqual(recent[2].collectionId.gameIds, []);
    assert.equal(recent[1].gameId, null);
    assert.equal(recent[1].collectionId, null);
    assert.equal("gameId" in recent[4], false);
    assert.equal(oldest.userId, userId);
    assert.equal(forGame.id !== forCollection.id, true);
    assert.deepEqual(await activityService.getRecentActivities(await makeUser()), []);
  }));
