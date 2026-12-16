// The PC's "the cloud changed something here" counter: a sync round that writes what came from the cloud bumps it (the open window polls
// it to know when to load its lists again), a round that brings nothing does not, and the endpoint answers only a signed-in caller.
// Fake cloud: test/syncHarness.ts.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import jwt from "jsonwebtoken";
import { db } from "../src/db/client";
import { workspaceIdFor } from "../src/db/workspace";
import { applyPull, applyRemap, forgetRecentRounds, syncNow, syncOnFocus } from "../src/modules/sync/localSync";
import { remoteChangeState, resetRemoteChanges } from "../src/modules/sync/remoteChanges";
import { wireDate } from "../src/modules/sync/syncWire";
import { ID } from "./helpers";
import { linkedUserWithGames, withCloud, withDb } from "./syncHarness";

const T = (iso: string) => new Date(iso);
const seqOf = (user: string) => remoteChangeState(user).seq;

const cloudGame = (user: string, id: string, extra: Record<string, unknown> = {}, updated = "2026-12-05T10:00:00.000Z") => ({
  _id: { $oid: id },
  userId: { $oid: user },
  title: "Hades",
  createdAt: wireDate(T("2026-12-01T10:00:00.000Z")),
  updatedAt: wireDate(T(updated)),
  ...extra,
});

async function localGame(user: string, id: string, data: Record<string, unknown> = {}, synced = true) {
  const updatedAt = (data.updatedAt as Date) ?? T("2026-12-01T10:00:00.000Z");
  return db().game.create({
    data: { id, userId: user, workspaceId: await workspaceIdFor(user), title: "Hades", createdAt: updatedAt, ...data, updatedAt, syncedUpdatedAt: synced ? updatedAt : null } as never,
  });
}

const makeUser = async (n = 1) => {
  const id = ID(n);
  await db().user.create({ data: { id, username: `u-${n}`, passwordHash: "x" } });
  await workspaceIdFor(id);
  return id;
};

test("a pull that brings a new document bumps the counter; the same document again, and a pull of nothing, do not", async () => {
  await withDb(async () => {
    resetRemoteChanges();
    const user = await makeUser();
    assert.deepEqual(remoteChangeState(user), { seq: 0, at: null });
    await applyPull({ changes: {}, deletes: [] });
    assert.equal(seqOf(user), 0, "nothing came down");
    await applyPull({ changes: { games: [cloudGame(user, ID(1))] }, deletes: [] });
    assert.equal(seqOf(user), 1);
    assert.ok(remoteChangeState(user).at, "and when");
    // The cloud sends back what this PC just pushed (the same content): nothing for the window to learn.
    await applyPull({ changes: { games: [cloudGame(user, ID(1), {}, "2026-12-05T10:00:03.000Z")] }, deletes: [] });
    assert.equal(seqOf(user), 1, "the echo of an own push is not a change");
  });
});

test("the echo of a game with empty artwork sources is not a change (the wire leaves empty objects out)", async () => {
  await withDb(async () => {
    resetRemoteChanges();
    const user = await makeUser();
    await localGame(user, ID(1), { artwork: { selectedSource: "manual", sources: {} } });
    // What the cloud sends back for it: the wire drops the empty `sources`.
    await applyPull({ changes: { games: [cloudGame(user, ID(1), { artwork: { selectedSource: "manual" } }, "2026-12-05T10:00:03.000Z")] }, deletes: [] });
    assert.equal(seqOf(user), 0);
    await applyPull({ changes: { games: [cloudGame(user, ID(1), { artwork: { selectedSource: "igdb" } }, "2026-12-06T10:00:00.000Z")] }, deletes: [] });
    assert.equal(seqOf(user), 1, "a real change of artwork still is one");
  });
});

test("a pulled edit of an existing document bumps the counter, one this PC's newer edit refuses does not", async () => {
  await withDb(async () => {
    resetRemoteChanges();
    const user = await makeUser();
    await localGame(user, ID(1));
    await localGame(user, ID(2), { updatedAt: T("2026-12-09T10:00:00.000Z") }, false); // edited here, not pushed yet
    await applyPull({ changes: { games: [cloudGame(user, ID(2), { progressStatus: "completed" })] }, deletes: [] });
    assert.equal(seqOf(user), 0, "this PC's newer edit wins: the cloud's copy is not written");
    await applyPull({ changes: { games: [cloudGame(user, ID(1), { progressStatus: "completed" })] }, deletes: [] });
    assert.equal(seqOf(user), 1);
    assert.equal((await db().game.findUnique({ where: { id: ID(1) } }))!.progressStatus, "completed");
  });
});

test("a delete that came down bumps the counter only when it removed something here", async () => {
  await withDb(async () => {
    resetRemoteChanges();
    const user = await makeUser();
    await localGame(user, ID(1));
    await localGame(user, ID(2), { updatedAt: T("2026-12-09T10:00:00.000Z") }, false);
    await applyPull({ changes: {}, deletes: [{ coll: "games", id: ID(7), deletedAt: "2026-12-05T10:00:00.000Z" }] });
    assert.equal(seqOf(user), 0, "never had it");
    await applyPull({ changes: {}, deletes: [{ coll: "games", id: ID(2), deletedAt: "2026-12-05T10:00:00.000Z" }] });
    assert.equal(seqOf(user), 0, "edited here after the delete: kept");
    await applyPull({ changes: {}, deletes: [{ coll: "games", id: ID(1), deletedAt: "2026-12-05T10:00:00.000Z" }] });
    assert.equal(seqOf(user), 1);
    assert.equal(await db().game.findUnique({ where: { id: ID(1) } }), null);
  });
});

