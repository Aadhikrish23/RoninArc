import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { initDb, db, closeDb } from "../src/db/client";
import { isId, newId } from "../src/db/ids";
import { touch } from "../src/db/touch";
import { workspaceIdFor } from "../src/db/workspace";
import { deleteAccountRows, moveAccountId } from "../src/modules/auth/userStore";
import { gameJson, gamesByIds, insertGames, withGame, withGameList } from "../src/modules/library/gameStore";
import { mergeGames } from "../src/modules/library/mergeGames";
import libraryServices from "../src/modules/library/libraryServices";
import activityService from "../src/modules/activity/activityService";
import syncService from "../src/modules/providers/syncService";
import metadataEnrichmentService from "../src/modules/library/metadataEnrichmentService";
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

const makeSession = async (userId: string, gameId: string, data: Record<string, unknown> = {}) =>
  db().playSession.create({
    data: touch({ id: newId(), userId, workspaceId: await workspaceIdFor(userId), gameId, startedAt: new Date(), durationMinutes: 10, ...data }) as never,
  });

const makeGame = async (userId: string, data: Record<string, unknown> = {}) =>
  db().game.create({
    data: touch({ id: newId(), userId, workspaceId: await workspaceIdFor(userId), title: "Game", ...data }) as never,
  });

/* ---------------------------------- shape ---------------------------------- */

test("a game's JSON keeps _id, id and imageURL, with ISO dates and no storage-only fields", () =>
  withDb(async () => {
    const userId = await makeUser();
    const row = await makeGame(userId, {
      artwork: { selectedSource: "igdb", sources: { igdb: "https://img/hades.jpg" } },
      lastPlayedAt: null,
      providerGameId: null,
    });
    const json = gameJson(row) as Record<string, unknown>;
    assert.match(json._id as string, /^[0-9a-f]{24}$/);
    assert.equal(json._id, json.id);
    assert.equal(json._id, row.id);
    assert.equal(json.imageURL, "https://img/hades.jpg");
    assert.equal(json.userId, userId);
    for (const hidden of ["workspaceId", "syncedUpdatedAt", "changedAt", "appliedAt"]) assert.equal(hidden in json, false, hidden);
    // Mongo left these out until they had a value; the API schema says "string", not null.
    for (const absent of ["lastPlayedAt", "providerGameId", "providerTitle", "normalizedTitle", "metadataSyncedAt"]) assert.equal(absent in json, false, absent);
    // The ones Mongo defaulted to null stay null.
    assert.equal(json.igdbId, null);
    assert.equal(json.criticScore, null);
    assert.match(JSON.parse(JSON.stringify(json)).createdAt, /^\d{4}-\d\d-\d\dT.*Z$/);
  }));

test("gamesByIds, withGame and withGameList give another account's games as null or leave them out", () =>
  withDb(async () => {
    const alice = await makeUser();
    const bob = await makeUser();
    const mine = await makeGame(alice, { title: "Mine" });
    const theirs = await makeGame(bob, { title: "Theirs" });
    const found = await gamesByIds(alice, [mine.id, theirs.id, "not-an-id", undefined]);
    assert.deepEqual([...found.keys()], [mine.id]);
    assert.equal(found.get(mine.id)?.imageURL, "");

    const [session, planted] = await withGame(alice, [{ gameId: mine.id, n: 1 }, { gameId: theirs.id, n: 2 }]);
    assert.equal(session.gameId.title, "Mine");
    assert.equal(planted.gameId, null);

    const [collection] = await withGameList(alice, [{ name: "c", gameIds: [theirs.id, mine.id] }]);
    assert.deepEqual(collection.gameIds.map((g: any) => g.title), ["Mine"]);
  }));

/* ------------------------------- bulk inserts ------------------------------- */

