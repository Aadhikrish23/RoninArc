// Rounds of one account never pile up: while one runs (slowly: a sleeping or unreachable cloud can hold a call for 90 s) at most ONE
// follow-up round waits behind it, and the scheduler skips a tick while the previous tick is still running. Fake cloud: test/syncHarness.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { db } from "../src/db/client";
import { workspaceIdFor } from "../src/db/workspace";
import { schedulerTick, syncNow } from "../src/modules/sync/localSync";
import { ID } from "./helpers";
import { dirtyGames, linkedUserWithGames, withCloud, withDb } from "./syncHarness";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("many syncNow calls during a slow round make at most two rounds, and a call made during a round gets a round that starts after it", async () => {
  await withDb(() =>
    withCloud(async (cloud) => {
      const user = await linkedUserWithGames(cloud.url, 1);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      cloud.onPush = async (n) => {
        if (n === 1) await gate; // the first round is stuck on its first request
        return undefined;
      };
      const first = syncNow(user);
      await sleep(150); // the round is running and waiting for the cloud
      // an edit made now was not part of the running round's push
      await db().game.create({ data: { id: ID(5000), userId: user, workspaceId: await workspaceIdFor(user), title: "Made during the round", createdAt: new Date(), updatedAt: new Date(), syncedUpdatedAt: null } as never });
      const followUps = Array.from({ length: 10 }, () => syncNow(user));
      release(); // (before the assertions: a failing one must not leave the round stuck on the gate)
      assert.ok(followUps.every((p) => p === followUps[0]), "every caller during the round shares the one follow-up round");
      assert.notEqual(followUps[0], first);
      await Promise.all([first, ...followUps]);
      assert.equal(cloud.pulls, 2, "two rounds in all (each ends with one pull)");
      assert.deepEqual(cloud.pushes, [1, 1], "the follow-up round carried the edit made during the first one");
      assert.equal(await dirtyGames(user), 0);
      // all done: a later call starts a fresh round at once
      await syncNow(user);
      assert.equal(cloud.pulls, 3);
    }),
  );
});

test("rounds of one account still never overlap, and a follow-up round runs even when the round before it failed", async () => {
  await withDb(() =>
    withCloud(async (cloud) => {
      const user = await linkedUserWithGames(cloud.url, 3);
      let active = 0;
      let overlapped = false;
      cloud.onPush = async (n) => {
        active++;
        if (active > 1) overlapped = true;
        await sleep(100);
        active--;
        return n === 1 ? 500 : undefined; // the first round fails
      };
      await Promise.all([syncNow(user), syncNow(user), syncNow(user)]);
      assert.equal(overlapped, false);
      assert.deepEqual(cloud.pushes, [3, 3], "the failed round, then exactly one follow-up that succeeded");
      assert.equal(await dirtyGames(user), 0);
    }),
  );
});

test("a scheduler tick is skipped while the previous tick is still running", async () => {
  await withDb(() =>
    withCloud(async (cloud) => {
      await linkedUserWithGames(cloud.url, 1);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      cloud.onPush = async () => {
        await gate;
        return undefined;
      };
      const first = schedulerTick();
      await sleep(150);
      const skipped = [await schedulerTick(), await schedulerTick()];
      const pushesWhileBlocked = cloud.pushes.length;
      release();
      assert.deepEqual(skipped, [false, false], "skipped");
      assert.equal(pushesWhileBlocked, 1, "no second round was started by the skipped ticks");
      assert.equal(await first, true);
      assert.equal(await schedulerTick(), true, "the next tick after the slow one ran normally");
      assert.equal(cloud.pulls, 2);
    }),
  );
});
