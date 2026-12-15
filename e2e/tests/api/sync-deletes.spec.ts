import crypto from "node:crypto";
import { test, expect } from "@playwright/test";
import { closeDb, db, initDb } from "../../../backend/src/db/client";
import { applyPull } from "../../../backend/src/modules/sync/localSync";
import { touch } from "../../../backend/src/db/touch";
import { workspaceIdFor } from "../../../backend/src/db/workspace";
import { clearNotInterested, markNotInterested } from "../../../backend/src/modules/recommendation/feedbackStore";

// These call the PC's sync code directly, against a database of their own (PGlite in memory, in this test process).
const oid = () => crypto.randomBytes(12).toString("hex");
const wire = (iso: string) => ({ $date: iso });

// A sync round pushes first and pulls second. Something deleted in between is still in the cloud's
// answer, and used to be written straight back.
test.describe("Sync and deletes made mid-round", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => {
    await initDb({ PGLITE_DIR: "memory://" } as NodeJS.ProcessEnv);
  });
  test.afterAll(async () => {
    await closeDb();
  });

  const makeUser = async () => {
    const id = oid();
    await db().user.create({ data: { id, username: `u-${id}`, passwordHash: "x" } });
    await workspaceIdFor(id);
    return id;
  };

  /** Dismisses a game, remembers what the cloud holds, then undoes it here. */
  const dismissedThenUndone = async () => {
    const userId = await makeUser();
    await markNotInterested(userId, { igdbId: 901 }, "Game 901");
    const row = (await db().recommendationFeedback.findFirst({ where: { userId } }))!;
    const inCloud = {
      _id: { $oid: row.id },
      userId: { $oid: userId },
      igdbId: 901,
      title: "Game 901",
      createdAt: wire(row.createdAt.toISOString()),
      updatedAt: wire(row.updatedAt.toISOString()),
    };
    expect(await clearNotInterested(userId, { igdbId: 901 })).toBe(true);
    return { userId, inCloud };
  };
  const pull = (doc: unknown) => applyPull({ changes: { feedback: [doc] } });

  test("the cloud's older copy doesn't bring back what was just deleted @negative", async () => {
    const { userId, inCloud } = await dismissedThenUndone();
    await pull(inCloud);
    expect(await db().recommendationFeedback.count({ where: { userId } })).toBe(0);
  });

  test("a change made on another device after the delete still arrives @positive", async () => {
    const { userId, inCloud } = await dismissedThenUndone();
    await pull({ ...inCloud, updatedAt: wire(new Date(Date.now() + 60_000).toISOString()) });
    expect(await db().recommendationFeedback.count({ where: { userId } })).toBe(1);
  });

  test("a pulled twin that merges into a local game keeps this PC's .exe path (applyRemote twin path) @negative", async () => {
    const userId = await makeUser();
    const workspaceId = await workspaceIdFor(userId);
    const mine = oid();
    const theirs = oid();
    // Made here offline, not pushed yet, with the game's location on this PC.
    await db().game.create({ data: touch({ id: mine, userId, workspaceId, title: "Hades", igdbId: 4242, exePath: "C:\\Games\\Hades\\Hades.exe", updatedAt: new Date(Date.now() - 60_000) }) as never });
    // The same game, added on the phone under its own id, comes down from the cloud.
    await applyPull({
      changes: {
        games: [{ _id: { $oid: theirs }, userId: { $oid: userId }, title: "Hades", igdbId: 4242, progressStatus: "playing", createdAt: wire(new Date().toISOString()), updatedAt: wire(new Date().toISOString()) }],
      },
    });
    const games = await db().game.findMany({ where: { userId } });
    expect(games.map((g) => g.id)).toEqual([theirs]);
    expect(games[0].progressStatus).toBe("playing");
    expect(games[0].exePath).toBe("C:\\Games\\Hades\\Hades.exe");
    // Merging two copies is not a delete the cloud should hear about.
    expect(await db().tombstone.count({ where: { userId } })).toBe(0);
  });
});