test("insertGames stores 1200 rows in batches with user, workspace, real arrays, JSON and updated_at set", () =>
  withDb(async () => {
    const userId = await makeUser();
    const workspaceId = await workspaceIdFor(userId);
    const rows = Array.from({ length: 1200 }, (_, i) => ({
      title: i === 0 ? "now" : `Game ${i}`,
      igdbId: i % 2 ? i : null,
      tags: i % 3 ? ["RPG", `with "quote" ${i}`, "back\\slash"] : [],
      providers: { steam: { providerGameId: String(i), syncedAt: new Date(0) } },
      artwork: { selectedSource: "steam", sources: { steam: `u${i}` } },
      lastPlayedAt: i === 5 ? new Date("2024-02-29T10:00:00.000Z") : undefined,
    }));
    const ids = await insertGames(userId, rows);
    assert.equal(ids.length, 1200);
    assert.ok(ids.every(isId));
    const stored = await db().game.findMany({ where: { userId }, orderBy: { title: "asc" } });
    assert.equal(stored.length, 1200);
    assert.ok(stored.every((g) => g.userId === userId && g.workspaceId === workspaceId));
    assert.ok(stored.every((g) => g.updatedAt instanceof Date && g.createdAt instanceof Date));
    const byTitle = new Map(stored.map((g) => [g.title, g]));
    assert.equal(byTitle.get("now")?.title, "now", "a title that looks like a placeholder is kept as typed");
    assert.deepEqual(byTitle.get("Game 1")?.tags, ["RPG", 'with "quote" 1', "back\\slash"]);
    assert.deepEqual(byTitle.get("Game 3")?.tags, []);
    assert.equal(byTitle.get("Game 7")?.igdbId, 7);
    assert.deepEqual((byTitle.get("Game 9")?.providers as any).steam, { providerGameId: "9", syncedAt: "1970-01-01T00:00:00.000Z" });
    assert.deepEqual(byTitle.get("Game 9")?.artwork, { selectedSource: "steam", sources: { steam: "u9" } });
    assert.equal(byTitle.get("Game 5")?.lastPlayedAt?.toISOString(), "2024-02-29T10:00:00.000Z");
    assert.deepEqual(byTitle.get("Game 9")?.metadataState, { status: "none" });
    assert.equal(byTitle.get("Game 9")?.progressStatus, "none");
    // Raw inserts are not deletes: no tombstones.
    assert.equal(await db().tombstone.count(), 0);
  }));

test("insertGames keeps the ids and creation time it is given (the importer's way in)", () =>
  withDb(async () => {
    const userId = await makeUser();
    const id = newId();
    const createdAt = new Date("2023-05-06T07:08:09.123Z");
    await insertGames(userId, [{ id, title: "Old", createdAt }]);
    const row = await db().game.findUniqueOrThrow({ where: { id } });
    assert.equal(row.createdAt.toISOString(), createdAt.toISOString());
  }));

/* --------------------------------- library --------------------------------- */

test("getGameFilter finds by title, tag, status and id, and nothing for any other field", () =>
  withDb(async () => {
    const userId = await makeUser();
    const other = await makeUser();
    const hades = await makeGame(userId, { title: "Hades", tags: ["Action", "Roguelike"], progressStatus: "playing" });
    await makeGame(userId, { title: "Celeste", tags: ["Platformer"] });
    await makeGame(other, { title: "Hades", tags: ["Action"] });
    const titles = async (param: string, value: string) => (await libraryServices.getGameFilter(userId, param, value)).map((g) => g.title);
    assert.deepEqual(await titles("title", "Hades"), ["Hades"]);
    assert.deepEqual(await titles("title", "hades"), [], "an exact match, as before");
    assert.deepEqual(await titles("tags", "Action"), ["Hades"]);
    assert.deepEqual(await titles("progressStatus", "playing"), ["Hades"]);
    assert.deepEqual(await titles("_id", hades.id), ["Hades"]);
    assert.deepEqual(await titles("_id", "nope"), []);
    assert.deepEqual(await titles("userId", other), []);
    assert.deepEqual(await titles("$where", "1"), []);
  }));

