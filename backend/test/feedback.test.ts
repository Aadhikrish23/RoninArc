// Recommendation feedback ("Not interested") on Postgres: rows key on the game database's ids, not on a library game; the
// partial unique indexes keep one row per id; deletes leave sync tombstones; account delete/move carry the rows; and the
// assistant's undo of a removal (which clears the feedback the removal made) puts the game back.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { initDb, db, closeDb } from "../src/db/client";
import { newId } from "../src/db/ids";
import { touch } from "../src/db/touch";
import { workspaceIdFor } from "../src/db/workspace";
import { deleteAccountRows, moveAccountId } from "../src/modules/auth/userStore";
import { clearNotInterested, dismissedGames, markNotInterested } from "../src/modules/recommendation/feedbackStore";
import libraryServices from "../src/modules/library/libraryServices";
import { rememberChange, snapshotBefore, undoLastChange } from "../src/modules/ai/domains/games/pipeline/UndoLog";
import { IntentType } from "../src/modules/ai/domains/games/intent/IntentType";
import { IntentTargetType } from "../src/modules/ai/intent/IntentTargetType";
import { testEnv } from "./helpers";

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

const rows = (userId: string) => db().recommendationFeedback.findMany({ where: { userId }, orderBy: [{ igdbId: "asc" }, { rawgId: "asc" }] });

test("two IGDB-only dismissals both stick, with no library game involved", () =>
  withDb(async () => {
    const userId = await makeUser();
    await markNotInterested(userId, { igdbId: 901 }, "Game 901");
    await markNotInterested(userId, { igdbId: 902 }, "Game 902");
    const saved = await rows(userId);
    assert.deepEqual(saved.map((r) => [r.igdbId, r.rawgId, r.title]), [[901, null, "Game 901"], [902, null, "Game 902"]]);
    assert.equal(saved[0].workspaceId, await workspaceIdFor(userId));
    assert.ok(saved[0].updatedAt);
    assert.deepEqual((await dismissedGames(userId)).map((d) => d.igdbId), [901, 902].sort());
  }));

test("dismissing the same game twice keeps one row; a new title replaces the old one, none keeps it", () =>
  withDb(async () => {
    const userId = await makeUser();
    await markNotInterested(userId, { igdbId: 903 }, "Game 903");
    await markNotInterested(userId, { igdbId: 903 }, "Renamed");
    await markNotInterested(userId, { igdbId: 903 });
    assert.deepEqual((await rows(userId)).map((r) => [r.igdbId, r.title]), [[903, "Renamed"]]);
  }));

test("two requests at once for the same game: one row, neither fails", () =>
  withDb(async () => {
    const userId = await makeUser();
    await Promise.all([1, 2, 3].map(() => markNotInterested(userId, { igdbId: 904 }, "Game 904")));
    assert.equal((await rows(userId)).length, 1);
  }));

test("a RAWG id and an IGDB id with the same number are different games; a game known by both is one row", () =>
  withDb(async () => {
    const userId = await makeUser();
    await markNotInterested(userId, { igdbId: 7 }, "IGDB seven");
    await markNotInterested(userId, { rawgId: 7 }, "RAWG seven");
    assert.equal((await rows(userId)).length, 2);
    await markNotInterested(userId, { rawgId: 7, igdbId: 8 }, "RAWG seven");
    assert.deepEqual((await rows(userId)).map((r) => [r.igdbId, r.rawgId]).sort(), [[7, null], [8, 7]].sort());
    await markNotInterested(userId, {}, "nothing to key on");
    assert.equal((await rows(userId)).length, 2);
  }));

test("dismissals are per user, and clearing says whether there was one and leaves a tombstone", () =>
  withDb(async () => {
    const a = await makeUser();
    const b = await makeUser();
    await markNotInterested(a, { igdbId: 5 }, "Five");
    await markNotInterested(b, { igdbId: 5 }, "Five");
    assert.equal(await clearNotInterested(a, { igdbId: 6 }), false);
    const row = (await rows(a))[0];
    assert.equal(await clearNotInterested(a, { igdbId: 5 }), true);
    assert.equal(await clearNotInterested(a, { igdbId: 5 }), false);
    assert.equal((await rows(a)).length, 0);
    assert.equal((await rows(b)).length, 1);
    const stones = await db().tombstone.findMany({ where: { userId: a, coll: "feedback" } });
    assert.deepEqual(stones.map((t) => t.docId), [row.id]);
  }));

test("deleting an account removes its feedback (no tombstones), moving it takes the feedback along", () =>
  withDb(async () => {
    const gone = await makeUser();
    const other = await makeUser();
    await markNotInterested(gone, { igdbId: 1 }, "One");
    await markNotInterested(other, { igdbId: 1 }, "One");
    await deleteAccountRows(gone);
    assert.equal((await rows(gone)).length, 0);
    assert.equal((await rows(other)).length, 1);
    assert.equal(await db().tombstone.count({ where: { userId: gone } }), 0);

    const to = newId();
    const workspaceId = await workspaceIdFor(other);
    await db().recommendationFeedback.updateMany({ where: { userId: other }, data: { syncedUpdatedAt: new Date() } });
    await moveAccountId(other, to);
    const [moved] = await rows(to);
    assert.equal(moved.userId, to);
    assert.equal(moved.workspaceId, workspaceId);
    assert.equal(moved.syncedUpdatedAt, null);
    assert.equal((await rows(other)).length, 0);
  }));

test("removing a game dismisses it; the assistant's undo brings it back and clears that dismissal", () =>
  withDb(async () => {
    const userId = await makeUser();
    const game = await db().game.create({ data: touch({ id: newId(), userId, workspaceId: await workspaceIdFor(userId), title: "Hades", igdbId: 1234 }) as never });
    const plan = {
      id: "p", requestId: "r", intents: [{ type: IntentType.RemoveGame, confidence: 1, parameters: [], targets: [{ type: IntentTargetType.Game, name: "Hades" }] }],
    };
    const before = await snapshotBefore(userId, plan as never);
    assert.ok(before);
    await libraryServices.deleteGame(userId, game.id);
    rememberChange(userId, before);
    assert.deepEqual((await rows(userId)).map((r) => r.igdbId), [1234]);

    const said = await undoLastChange(userId);
    assert.match(said ?? "", /Hades: back in your library/);
    assert.equal((await rows(userId)).length, 0, "undoing a removal is not 'not interested'");
    // As in Mongo, the restored game is a new document; the old one's tombstone stays, so other devices still drop the old row.
    const back = await db().game.findMany({ where: { userId } });
    assert.equal(back.length, 1);
    assert.notEqual(back[0].id, game.id);
    const stones = (await db().tombstone.findMany({ where: { userId, coll: "games" } })).map((t) => t.docId);
    assert.deepEqual(stones, [game.id]);
  }));
