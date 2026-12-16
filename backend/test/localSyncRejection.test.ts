// A sync round that fails in the worst way (the database itself is gone) must not leave an unhandled rejection behind
// (server.ts reports those to Sentry), and one round's outcome must not stop the next. Fake cloud: test/syncHarness.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { db } from "../src/db/client";
import { syncNow } from "../src/modules/sync/localSync";
import { dirtyGames, linkedUserWithGames, withCloud, withDb } from "./syncHarness";

/** Unhandled rejections seen while `run` and a few turns of the event loop afterwards. */
async function unhandledDuring(run: () => Promise<void>): Promise<unknown[]> {
  const seen: unknown[] = [];
  const spy = (reason: unknown) => seen.push(reason);
  process.on("unhandledRejection", spy);
  try {
    await run();
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    process.off("unhandledRejection", spy);
  }
  return seen;
}

test("a failing round whose failure cannot even be recorded (the database is gone) resolves and leaves no unhandled rejection", async () => {
  await withDb(() =>
    withCloud(async (cloud) => {
      const user = await linkedUserWithGames(cloud.url, 10);
      // The cloud refuses the push, and by then the table the failure would be written to no longer exists.
      cloud.onPush = async () => {
        await db().$executeRawUnsafe(`DROP TABLE roninarc.sync_links`);
        return 500;
      };
      const seen = await unhandledDuring(async () => {
        await syncNow(user); // resolves (it used to reject, and its cleanup chain rejected on its own, unhandled)
      });
      assert.deepEqual(seen, []);
      assert.equal(await dirtyGames(user), 10, "the failed push marked nothing synced");
    }),
  );
});

test("a round that cannot even read the link (the database is gone) resolves; the next round still runs", async () => {
  await withDb(() =>
    withCloud(async (cloud) => {
      const user = await linkedUserWithGames(cloud.url, 3);
      await db().$executeRawUnsafe(`ALTER TABLE roninarc.sync_links RENAME TO sync_links_gone`);
      const seen = await unhandledDuring(async () => {
        await syncNow(user);
        await syncNow(user); // an earlier round's outcome never stops the next one
      });
      assert.deepEqual(seen, []);
      assert.deepEqual(cloud.pushes, []);
    }),
  );
});

test("syncNow still hands its caller the round's own outcome, and rounds of one account never overlap", async () => {
  await withDb(() =>
    withCloud(async (cloud) => {
      const user = await linkedUserWithGames(cloud.url, 120);
      let active = 0;
      let overlapped = false;
      cloud.onPush = async () => {
        active++;
        if (active > 1) overlapped = true;
        await new Promise((resolve) => setTimeout(resolve, 30));
        active--;
        return undefined;
      };
      await Promise.all([syncNow(user), syncNow(user), syncNow(user)]);
      assert.equal(overlapped, false);
      assert.equal(await dirtyGames(user), 0);
      assert.deepEqual(cloud.pushes, [100, 20], "the later rounds found nothing left to push");
    }),
  );
});