test("deleting a game writes the tombstone sync needs and returns the game", () =>
  withDb(async () => {
    const userId = await makeUser();
    const game = await makeGame(userId, { title: "Gone" });
    const keepGame = await makeGame(userId, { title: "Stays" });
    const note = await makeNote(userId, game.id);
    const keptNote = await makeNote(userId, keepGame.id);
    const review = await makeReview(userId, game.id);
    const keptReview = await makeReview(userId, keepGame.id);
    const withIt = await makeCollection(userId, "Has it", { gameIds: [keepGame.id, game.id], updatedAt: new Date(0) });
    const without = await makeCollection(userId, "Does not", { gameIds: [keepGame.id], updatedAt: new Date(0) });
    mock.method(activityService, "createActivity", async () => ({}));
    const removed = await libraryServices.deleteGame(userId, game.id);
    assert.equal((removed as any)?.title, "Gone");
    assert.equal(await db().game.count({ where: { userId, id: game.id } }), 0);
    // Its place in the collections, its review and its notes go with it, and sync is told about each deletion.
    assert.deepEqual((await db().collection.findUniqueOrThrow({ where: { id: withIt.id } })).gameIds, [keepGame.id]);
    assert.ok((await db().collection.findUniqueOrThrow({ where: { id: withIt.id } })).updatedAt.getTime() > 0, "and it counts as edited, for sync");
    assert.equal((await db().collection.findUniqueOrThrow({ where: { id: without.id } })).updatedAt.getTime(), 0, "a collection without the game is left alone");
    assert.equal(await db().note.count({ where: { id: note.id } }), 0);
    assert.equal(await db().review.count({ where: { id: review.id } }), 0);
    assert.equal(await db().note.count({ where: { id: keptNote.id } }), 1);
    assert.equal(await db().review.count({ where: { id: keptReview.id } }), 1);
    const tombstones = await db().tombstone.findMany({ where: { userId }, orderBy: { coll: "asc" } });
    assert.deepEqual(tombstones.map((t) => [t.coll, t.docId]), [["games", game.id], ["notes", note.id], ["reviews", review.id]]);
    assert.equal(await libraryServices.deleteGame(userId, game.id), null);
    assert.equal(await libraryServices.deleteGame(userId, "not-an-id"), null);
  }));

test("updating a game stamps updatedAt, keeps the user's other games alone and logs a status change once", () =>
  withDb(async () => {
    const userId = await makeUser();
    const other = await makeUser();
    const game = await makeGame(userId, { title: "Hades", progressStatus: "plan" });
    const stranger = await makeGame(other, { title: "Hades" });
    const entries: unknown[][] = [];
    mock.method(activityService, "createActivity", async (...args: unknown[]) => {
      entries.push(args);
      return {};
    });
    const before = game.updatedAt.getTime();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const updated = (await libraryServices.updateGame(userId, game.id, { progressStatus: "playing", tags: ["Action"] })) as any;
    assert.equal(updated.progressStatus, "playing");
    assert.deepEqual(updated.tags, ["Action"]);
    assert.ok(new Date(updated.updatedAt).getTime() > before);
    assert.deepEqual(entries.map((e) => [e[1], e[2], e[3]]), [["STATUS_CHANGED", "Hades marked as Playing", game.id]]);
    // The same status again is a no-op.
    await libraryServices.updateGame(userId, game.id, { progressStatus: "playing" });
    assert.equal(entries.length, 1);
    // Someone else's game is not theirs to change.
    assert.equal(await libraryServices.updateGame(userId, stranger.id, { progressStatus: "dropped" }), null);
    assert.equal((await db().game.findUniqueOrThrow({ where: { id: stranger.id } })).progressStatus, "none");
  }));

/* ---------------------------------- merge ---------------------------------- */

