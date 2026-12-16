// A PC whose clock is off. The cloud's "newer change wins" rule compares when each change was made, and a PC stamps its edits with its own
// clock: a PC 10 s behind lost to a phone edit made seconds BEFORE it. The PC now sends its clock with a push (`clientNow`), the cloud
// shifts the PC's times by the difference, and the PC applies the cloud's documents with the difference it learned from the cloud's clock.
// The wire stays compatible: an old PC sends no `clientNow` (the cloud then judges as before), an old cloud ignores the extra field.
import test from "node:test";
import assert from "node:assert/strict";
import { db } from "../src/db/client";
import { workspaceIdFor } from "../src/db/workspace";
import { applyPush } from "../src/modules/sync/cloudSync";
import { applyPull, forgetClockOffset, syncNow } from "../src/modules/sync/localSync";
import { CLOCK_DEAD_BAND_MS, MAX_CLOCK_OFFSET_MS, MAX_SAMPLE_RTT_MS, SERVER_TIME_HEADER, offsetFromClientNow, offsetFromServerTime } from "../src/modules/sync/syncClock";
import { pcNow, testClockOffsetMs } from "../src/shared/clock";
import { touch } from "../src/db/touch";
import { wireDate } from "../src/modules/sync/syncWire";
import { ID } from "./helpers";
import { linkedUserWithGames, withCloud, withDb } from "./syncHarness";

const oid = (id: string) => ({ $oid: id });
const ago = (ms: number, from = NOW) => new Date(from - ms);
// "Now" for the whole file: the cloud's future cap reads the real clock, so the scenarios are laid out around it.
const NOW = Date.now();
const S = 1000;

async function makeUser(n: number) {
  const id = ID(n);
  await db().user.create({ data: { id, username: `u-${n}`, passwordHash: "x" } });
  await workspaceIdFor(id);
  return id;
}

/** The cloud's own copy of a game, last edited at `editedAt` (cloud clock). */
async function cloudGame(userId: string, id: string, editedAt: Date, extra: Record<string, unknown> = {}) {
  return db().game.create({
    data: { id, userId, workspaceId: await workspaceIdFor(userId), title: "Celeste", progressStatus: "completed", createdAt: editedAt, updatedAt: editedAt, ...extra } as never,
  });
}

/** What a PC sends for the game: the edit, stamped with the PC's clock. */
const pcDoc = (userId: string, id: string, stamped: Date, status = "playing") => ({
  _id: oid(id),
  userId: oid(userId),
  title: "Celeste",
  progressStatus: status,
  createdAt: wireDate(ago(60 * 60 * S)),
  updatedAt: wireDate(stamped),
});

const statusOf = async (id: string) => (await db().game.findUnique({ where: { id } }))!.progressStatus;

/* ------------------------------------------------------------------ */
/* The cloud: a push that carries the PC's clock                       */
/* ------------------------------------------------------------------ */

test("cloud: a PC whose clock is 10 s behind wins over an edit made seconds before its own (the rehearsal failure), when it sends clientNow", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    // The phone set Celeste at T (cloud clock). Two seconds later, really, the PC set it to playing: its clock said T + 2 s - 10 s.
    const T = ago(3 * S);
    await cloudGame(user, ID(10), T);
    const stamped = new Date(+T + 2 * S - 10 * S);
    const result = await applyPush(user, { changes: { games: [pcDoc(user, ID(10), stamped)] }, clientNow: new Date(NOW - 10 * S).toISOString() }, new Date(NOW));
    assert.deepEqual(result.rejected, {}, "taken, not refused");
    assert.equal(result.accepted.games.length, 1);
    assert.equal(await statusOf(ID(10)), "playing");
    assert.equal(+new Date(result.accepted.games[0].updatedAt), +T + 2 * S, "its time, in the cloud's clock");
  });
});

test("cloud: the same push without clientNow (a 2.x PC) is judged as before: refused, and the cloud's copy comes back", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    const T = ago(3 * S);
    await cloudGame(user, ID(10), T);
    const result = await applyPush(user, { changes: { games: [pcDoc(user, ID(10), new Date(+T + 2 * S - 10 * S))] } }, new Date(NOW));
    assert.deepEqual(result.accepted, {});
    assert.equal(result.rejected.games.length, 1);
    assert.equal(await statusOf(ID(10)), "completed");
  });
});