test("an id merged away in the cloud bumps the counter", async () => {
  await withDb(async () => {
    resetRemoteChanges();
    const user = await makeUser();
    await localGame(user, ID(1), {}, false);
    await applyRemap({ coll: "games", from: ID(1), to: ID(2) });
    assert.equal(seqOf(user), 1);
  });
});

test("rounds: one that brings nothing, or only pushes, leaves the counter alone; one that pulls a change, or gets a document sent back, bumps it", async () => {
  await withDb(() =>
    withCloud(async (cloud) => {
      resetRemoteChanges();
      const user = await linkedUserWithGames(cloud.url, 2);
      await syncNow(user); // pushes two games, pulls nothing
      assert.deepEqual(cloud.pushes, [2]);
      assert.equal(seqOf(user), 0, "a push that changes nothing here is not a remote change");
      await syncNow(user);
      assert.equal(seqOf(user), 0);

      cloud.pullAnswer = () => ({
        serverTime: new Date().toISOString(),
        cursor: new Date().toISOString(),
        hasMore: false,
        changes: { games: [cloudGame(user, ID(1000), { title: "Renamed on the phone" }, "2026-12-10T10:00:00.000Z")] },
        deletes: [],
      });
      await syncNow(user);
      assert.equal(seqOf(user), 1, "the phone's edit came down");
      assert.equal((await db().game.findUnique({ where: { id: ID(1000) } }))!.title, "Renamed on the phone");

      // The cloud refuses a pushed document and sends its own copy back.
      cloud.pullAnswer = undefined;
      await db().game.update({ where: { id: ID(1001) }, data: { title: "Edited here", updatedAt: new Date() } });
      cloud.pushAnswer = () => ({ accepted: {}, rejected: { games: [cloudGame(user, ID(1001), { title: "The cloud's copy" }, "2026-12-11T10:00:00.000Z")] }, remapped: [], deletesAccepted: [] });
      await syncNow(user);
      assert.equal(seqOf(user), 2);
    }),
  );
});

test("a focus request starts a round, but not again within 15 seconds of any round, nor for an account that is not linked", async () => {
  await withDb(() =>
    withCloud(async (cloud) => {
      resetRemoteChanges();
      forgetRecentRounds();
      const stranger = await makeUser(5);
      assert.equal(await syncOnFocus(stranger), false, "not linked: nothing to sync");
      const user = await linkedUserWithGames(cloud.url, 1);
      assert.equal(await syncOnFocus(user), true);
      assert.equal(await syncOnFocus(user), false, "a round started a moment ago");
      await syncNow(user); // waits for the one it started (and the one it queued)
      assert.equal(await syncOnFocus(user), false, "still inside the 15 seconds");
      assert.equal(cloud.pulls >= 1, true);
    }),
  );
});

test("GET /sync/changes answers only a signed-in caller, with the counter and whether this PC syncs; POST /sync/soon too", async () => {
  process.env.JWT_SECRET = "test-secret";
  const { default: syncRouter } = await import("../src/modules/sync/syncRoutes");
  await withDb(() =>
    withCloud(async (cloud) => {
      resetRemoteChanges();
      forgetRecentRounds();
      const user = await linkedUserWithGames(cloud.url, 1);
      const app = express();
      app.use("/sync", syncRouter);
      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      try {
        assert.equal((await fetch(`${base}/sync/changes`)).status, 401);
        assert.equal((await fetch(`${base}/sync/changes`, { headers: { Authorization: "Bearer nope" } })).status, 401);
        assert.equal((await fetch(`${base}/sync/soon`, { method: "POST" })).status, 401);

        const headers = { Authorization: `Bearer ${jwt.sign({ id: user, name: "u" }, "test-secret")}` };
        let answer = await (await fetch(`${base}/sync/changes`, { headers })).json();
        assert.deepEqual(answer, { available: true, linked: true, seq: 0, at: null });
        await applyPull({ changes: { games: [cloudGame(user, ID(77))] }, deletes: [] });
        answer = await (await fetch(`${base}/sync/changes`, { headers })).json();
        assert.equal(answer.seq, 1);
        assert.ok(answer.at);

        const soon = await fetch(`${base}/sync/soon`, { method: "POST", headers });
        assert.equal(soon.status, 202);
        assert.deepEqual(await soon.json(), { started: true });
        assert.deepEqual(await (await fetch(`${base}/sync/soon`, { method: "POST", headers })).json(), { started: false }, "rate limited");
        await syncNow(user);

        const stranger = { Authorization: `Bearer ${jwt.sign({ id: ID(9), name: "x" }, "test-secret")}` };
        assert.deepEqual(await (await fetch(`${base}/sync/changes`, { headers: stranger })).json(), { available: true, linked: false, seq: 0, at: null });
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }),
  );
});