test("merging two duplicate games keeps the older id and moves notes, reviews and sessions", () =>
  withDb(async () => {
    const userId = await makeUser();
    const keep = await makeGame(userId, {
      title: "Hades",
      progressStatus: "plan",
      priorMinutes: 30,
      providers: { steam: { providerGameId: "1", owned: true } },
      artwork: { selectedSource: "steam", sources: { steam: "s.jpg" } },
      tags: [],
    });
    const other = await makeGame(userId, {
      title: "Hades (Epic)",
      progressStatus: "completed",
      priorMinutes: 90,
      igdbId: 113112,
      exePath: "C:/games/hades.exe",
      description: "A roguelike",
      provider: "epic",
      providers: { epic: { providerGameId: "e1", owned: true }, steam: { providerGameId: "ignored" } },
      artwork: { selectedSource: "epic", sources: { epic: "e.jpg", steam: "ignored.jpg" } },
      tags: ["Action"],
    });

    const played = await makeSession(userId, other.id);
    await db().playSession.update({ where: { id: played.id }, data: { updatedAt: new Date(0) } });
    const keptSession = await makeSession(userId, keep.id);
    // What points at the games: notes, activities, a review only the other has, and collections.
    const epoch = new Date(0);
    const note = await makeNote(userId, other.id, { updatedAt: epoch });
    const activity = await makeActivity(userId, { gameId: other.id, updatedAt: epoch });
    const review = await makeReview(userId, other.id, { rating: 9, updatedAt: epoch });
    const both = await makeCollection(userId, "Both", { gameIds: [other.id, keep.id], updatedAt: epoch });
    const onlyOther = await makeCollection(userId, "Only other", { gameIds: [other.id], updatedAt: epoch });
    const neither = await makeCollection(userId, "Neither", { gameIds: [], updatedAt: epoch });
    const stranger = await makeUser();
    const strangersNote = await makeNote(stranger, other.id);
    const merged = (await mergeGames(userId, keep.id, other.id)) as any;

    assert.equal(merged._id, keep.id);
    assert.equal(merged.id, keep.id);
    assert.equal(merged.title, "Hades");
    assert.equal(merged.igdbId, 113112);
    assert.equal(merged.exePath, "C:/games/hades.exe");
    assert.equal(merged.description, "A roguelike");
    assert.equal(merged.priorMinutes, 90);
    assert.equal(merged.progressStatus, "completed", "no status yet on the one that stays: the other's is taken");
    assert.equal(merged.provider, "epic");
    assert.deepEqual(merged.tags, ["Action"]);
    assert.deepEqual(Object.keys(merged.providers).sort(), ["epic", "steam"]);
    assert.equal(merged.providers.steam.providerGameId, "1", "where both have a value, the one that stays wins");
    assert.deepEqual(merged.artwork, { selectedSource: "steam", sources: { epic: "e.jpg", steam: "s.jpg" } });
    assert.equal(merged.imageURL, "s.jpg");

    assert.equal(await db().game.count({ where: { id: other.id } }), 0);
    assert.deepEqual((await db().tombstone.findMany({ where: { userId } })).map((t) => [t.coll, t.docId]), [["games", other.id]]);
    // The records are moved to the game that stays, and sync sees them as changed.
    const after = async (rows: { id: string }[]) => rows.map((r) => r.id);
    assert.deepEqual(await after(await db().note.findMany({ where: { userId, gameId: keep.id } })), [note.id]);
    assert.deepEqual(await after(await db().activity.findMany({ where: { userId, gameId: keep.id } })), [activity.id]);
    assert.deepEqual(await after(await db().review.findMany({ where: { userId, gameId: keep.id } })), [review.id]);
    assert.equal(await db().note.count({ where: { gameId: other.id } }), 1, "another account's note is not this merge's to move");
    assert.equal((await db().note.findUniqueOrThrow({ where: { id: strangersNote.id } })).gameId, other.id);
    for (const moved of [await db().note.findUniqueOrThrow({ where: { id: note.id } }), await db().activity.findUniqueOrThrow({ where: { id: activity.id } }), await db().review.findUniqueOrThrow({ where: { id: review.id } })]) {
      assert.ok(moved.updatedAt.getTime() > 0);
    }
    const gameIds = async (id: string) => (await db().collection.findUniqueOrThrow({ where: { id } })).gameIds;
    assert.deepEqual(await gameIds(both.id), [keep.id], "the game that stays is in the collection once, the other is out");
    assert.deepEqual(await gameIds(onlyOther.id), [keep.id]);
    assert.deepEqual(await gameIds(neither.id), []);
    assert.equal((await db().collection.findUniqueOrThrow({ where: { id: neither.id } })).updatedAt.getTime(), 0);
    assert.ok((await db().collection.findUniqueOrThrow({ where: { id: onlyOther.id } })).updatedAt.getTime() > 0);
    // The play sessions are in Postgres: the other game's go to the one that stays, and sync sees them as changed.
    assert.deepEqual((await db().playSession.findMany({ where: { userId }, orderBy: { id: "asc" } })).map((x) => [x.id, x.gameId]).sort(), [[played.id, keep.id], [keptSession.id, keep.id]].sort());
    assert.ok((await db().playSession.findUniqueOrThrow({ where: { id: played.id } })).updatedAt > new Date(0));
  }));