test("cloud: a PC whose clock is 10 s ahead cannot beat a really newer cloud edit", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    // The PC edited at real NOW-3 s (its clock: NOW+7 s). The phone edited after that, at NOW-1 s.
    await cloudGame(user, ID(10), ago(1 * S));
    const stamped = new Date(NOW - 3 * S + 10 * S);
    const body = { changes: { games: [pcDoc(user, ID(10), stamped)] } };

    // As 2.x judged it (no clock sent): the 10 s head start wins. This is the old behaviour, unchanged for old PCs.
    const old = await applyPush(user, body, new Date(NOW));
    assert.equal(old.accepted.games.length, 1);
    assert.equal(await statusOf(ID(10)), "playing");

    await db().game.update({ where: { id: ID(10) }, data: { progressStatus: "completed", updatedAt: ago(1 * S), changedAt: null, appliedAt: null } });
    const fixed = await applyPush(user, { ...body, clientNow: new Date(NOW + 10 * S).toISOString() }, new Date(NOW));
    assert.deepEqual(fixed.accepted, {});
    assert.equal(fixed.rejected.games.length, 1, "the cloud's newer copy goes back to the PC");
    assert.equal(await statusOf(ID(10)), "completed");
  });
});

test("cloud: a clientNow that is not a date, or an absurd one, is ignored: the old rule applies", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    const T = ago(3 * S);
    await cloudGame(user, ID(10), T);
    const stamped = new Date(+T + 2 * S - 10 * S);
    const bad: unknown[] = [
      "not a date",
      "",
      null,
      42,
      { nope: 1 },
      [],
      new Date(NOW - 10 * S - MAX_CLOCK_OFFSET_MS - S).toISOString(), // the PC says it is more than a day behind
      new Date(NOW + MAX_CLOCK_OFFSET_MS + S).toISOString(), // ... or more than a day ahead
      "1970-01-01T00:00:00.000Z",
      "9999-12-31T23:59:59.999Z",
    ];
    for (const clientNow of bad) {
      const result = await applyPush(user, { changes: { games: [pcDoc(user, ID(10), stamped)] }, clientNow } as never, new Date(NOW));
      assert.deepEqual(result.accepted, {}, `clientNow ${JSON.stringify(clientNow)} must not shift anything`);
      assert.equal(await statusOf(ID(10)), "completed");
    }
  });
});

test("cloud: the five-minute future cap still applies after the correction", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    // A PC 10 s behind that claims an edit three days from now.
    const far = new Date(NOW + 3 * 86_400_000 - 10 * S);
    const result = await applyPush(user, { changes: { games: [pcDoc(user, ID(11), far)] }, clientNow: new Date(NOW - 10 * S).toISOString() }, new Date(NOW));
    const authored = +new Date(result.accepted.games[0].updatedAt);
    assert.ok(authored <= Date.now() + 5 * 60_000 + S && authored > Date.now() + 4 * 60_000, "capped at five minutes ahead");
  });
});

test("cloud: a delete is corrected the same way: a PC 10 s behind deleting after the phone's edit removes it; without clientNow it does not", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    const T = ago(3 * S);
    await cloudGame(user, ID(10), T);
    // The PC deleted it 2 s after the phone's edit: its clock said T + 2 s - 10 s.
    const deletedAt = new Date(+T + 2 * S - 10 * S).toISOString();

    const old = await applyPush(user, { deletes: [{ coll: "games", id: ID(10), deletedAt }] }, new Date(NOW));
    assert.deepEqual(old.deletesAccepted, []);
    assert.equal(old.rejected.games.length, 1, "judged as before");
    assert.equal(await db().game.count(), 1);

    const fixed = await applyPush(user, { deletes: [{ coll: "games", id: ID(10), deletedAt }], clientNow: new Date(NOW - 10 * S).toISOString() }, new Date(NOW));
    assert.deepEqual(fixed.deletesAccepted, [ID(10)]);
    assert.equal(await db().game.count(), 0);
  });
});

