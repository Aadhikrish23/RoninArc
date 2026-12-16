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

/** Waits until `condition` holds (polling), instead of guessing how long a busy machine needs. */
async function until(condition: () => boolean | Promise<boolean>, what: string, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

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
      const outstanding: Promise<unknown>[] = [];
      try {
        const first = syncNow(user);
        outstanding.push(first);
        await until(() => cloud.pushes.length === 1, "the first round's push to reach the cloud"); // the round is running and waiting for it
        // an edit made now was not part of the running round's push
        await db().game.create({ data: { id: ID(5000), userId: user, workspaceId: await workspaceIdFor(user), title: "Made during the round", createdAt: new Date(), updatedAt: new Date(), syncedUpdatedAt: null } as never });
        const followUps = Array.from({ length: 10 }, () => syncNow(user));
        outstanding.push(...followUps);
        assert.ok(followUps.every((p) => p === followUps[0]), "every caller during the round shares the one follow-up round");
        assert.notEqual(followUps[0], first);
        release();
        await Promise.all([first, ...followUps]);
        assert.equal(cloud.pulls, 2, "two rounds in all (each ends with one pull)");
        assert.deepEqual(cloud.pushes, [1, 1], "the follow-up round carried the edit made during the first one");
        assert.equal(await dirtyGames(user), 0);
        // all done: a later call starts a fresh round at once
        await syncNow(user);
        assert.equal(cloud.pulls, 3);
      } finally {
        release(); // a failing assertion must not leave the round stuck on the gate
        await Promise.allSettled(outstanding); // nothing outlives the test
      }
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
      const outstanding: Promise<unknown>[] = [];
      try {
        const first = schedulerTick();
        outstanding.push(first);
        await until(() => cloud.pushes.length === 1, "the first tick's round to reach the cloud");
        const skipped = [await schedulerTick(), await schedulerTick()];
        const pushesWhileBlocked = cloud.pushes.length;
        assert.deepEqual(skipped, [false, false], "skipped");
        assert.equal(pushesWhileBlocked, 1, "no second round was started by the skipped ticks");
        release();
        assert.equal(await first, true);
        assert.equal(await schedulerTick(), true, "the next tick after the slow one ran normally");
        assert.equal(cloud.pulls, 2);
      } finally {
        release();
        await Promise.allSettled(outstanding);
      }
    }),
  );
});

test("a tick that throws (the database is gone) lets the next tick run: the skip flag is reset", async () => {
  await withDb(() =>
    withCloud(async (cloud) => {
      await linkedUserWithGames(cloud.url, 1);
      await db().$executeRawUnsafe(`ALTER TABLE roninarc.sync_links RENAME TO sync_links_gone`);
      await assert.rejects(schedulerTick());
      await db().$executeRawUnsafe(`ALTER TABLE roninarc.sync_links_gone RENAME TO sync_links`);
      assert.equal(await schedulerTick(), true, "not skipped: the failed tick did not leave the flag set");
      assert.equal(cloud.pulls, 1);
    }),
  );
});