test("a merge that fails part-way changes nothing, and running it again does it all", () =>
  withDb(async () => {
    const userId = await makeUser();
    const keep = await makeGame(userId, { title: "A" });
    const other = await makeGame(userId, { title: "A again", exePath: "C:/a.exe" });
    const session = await makeSession(userId, other.id);
    const note = await makeNote(userId, other.id);
    const keptReview = await makeReview(userId, keep.id, { rating: 6 });
    const droppedReview = await makeReview(userId, other.id, { rating: 9 });
    const collection = await makeCollection(userId, "C", { gameIds: [other.id] });
    await assert.rejects(
      mergeGames(userId, keep.id, other.id, {
        beforeDelete: async () => {
          throw new Error("went away");
        },
      }),
      /went away/,
    );
    // Both games are findable and nothing moved: the moves, the merged fields and the collection change all rolled back.
    assert.equal(await db().game.count({ where: { userId } }), 2);
    assert.equal(await db().tombstone.count(), 0);
    assert.equal((await db().game.findUniqueOrThrow({ where: { id: keep.id } })).exePath, "");
    assert.equal((await db().playSession.findUniqueOrThrow({ where: { id: session.id } })).gameId, other.id);
    assert.equal((await db().note.findUniqueOrThrow({ where: { id: note.id } })).gameId, other.id);
    assert.deepEqual((await db().collection.findUniqueOrThrow({ where: { id: collection.id } })).gameIds, [other.id]);
    assert.equal(await db().review.count({ where: { userId } }), 2);
    // Again, and it finishes: the game that stays keeps its own review, the other's is dropped (with a sync tombstone).
    await mergeGames(userId, keep.id, other.id);
    assert.deepEqual((await db().game.findMany({ where: { userId } })).map((g) => g.id), [keep.id]);
    assert.equal((await db().game.findUniqueOrThrow({ where: { id: keep.id } })).exePath, "C:/a.exe");
    assert.deepEqual((await db().review.findMany({ where: { userId } })).map((r) => [r.id, r.gameId, r.rating]), [[keptReview.id, keep.id, 6]]);
    assert.deepEqual((await db().tombstone.findMany({ where: { userId }, orderBy: { coll: "asc" } })).map((t) => [t.coll, t.docId]), [["games", other.id], ["reviews", droppedReview.id]]);
    assert.deepEqual((await db().collection.findUniqueOrThrow({ where: { id: collection.id } })).gameIds, [keep.id]);
    assert.equal((await db().note.findUniqueOrThrow({ where: { id: note.id } })).gameId, keep.id);
  }));

test("merging refuses the same game twice, a missing game and another account's game", () =>
  withDb(async () => {
    const userId = await makeUser();
    const stranger = await makeUser();
    const mine = await makeGame(userId);
    const theirs = await makeGame(stranger);
    await assert.rejects(mergeGames(userId, mine.id, mine.id), /Pick two different games/);
    await assert.rejects(mergeGames(userId, mine.id, theirs.id), /Game not found/);
    await assert.rejects(mergeGames(userId, mine.id, newId()), /Game not found/);
    assert.equal(await db().game.count(), 2);
  }));

/* ------------------------------ Steam/Epic import ------------------------------ */

/** The import writes an activity entry for each new game: it is not under test here, only counted. */
function quietMongo() {
  const activities: unknown[][] = [];
  mock.method(activityService, "createActivity", async (...args: unknown[]) => {
    activities.push(args);
    return {};
  });
  // A finished import starts looking up details on the game database in the background: no network here.
  mock.method(metadataEnrichmentService, "enrichLibrary", async () => undefined);
  return activities;
}

const owned = (n: number, extra: Record<string, unknown> = {}) =>
  Array.from({ length: n }, (_, i) => ({ providerGameId: String(1000 + i), title: `Steam Game ${i}`, imageURL: `https://img/${i}.jpg`, ...extra }));

test("importing 650 Steam games adds each once, with its art, and logs one activity per new game", () =>
  withDb(async () => {
    const userId = await makeUser();
    const activities = quietMongo();
    await syncService.syncProviderGames({ provider: "steam", userId, ownerships: owned(650) });
    const games = await db().game.findMany({ where: { userId } });
    assert.equal(games.length, 650);
    const g = games.find((x) => x.title === "Steam Game 7")!;
    assert.equal(g.provider, "steam");
    assert.equal(g.providerGameId, "1007");
    assert.equal(g.normalizedTitle, "steam game 7");
    assert.deepEqual(g.artwork, { selectedSource: "steam", sources: { steam: "https://img/7.jpg" } });
    assert.equal((g.providers as any).steam.owned, true);
    assert.equal(g.progressStatus, "none");
    assert.ok(g.workspaceId && g.updatedAt);
    assert.equal(activities.length, 650);
    assert.deepEqual(activities[0].slice(1, 3), ["GAME_ADDED", "Imported Steam Game 0 from STEAM"]);

    // Again: nothing is added twice, and the games get their new store data.
    await syncService.syncProviderGames({ provider: "steam", userId, ownerships: owned(650, { installed: true }) });
    assert.equal(await db().game.count({ where: { userId } }), 650);
    assert.equal(activities.length, 650);
    const again = await db().game.findFirstOrThrow({ where: { userId, providerGameId: "1007" } });
    assert.equal((again.providers as any).steam.installed, true);
  }));