test("cloud: a PC whose clock is ahead cannot delete what the phone edited after it, with clientNow", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    await cloudGame(user, ID(10), ago(1 * S));
    // Deleted at real NOW-3 s, before the phone's edit; the PC's clock was 10 s ahead.
    const deletedAt = new Date(NOW - 3 * S + 10 * S).toISOString();
    const result = await applyPush(user, { deletes: [{ coll: "games", id: ID(10), deletedAt }], clientNow: new Date(NOW + 10 * S).toISOString() }, new Date(NOW));
    assert.deepEqual(result.deletesAccepted, []);
    assert.equal(result.rejected.games.length, 1);
    assert.equal(await db().game.count(), 1);
  });
});

test("cloud: a push with no document times (updatedAt missing) is still stamped with the cloud's own clock, whatever clientNow says", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    const doc: any = pcDoc(user, ID(12), new Date(NOW));
    delete doc.updatedAt;
    const result = await applyPush(user, { changes: { games: [doc] }, clientNow: new Date(NOW - 10 * S).toISOString() }, new Date(NOW));
    const authored = +new Date(result.accepted.games[0].updatedAt);
    assert.ok(Math.abs(authored - Date.now()) < 5 * S, "now, not shifted by the offset");
  });
});

/* ------------------------------------------------------------------ */
/* The two clock measurements                                          */
/* ------------------------------------------------------------------ */

test("offsetFromClientNow: cloud receipt minus the PC's clock; 0 for anything unusable, and at most a day either way", () => {
  const received = new Date(NOW);
  assert.equal(offsetFromClientNow(new Date(NOW - 10 * S).toISOString(), received), 10 * S);
  assert.equal(offsetFromClientNow(new Date(NOW + 10 * S).toISOString(), received), -10 * S);
  assert.equal(offsetFromClientNow({ $date: new Date(NOW - 5 * S).toISOString() }, received), 5 * S, "the wire's date wrapper is read too");
  assert.equal(offsetFromClientNow(undefined, received), 0);
  assert.equal(offsetFromClientNow("garbage", received), 0);
  assert.equal(offsetFromClientNow(new Date(NOW - MAX_CLOCK_OFFSET_MS).toISOString(), received), MAX_CLOCK_OFFSET_MS, "exactly a day is still taken");
  assert.equal(offsetFromClientNow(new Date(NOW - MAX_CLOCK_OFFSET_MS - 1).toISOString(), received), 0);
});

test("offsetFromServerTime: the cloud's clock minus the PC's, read at the middle of the call; unusable samples are dropped", () => {
  const sent = new Date(NOW);
  const received = new Date(NOW + 200);
  // The cloud stamped its answer at the middle of the call, 10 s ahead of the PC.
  assert.equal(offsetFromServerTime(new Date(NOW + 100 + 10 * S).toISOString(), sent, received), 10 * S);
  assert.equal(offsetFromServerTime(new Date(NOW + 100 - 10 * S).toISOString(), sent, received), -10 * S);
  assert.equal(offsetFromServerTime(undefined, sent, received), undefined);
  assert.equal(offsetFromServerTime("garbage", sent, received), undefined);
  assert.equal(offsetFromServerTime(new Date(NOW + 100 + MAX_CLOCK_OFFSET_MS + 1).toISOString(), sent, received), undefined);
  // A call that took long (the cloud was waking up) says nothing about the clocks.
  assert.equal(offsetFromServerTime(new Date(NOW).toISOString(), sent, new Date(NOW + MAX_SAMPLE_RTT_MS + 1)), undefined);
});

