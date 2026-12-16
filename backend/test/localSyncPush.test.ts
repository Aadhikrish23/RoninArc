// This PC's sync round against a fake cloud (test/syncHarness.ts): how a push is split into requests, what stays marked synced when
// a later request fails, and how long each call may wait.
import test from "node:test";
import assert from "node:assert/strict";
import { db } from "../src/db/client";
import { workspaceIdFor } from "../src/db/workspace";
import { applyPush } from "../src/modules/sync/cloudSync";
import { applyPull, roundTimeouts, syncNow } from "../src/modules/sync/localSync";
import { findLink } from "../src/modules/sync/syncStore";
import { ID } from "./helpers";
import { dirtyGames, linkedUserWithGames, withCloud, withDb } from "./syncHarness";

test("250 changed documents go up in three requests (100, 100, 50), all end up marked synced, and the round then pulls", async () => {
  await withDb(() =>
    withCloud(async (cloud) => {
      const user = await linkedUserWithGames(cloud.url, 250);
      await syncNow(user);
      assert.deepEqual(cloud.pushes, [100, 100, 50]);
      assert.equal(await dirtyGames(user), 0);
      assert.equal(cloud.pulls, 1);
      const link = (await findLink(user))!;
      assert.equal(link.lastError, null);
      assert.ok(link.lastSyncAt, "the round finished");
      // nothing left to send: the next round pushes nothing
      await syncNow(user);
      assert.deepEqual(cloud.pushes, [100, 100, 50]);
    }),
  );
});

test("a few thousand documents still go up in one round (the round sends up to 100 requests)", async () => {
  await withDb(() =>
    withCloud(async (cloud) => {
      const user = await linkedUserWithGames(cloud.url, 2500);
      await syncNow(user);
      assert.equal(cloud.pushes.length, 25);
      assert.ok(cloud.pushes.every((n) => n === 100));
      assert.equal(await dirtyGames(user), 0);
      assert.equal(cloud.pulls, 1);
    }),
  );
});

test("a failure on the second request keeps the first batch marked synced, records the error, does not pull, and the next round sends only the rest", async () => {
  await withDb(() =>
    withCloud(async (cloud) => {
      const user = await linkedUserWithGames(cloud.url, 250);
      cloud.onPush = (n) => (n === 2 ? 500 : undefined);
      await syncNow(user);
      assert.deepEqual(cloud.pushes, [100, 100]);
      assert.equal(await dirtyGames(user), 150, "the first 100 stay synced, the failed batch and the rest are still waiting");
      assert.equal(cloud.pulls, 0, "a round whose push failed does not pull");
      const failed = (await findLink(user))!;
      assert.match(failed.lastError ?? "", /refused this push/);
      assert.equal(failed.lastSyncAt, null);

      cloud.onPush = undefined;
      cloud.pushes.length = 0;
      await syncNow(user);
      assert.deepEqual(cloud.pushes, [100, 50], "only what was not accepted before");
      assert.equal(await dirtyGames(user), 0);
      assert.equal((await findLink(user))!.lastError, null);
    }),
  );
});

test("a failed first request marks nothing synced", async () => {
  await withDb(() =>
    withCloud(async (cloud) => {
      const user = await linkedUserWithGames(cloud.url, 150);
      cloud.onPush = () => 500;
      await syncNow(user);
      assert.deepEqual(cloud.pushes, [100]);
      assert.equal(await dirtyGames(user), 150);
      assert.equal(cloud.pulls, 0);
    }),
  );
});

test("the first cloud call of a round may wait for a sleeping cloud to wake (90 s), the later ones 30 s", () => {
  const timeoutFor = roundTimeouts();
  assert.deepEqual([timeoutFor(), timeoutFor(), timeoutFor()], [90_000, 30_000, 30_000]);
  assert.equal(roundTimeouts()(), 90_000, "every round starts with the long wait again");
});

test("cloud: pushing the same batch again (the first answer was lost) changes nothing and tells the sender the cloud's copy", async () => {
  await withDb(async () => {
    const user = ID(1);
    await db().user.create({ data: { id: user, username: "u-1", passwordHash: "x" } });
    const wire = (n: number) => ({
      _id: { $oid: ID(2000 + n) },
      userId: { $oid: user },
      title: `Game ${n}`,
      createdAt: { $date: "2026-12-01T10:00:00.000Z" },
      updatedAt: { $date: "2026-12-05T10:00:00.000Z" },
    });
    const body = { changes: { games: [wire(1), wire(2), wire(3)] }, deletes: [] };
    const first = await applyPush(user, body);
    assert.equal(first.accepted.games.length, 3);
    const before = await db().game.findMany({ where: { userId: user }, orderBy: { id: "asc" } });

    const again = await applyPush(user, body);
    assert.equal(again.accepted.games, undefined, "nothing is applied a second time");
    assert.equal(again.rejected.games.length, 3, "the cloud answers with its copy, the same version the sender has");
    assert.equal(again.remapped.length, 0);
    const after = await db().game.findMany({ where: { userId: user }, orderBy: { id: "asc" } });
    assert.equal(after.length, 3);
    assert.deepEqual(after.map((g) => +g.updatedAt), before.map((g) => +g.updatedAt), "not even updatedAt moved");

    // and on the PC that sent it, the cloud's copy of the same version is applied as "already synced"
    await db().$executeRawUnsafe(`DELETE FROM roninarc.games`);
    await db().game.create({ data: { id: ID(2001), userId: user, workspaceId: await workspaceIdFor(user), title: "Game 1", createdAt: new Date("2026-12-01T10:00:00.000Z"), updatedAt: new Date("2026-12-05T10:00:00.000Z"), syncedUpdatedAt: null } as never });
    await applyPull({ changes: { games: again.rejected.games }, deletes: [] });
    const local = (await db().game.findUnique({ where: { id: ID(2001) } }))!;
    assert.equal(+local.syncedUpdatedAt!, +local.updatedAt);
  });
});