test("an import keeps what the player set, drops what is no longer owned, and keeps played games as manual ones", () =>
  withDb(async () => {
    const userId = await makeUser();
    quietMongo();
    await syncService.syncProviderGames({ provider: "steam", userId, ownerships: owned(4) });
    const [a, b, c] = ["1000", "1001", "1002"].map((id) => db().game.findFirstOrThrow({ where: { userId, providerGameId: id } }));
    const first = await a;
    await db().game.update({ where: { id: first.id }, data: touch({ progressStatus: "completed", description: "mine", tags: ["Mine"] }) });
    const second = await b;
    await db().game.update({ where: { id: second.id }, data: touch({ progressStatus: "playing" }) });
    await c;

    // Only Steam Game 0 is still owned.
    await syncService.syncProviderGames({ provider: "steam", userId, ownerships: owned(1) });
    const left = await db().game.findMany({ where: { userId }, orderBy: { title: "asc" } });
    assert.deepEqual(left.map((g) => g.title), ["Steam Game 0", "Steam Game 1"]);
    const kept = left[0];
    assert.equal(kept.progressStatus, "completed");
    assert.equal(kept.description, "mine");
    assert.deepEqual(kept.tags, ["Mine"]);
    const manual = left[1];
    assert.equal(manual.provider, "manual");
    assert.equal(manual.providerGameId, null);
    assert.deepEqual(manual.providers, {});
    // The two untouched games that went left sync tombstones.
    const gone = await db().tombstone.findMany({ where: { userId, coll: "games" } });
    assert.equal(gone.length, 2);
  }));

test("a game already in the library by title is matched, not added again", () =>
  withDb(async () => {
    const userId = await makeUser();
    quietMongo();
    const mine = await makeGame(userId, { title: "Hades", normalizedTitle: "hades", progressStatus: "plan", artwork: { selectedSource: "igdb", sources: { igdb: "i.jpg" } } });
    await syncService.syncProviderGames({ provider: "epic", userId, ownerships: [{ providerGameId: "e9", title: "Hades", imageURL: "e.jpg", namespace: "ns", appName: "app" }] });
    const games = await db().game.findMany({ where: { userId } });
    assert.equal(games.length, 1);
    assert.equal(games[0].id, mine.id);
    assert.equal((games[0].providers as any).epic.namespace, "ns");
    assert.equal(games[0].artwork && (games[0].artwork as any).selectedSource, "igdb");
    assert.deepEqual((games[0].artwork as any).sources, { igdb: "i.jpg", epic: "e.jpg" });
  }));

test("two imports at once for one user do not add a game twice", () =>
  withDb(async () => {
    const userId = await makeUser();
    quietMongo();
    await Promise.all([
      syncService.syncProviderGames({ provider: "steam", userId, ownerships: owned(30) }),
      syncService.syncProviderGames({ provider: "steam", userId, ownerships: owned(30) }),
      syncService.syncInstallationsOnly(userId, "steam", [{ providerGameId: "1000", title: "Steam Game 0", installPath: "C:/s" }]),
    ]);
    assert.equal(await db().game.count({ where: { userId } }), 30);
    const first = await db().game.findFirstOrThrow({ where: { userId, providerGameId: "1000" } });
    assert.equal((first.providers as any).steam.installed, true);
    assert.equal((first.providers as any).steam.installPath, "C:/s");
  }));