test("a difference under the dead-band (2 s) is not a skewed clock: both measurements give 0 there, and a real skew is still corrected", () => {
  assert.equal(CLOCK_DEAD_BAND_MS, 2_000);
  const received = new Date(NOW);
  // The cloud's side: transit time of a push on a good clock must not move the PC's edits forward.
  assert.equal(offsetFromClientNow(new Date(NOW - 50).toISOString(), received), 0, "50 ms of transit");
  assert.equal(offsetFromClientNow(new Date(NOW - 1_500).toISOString(), received), 0, "1.5 s");
  assert.equal(offsetFromClientNow(new Date(NOW + 1_500).toISOString(), received), 0, "1.5 s the other way");
  assert.equal(offsetFromClientNow(new Date(NOW - 1_999).toISOString(), received), 0);
  assert.equal(offsetFromClientNow(new Date(NOW - 2_000).toISOString(), received), 2_000, "from 2 s it is applied");
  assert.equal(offsetFromClientNow(new Date(NOW - 2_500).toISOString(), received), 2_500);
  assert.equal(offsetFromClientNow(new Date(NOW + 2_500).toISOString(), received), -2_500);
  // The PC's side.
  const sent = new Date(NOW);
  const answered = new Date(NOW + 200);
  assert.equal(offsetFromServerTime(new Date(NOW + 100 + 1_500).toISOString(), sent, answered), 0);
  assert.equal(offsetFromServerTime(new Date(NOW + 100 - 1_500).toISOString(), sent, answered), 0);
  assert.equal(offsetFromServerTime(new Date(NOW + 100 + 2_500).toISOString(), sent, answered), 2_500);
  assert.equal(offsetFromServerTime(new Date(NOW + 100 - 2_500).toISOString(), sent, answered), -2_500);
});

/* ------------------------------------------------------------------ */
/* The test-only clock                                                 */
/* ------------------------------------------------------------------ */

test("RONINARC_TEST_CLOCK_OFFSET_MS skews this PC's clock only outside the packaged app and the cloud", () => {
  const set = (env: Record<string, string | undefined>) => testClockOffsetMs(env as NodeJS.ProcessEnv);
  assert.equal(set({}), 0);
  assert.equal(set({ RONINARC_TEST_CLOCK_OFFSET_MS: "-10000" }), -10000);
  assert.equal(set({ RONINARC_TEST_CLOCK_OFFSET_MS: "10000" }), 10000);
  assert.equal(set({ RONINARC_TEST_CLOCK_OFFSET_MS: "10000", ELECTRON_EMBEDDED: "1" }), 0, "never in the packaged app");
  assert.equal(set({ RONINARC_TEST_CLOCK_OFFSET_MS: "10000", CLOUD_MODE: "true" }), 0, "never in the cloud");
  assert.equal(set({ RONINARC_TEST_CLOCK_OFFSET_MS: "soon" }), 0);
  assert.equal(set({ RONINARC_TEST_CLOCK_OFFSET_MS: "" }), 0);
  assert.equal(set({ RONINARC_TEST_CLOCK_OFFSET_MS: "Infinity" }), 0);
});

async function withClockOffset(ms: number, run: () => Promise<void>) {
  process.env.RONINARC_TEST_CLOCK_OFFSET_MS = String(ms);
  try {
    await run();
  } finally {
    delete process.env.RONINARC_TEST_CLOCK_OFFSET_MS;
  }
}

test("with the test offset on, pcNow() and touch() carry it; with it off they do not", async () => {
  const off = Math.abs(+pcNow() - Date.now());
  assert.ok(off < 1000);
  await withClockOffset(-10 * S, async () => {
    assert.ok(Math.abs(+pcNow() - (Date.now() - 10 * S)) < 1000);
    assert.ok(Math.abs(+touch({}).updatedAt - (Date.now() - 10 * S)) < 1000);
  });
  assert.ok(Math.abs(+touch({}).updatedAt - Date.now()) < 1000);
});

/* ------------------------------------------------------------------ */
/* This PC: what it sends, and how it judges what comes down          */
/* ------------------------------------------------------------------ */