test("a local scan marks installed games, un-marks the rest, and adds scanned Steam games it has never seen", () =>
  withDb(async () => {
    const userId = await makeUser();
    quietMongo();
    await syncService.syncProviderGames({ provider: "steam", userId, ownerships: owned(3, { installed: true, installPath: "C:/old" }) });
    const report = await syncService.syncInstallationsOnly(userId, "steam", [
      { providerGameId: "1000", title: "Steam Game 0", installPath: "D:/new", executable: "g.exe" },
      { providerGameId: "7777", title: "Brand New", installPath: "D:/bn" },
    ]);
    assert.deepEqual(report, { scanned: 2, updated: 4, installed: 2, removed: 2 });
    const byId = new Map((await db().game.findMany({ where: { userId } })).map((g) => [g.providerGameId, g]));
    assert.equal((byId.get("1000")!.providers as any).steam.installPath, "D:/new");
    assert.equal((byId.get("1001")!.providers as any).steam.installed, false);
    assert.equal(byId.get("7777")!.title, "Brand New");
    assert.equal((byId.get("7777")!.providers as any).steam.installed, true);
    assert.equal(byId.size, 4);
  }));

test("disconnecting a store removes unplayed games, keeps played ones as manual and drops only that store from the rest", () =>
  withDb(async () => {
    const userId = await makeUser();
    quietMongo();
    await syncService.syncProviderGames({ provider: "steam", userId, ownerships: owned(3) });
    const rows = await db().game.findMany({ where: { userId }, orderBy: { title: "asc" } });
    await db().game.update({ where: { id: rows[0].id }, data: touch({ progressStatus: "completed" }) });
    await db().game.update({
      where: { id: rows[1].id },
      data: touch({ providers: { steam: { providerGameId: "1001" }, epic: { providerGameId: "e1" } } }),
    });
    await syncService.disconnectProviderGames(userId, "steam");
    const left = await db().game.findMany({ where: { userId }, orderBy: { title: "asc" } });
    assert.deepEqual(left.map((g) => g.title), ["Steam Game 0", "Steam Game 1"]);
    assert.equal(left[0].provider, "manual");
    assert.deepEqual(left[0].providers, {});
    assert.deepEqual(Object.keys(left[1].providers as object), ["epic"]);
  }));

test("Epic ownership: more than 500 rows save in batches, and saving again refreshes them instead of adding", () =>
  withDb(async () => {
    const userId = await makeUser();
    const { default: epic } = await import("../src/modules/providers/epic/epicLibraryService");
    const records = Array.from({ length: 700 }, (_, i) => ({ productId: `p${i}`, catalogItemId: `c${i}`, namespace: "ns", appName: `app${i}`, sandboxName: `Epic ${i}` }));
    assert.equal(await epic.saveOwnership(userId, records), 700);
    await db().epicOwnership.update({ where: { userId_catalogItemId: { userId, catalogItemId: "c5" } }, data: { developer: "Studio", imageUrl: "img", owned: false } });
    assert.equal(await epic.saveOwnership(userId, records.slice(0, 10).map((r) => ({ ...r, sandboxName: `${r.sandboxName}!` }))), 10);
    const rows = await db().epicOwnership.findMany({ where: { userId } });
    assert.equal(rows.length, 700);
    const five = rows.find((r) => r.catalogItemId === "c5")!;
    assert.equal(five.title, "Epic 5!");
    assert.equal(five.owned, true);
    assert.equal(five.developer, "Studio", "the metadata pass's fields are left alone");
    assert.equal(five.imageUrl, "img");
    assert.equal(five.provider, "epic");
    assert.equal(five.workspaceId, await workspaceIdFor(userId));
    assert.ok(five.createdAt && five.updatedAt);
  }));

/* ----------------------------- account delete and move ----------------------------- */