test("PC: a push carries clientNow (this PC's clock, just before sending), and the extra field is all that is new in the body", async () => {
  await withDb(() =>
    withCloud(async (cloud) => {
      const user = await linkedUserWithGames(cloud.url, 3);
      const before = Date.now();
      await syncNow(user);
      const after = Date.now();
      assert.equal(cloud.bodies.length, 1);
      assert.deepEqual(Object.keys(cloud.bodies[0]).sort(), ["changes", "clientNow", "deletes"]);
      const sent = Date.parse(cloud.bodies[0].clientNow);
      assert.ok(sent >= before && sent <= after, "an ISO time from this PC's clock");
      assert.match(cloud.bodies[0].clientNow, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    }),
  );
});

test("PC: with its clock set 10 s back, clientNow says so", async () => {
  await withDb(() =>
    withCloud(async (cloud) => {
      const user = await linkedUserWithGames(cloud.url, 1);
      await withClockOffset(-10 * S, async () => {
        await syncNow(user);
      });
      const off = Date.now() - Date.parse(cloud.bodies[0].clientNow);
      assert.ok(off > 9 * S && off < 12 * S, `clientNow was ${off} ms behind`);
    }),
  );
});

/** A game made on this PC at `stampedAt` (its clock) and edited again while a push is on its way: it is waiting to be pushed when the pull arrives. */
async function editedDuringPush(cloud: any, user: string, id: string, stampedAt: Date) {
  cloud.onPush = async () => {
    await db().game.update({ where: { id }, data: { title: "Edited on the PC", updatedAt: stampedAt } });
    return undefined;
  };
  void user;
}

test("PC: the cloud's copy of a game this PC edited later (by the real clock) does not overwrite the edit when this PC's clock is 10 s behind", async () => {
  await withDb(() =>
    withCloud(async (cloud) => {
      const user = await linkedUserWithGames(cloud.url, 1);
      const id = ID(1000);
      // The cloud's copy of the game was made 3 s ago (cloud clock). The PC edited it 1 s ago, really: its clock said 11 s ago.
      const cloudCopy = {
        _id: oid(id),
        userId: oid(user),
        title: "Game 0",
        createdAt: wireDate(ago(60 * S)),
        updatedAt: wireDate(ago(3 * S, Date.now())),
      };
      cloud.pullAnswer = () => ({ serverTime: new Date().toISOString(), cursor: new Date().toISOString(), hasMore: false, changes: { games: [cloudCopy] }, deletes: [] });
      await editedDuringPush(cloud, user, id, new Date(Date.now() - 11 * S));
      await withClockOffset(-10 * S, async () => {
        await syncNow(user);
      });
      assert.equal((await db().game.findUnique({ where: { id } }))!.title, "Edited on the PC", "the later edit stands, and goes up next round");
    }),
  );
});

test("PC: without the offset knowledge (a clock that is right) the same older cloud copy is also ignored, and a really newer cloud copy still wins", async () => {
  await withDb(() =>
    withCloud(async (cloud) => {
      const user = await linkedUserWithGames(cloud.url, 1);
      const id = ID(1000);
      // The PC edited 5 s ago; the cloud's copy is from 1 s ago: the cloud's is newer and wins, as always.
      const cloudCopy = { _id: oid(id), userId: oid(user), title: "From the phone", createdAt: wireDate(ago(60 * S, Date.now())), updatedAt: wireDate(ago(1 * S, Date.now())) };
      cloud.pullAnswer = () => ({ serverTime: new Date().toISOString(), cursor: new Date().toISOString(), hasMore: false, changes: { games: [cloudCopy] }, deletes: [] });
      await editedDuringPush(cloud, user, id, new Date(Date.now() - 5 * S));
      await syncNow(user);
      assert.equal((await db().game.findUnique({ where: { id } }))!.title, "From the phone");
    }),
  );
});

test("PC: applyPull given the cloud-minus-PC difference keeps a local edit that is newer in the cloud's terms, and still takes one that is older", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    const ws = await workspaceIdFor(user);
    const T = new Date("2026-12-05T10:00:00.000Z"); // the cloud's copy
    const make = async (id: string, localStamp: Date) =>
      db().game.create({ data: { id, userId: user, workspaceId: ws, title: "Local", createdAt: T, updatedAt: localStamp, syncedUpdatedAt: null } as never });
    const remote = (id: string) => ({ _id: oid(id), userId: oid(user), title: "Cloud", createdAt: wireDate(T), updatedAt: wireDate(T) });

    // This PC's clock is 10 s behind the cloud's (difference +10 s). Edit A: really 5 s after the cloud's copy (stamp T-5 s). Edit B: really 5 s before (stamp T-15 s).
    await make(ID(1), new Date(+T - 5 * S));
    await make(ID(2), new Date(+T - 15 * S));
    await applyPull({ changes: { games: [remote(ID(1)), remote(ID(2))] }, deletes: [] }, undefined, 10 * S);
    assert.equal((await db().game.findUnique({ where: { id: ID(1) } }))!.title, "Local");
    assert.equal((await db().game.findUnique({ where: { id: ID(2) } }))!.title, "Cloud");

    // Today's behaviour without the difference: both are taken from the cloud (this is the bug).
    await db().game.update({ where: { id: ID(1) }, data: { title: "Local", updatedAt: new Date(+T - 5 * S), syncedUpdatedAt: null } });
    await applyPull({ changes: { games: [remote(ID(1))] }, deletes: [] });
    assert.equal((await db().game.findUnique({ where: { id: ID(1) } }))!.title, "Cloud");
  });
});