test("deleting an account removes its games, play sessions, notes, reviews, collections, activities, Epic ownership and tombstones with the account, and nobody else's", () =>
  withDb(async () => {
    const userId = await makeUser();
    const other = await makeUser();
    const own = await makeGame(userId);
    const theirs = await makeGame(other);
    await makeSession(userId, own.id);
    await makeSession(other, theirs.id);
    for (const owner of [userId, other]) {
      const game = owner === userId ? own : theirs;
      await makeNote(owner, game.id);
      await makeReview(owner, game.id);
      await makeCollection(owner, "Mine", { gameIds: [game.id] });
      await makeActivity(owner, { gameId: game.id });
    }
    await db().epicOwnership.create({ data: { id: newId(), userId, workspaceId: await workspaceIdFor(userId), catalogItemId: "c1" } });
    await db().epicOwnership.create({ data: { id: newId(), userId: other, workspaceId: await workspaceIdFor(other), catalogItemId: "c1" } });
    const gone = await makeGame(userId);
    await db().game.deleteMany({ where: { id: gone.id } });
    assert.equal(await db().tombstone.count({ where: { userId } }), 1);

    await deleteAccountRows(userId);
    assert.equal(await db().game.count({ where: { userId } }), 0);
    assert.equal(await db().playSession.count({ where: { userId } }), 0);
    assert.equal(await db().playSession.count({ where: { userId: other } }), 1);
    for (const table of ["note", "review", "collection", "activity"] as const) {
      assert.equal(await (db()[table] as any).count({ where: { userId } }), 0, table);
      assert.equal(await (db()[table] as any).count({ where: { userId: other } }), 1, `another account's ${table}`);
    }
    assert.equal(await db().epicOwnership.count({ where: { userId } }), 0);
    assert.equal(await db().tombstone.count({ where: { userId } }), 0);
    assert.equal(await db().user.count({ where: { id: userId } }), 0);
    assert.equal(await db().game.count({ where: { userId: other } }), 1);
    assert.equal(await db().epicOwnership.count({ where: { userId: other } }), 1);
  }));

test("moving an account to another id takes its games, play sessions, notes, reviews, collections, activities, Epic ownership and tombstones along in one go", () =>
  withDb(async () => {
    const from = await makeUser();
    const to = newId();
    const workspaceId = await workspaceIdFor(from);
    const game = await makeGame(from, { title: "Mine" });
    await db().game.update({ where: { id: game.id }, data: { syncedUpdatedAt: new Date() } });
    const session = await makeSession(from, game.id, { syncedUpdatedAt: new Date() });
    const synced = { syncedUpdatedAt: new Date() };
    const rows = [
      ["note", await makeNote(from, game.id, synced)],
      ["review", await makeReview(from, game.id, synced)],
      ["collection", await makeCollection(from, "Mine", { ...synced, gameIds: [game.id] })],
      ["activity", await makeActivity(from, { ...synced, gameId: game.id })],
    ] as const;
    await db().epicOwnership.create({ data: { id: newId(), userId: from, workspaceId, catalogItemId: "c1" } });
    const gone = await makeGame(from);
    await db().game.deleteMany({ where: { id: gone.id } });

    await moveAccountId(from, to);
    for (const [table, row] of rows) {
      const moved = await (db()[table] as any).findUniqueOrThrow({ where: { id: row.id } });
      assert.equal(moved.userId, to, table);
      assert.equal(moved.workspaceId, workspaceId, table);
      assert.equal(moved.syncedUpdatedAt, null, table);
    }
    const moved = await db().game.findUniqueOrThrow({ where: { id: game.id } });
    assert.equal(moved.userId, to);
    assert.equal(moved.workspaceId, workspaceId, "the workspace moves with its owner");
    assert.equal(moved.syncedUpdatedAt, null);
    const movedSession = await db().playSession.findUniqueOrThrow({ where: { id: session.id } });
    assert.equal(movedSession.userId, to);
    assert.equal(movedSession.syncedUpdatedAt, null);
    assert.equal(await db().playSession.count({ where: { userId: from } }), 0);
    assert.equal(await db().epicOwnership.count({ where: { userId: to } }), 1);
    assert.equal(await db().tombstone.count({ where: { userId: to } }), 1);
    assert.equal(await db().game.count({ where: { userId: from } }), 0);
    assert.equal(await workspaceIdFor(to), workspaceId);
  }));

test("the library says how long each game has been played: sessions, hours typed in and the store's own total", () =>
  withDb(async () => {
    const userId = await makeUser();
    await makeGame(userId, { title: "Never" });
    const played = await makeGame(userId, { title: "Sessions", priorMinutes: 60 });
    await makeSession(userId, played.id, { durationMinutes: 25 });
    await makeSession(userId, played.id, { durationMinutes: 5 });
    await makeGame(userId, { title: "Store", providers: { steam: { providerGameId: "1", playtimeMinutes: 900 } } });
    // Another account's sessions are never counted.
    const other = await makeUser();
    await makeSession(other, played.id, { durationMinutes: 500 });

    const library = await libraryServices.getUserLibrary(userId);
    assert.deepEqual(Object.fromEntries(library.map((g) => [g.title, g.playedMinutes])), { Never: 0, Sessions: 90, Store: 900 });
  }));