test("PC: a delete from the cloud is judged with the difference too (a local edit newer in the cloud's terms survives it)", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    const ws = await workspaceIdFor(user);
    const D = new Date("2026-12-05T10:00:00.000Z"); // the cloud's delete
    for (const [n, stamp] of [[1, new Date(+D - 5 * S)], [2, new Date(+D - 15 * S)]] as const) {
      await db().game.create({ data: { id: ID(n), userId: user, workspaceId: ws, title: "Local", createdAt: D, updatedAt: stamp, syncedUpdatedAt: null } as never });
    }
    const deletes = [ID(1), ID(2)].map((id) => ({ coll: "games", id, deletedAt: D.toISOString() }));
    await applyPull({ changes: {}, deletes }, undefined, 10 * S);
    assert.deepEqual((await db().game.findMany({ select: { id: true } })).map((g) => g.id), [ID(1)], "only the edit that is really after the delete survives");
  });
});

test("PC: a game deleted here while the answer was on its way is not brought back by an old cloud copy, with the difference applied to the tombstone's clock", async () => {
  await withDb(async () => {
    const user = await makeUser(1);
    const T = new Date("2026-12-05T10:00:00.000Z");
    // Deleted here 5 s after the cloud's copy, by this PC's clock, 10 s behind: it stamped T-5 s.
    await db().tombstone.create({ data: { id: ID(500), coll: "games", docId: ID(1), userId: user, workspaceId: await workspaceIdFor(user), deletedAt: new Date(+T - 5 * S), pushed: false } as never });
    const remote = { _id: oid(ID(1)), userId: oid(user), title: "Cloud", createdAt: wireDate(T), updatedAt: wireDate(T) };
    await applyPull({ changes: { games: [remote] }, deletes: [] }, undefined, 10 * S);
    assert.equal(await db().game.count(), 0, "still deleted");
    await applyPull({ changes: { games: [remote] }, deletes: [] });
    assert.equal(await db().game.count(), 1, "(without the difference the old copy came back)");
  });
});

test("PC: what a push is answered with (its own copy of a game it refused) is judged with the cloud's clock from the answer's header; with no header it is judged as before", async () => {
  for (const withHeader of [true, false]) {
    await withDb(() =>
      withCloud(async (cloud) => {
        const user = await linkedUserWithGames(cloud.url, 1);
        forgetClockOffset(user); // what an earlier test measured for this account id
        const id = ID(1000);
        const copy = { _id: oid(id), userId: oid(user), title: "Cloud", createdAt: wireDate(ago(60 * S, Date.now())), updatedAt: wireDate(ago(3 * S, Date.now())) };
        cloud.pushAnswer = () => ({ accepted: {}, rejected: { games: [copy] }, remapped: [], deletesAccepted: [] });
        if (withHeader) cloud.pushHeaders = () => ({ [SERVER_TIME_HEADER]: new Date().toISOString() });
        // This PC's clock is 10 s behind: it edited the game 1 s ago, really, and stamped it 11 s ago.
        await editedDuringPush(cloud, user, id, new Date(Date.now() - 11 * S));
        // The pull that follows says nothing about the clock, so the push's answer is all there is to go by.
        cloud.pullAnswer = () => ({ cursor: new Date().toISOString(), hasMore: false, changes: {}, deletes: [] });
        await withClockOffset(-10 * S, async () => {
          await syncNow(user);
        });
        const title = (await db().game.findUnique({ where: { id } }))!.title;
        assert.equal(title, withHeader ? "Edited on the PC" : "Cloud");
      }),
    );
  }
});

test("the cloud's sync routes put its clock in the push answer's header and read clientNow (no body change)", async () => {
  const routes = await import("node:fs").then((fs) => fs.readFileSync(new URL("../src/modules/sync/syncRoutes.ts", import.meta.url), "utf8"));
  assert.match(routes, /SERVER_TIME_HEADER/);
  assert.match(routes, /res\.locals\.receivedAt/);
});
