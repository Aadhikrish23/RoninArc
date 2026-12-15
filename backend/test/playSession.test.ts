import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { initDb, db, closeDb } from "../src/db/client";
import { isId, newId } from "../src/db/ids";
import { touch } from "../src/db/touch";
import { workspaceIdFor } from "../src/db/workspace";
import playSessionService, { parseWhen } from "../src/modules/playSession/playSessionService";
import { sessionJson } from "../src/modules/playSession/playSessionStore";
import { lastTouched } from "../src/modules/library/backlog";
import { makeActivity } from "./rows";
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

const makeGame = async (userId: string, data: Record<string, unknown> = {}) =>
  db().game.create({ data: touch({ id: newId(), userId, workspaceId: await workspaceIdFor(userId), title: "Game", ...data }) as never });

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

const addSession = async (userId: string, gameId: string, data: Record<string, unknown> = {}) =>
  db().playSession.create({
    data: touch({ id: newId(), userId, workspaceId: await workspaceIdFor(userId), gameId, startedAt: new Date(), durationMinutes: 0, ...data }) as never,
  });

test("a session's JSON is what the Mongoose model sent: _id, ISO dates, no storage-only fields", () =>
  withDb(async () => {
    const userId = await makeUser();
    const game = await makeGame(userId);
    const started = await playSessionService.startSession(userId, game.id);
    const json = JSON.parse(JSON.stringify(started));
    assert.deepEqual(Object.keys(json), ["_id", "userId", "gameId", "startedAt", "endedAt", "durationMinutes", "manual", "precision", "createdAt", "updatedAt"]);
    assert.ok(isId(json._id));
    assert.equal(json.userId, userId);
    assert.equal(json.gameId, game.id);
    assert.equal(json.endedAt, null);
    assert.equal(json.durationMinutes, 0);
    assert.equal(json.manual, false);
    assert.equal(json.precision, "day");
    assert.match(json.startedAt, /^\d{4}-\d\d-\d\dT.*Z$/);
    const row = await db().playSession.findUniqueOrThrow({ where: { id: json._id } });
    assert.equal(row.workspaceId, await workspaceIdFor(userId));
    assert.deepEqual(sessionJson(row), started);
  }));

test("starting twice gives the open session back; ending closes it with its minutes; ending again finds nothing", () =>
  withDb(async () => {
    const userId = await makeUser();
    const game = await makeGame(userId);
    const first = await playSessionService.startSession(userId, game.id);
    const second = await playSessionService.startSession(userId, game.id);
    assert.equal(second._id, first._id);
    assert.equal(await db().playSession.count({ where: { userId } }), 1);

    // Started 90 minutes ago; the app last saw the game 30 minutes ago.
    await db().playSession.update({ where: { id: first._id }, data: { startedAt: new Date(Date.now() - 90 * 60_000) } });
    const ended = await playSessionService.endSession(userId, game.id, new Date(Date.now() - 30 * 60_000));
    assert.equal(ended!._id, first._id);
    assert.equal(ended!.durationMinutes, 60);
    assert.ok(ended!.endedAt);
    assert.equal(await playSessionService.endSession(userId, game.id), null);
  }));

test("a last-seen time outside the session is kept between its start and now", () =>
  withDb(async () => {
    const userId = await makeUser();
    const game = await makeGame(userId);
    const s = await playSessionService.startSession(userId, game.id);
    const before = await playSessionService.endSession(userId, game.id, new Date(s.startedAt.getTime() - 60_000));
    assert.equal(before!.endedAt!.getTime(), s.startedAt.getTime());
    assert.equal(before!.durationMinutes, 0);

    const t = await playSessionService.startSession(userId, game.id);
    const after = await playSessionService.endSession(userId, game.id, new Date(Date.now() + 3_600_000));
    assert.ok(Math.abs(after!.endedAt!.getTime() - Date.now()) < 10_000);
    assert.equal(after!._id, t._id);
  }));

test("a session nobody ended for over 12 hours is closed with no minutes, and a fresh one starts", () =>
  withDb(async () => {
    const userId = await makeUser();
    const game = await makeGame(userId);
    const stale = await addSession(userId, game.id, { startedAt: hoursAgo(13) });
    const started = await playSessionService.startSession(userId, game.id);
    assert.notEqual(started._id, stale.id);
    const closed = await db().playSession.findUniqueOrThrow({ where: { id: stale.id } });
    assert.ok(closed.endedAt);
    assert.equal(closed.durationMinutes, 0);
    assert.ok(closed.updatedAt >= stale.updatedAt);
    assert.equal(await db().playSession.count({ where: { userId, gameId: game.id, endedAt: null } }), 1);
  }));

test("recent sessions are newest first, skip hand-dated ones, honour the limit and carry the game (null when it is gone)", () =>
  withDb(async () => {
    const userId = await makeUser();
    const hades = await makeGame(userId, { title: "Hades" });
    const gone = await makeGame(userId, { title: "Gone" });
    await addSession(userId, hades.id, { startedAt: hoursAgo(3), durationMinutes: 5 });
    await addSession(userId, hades.id, { startedAt: hoursAgo(1), durationMinutes: 6 });
    await addSession(userId, hades.id, { startedAt: hoursAgo(2), durationMinutes: 7, manual: true, precision: "month" });
    await addSession(userId, gone.id, { startedAt: hoursAgo(2.5), durationMinutes: 8 });
    await db().game.deleteMany({ where: { id: gone.id } });

    const recent = await playSessionService.getRecentSessions(userId, 10);
    assert.deepEqual(recent.map((s) => s.durationMinutes), [6, 8, 5]);
    assert.equal(recent[0].gameId.title, "Hades");
    assert.equal(recent[0].gameId._id, hades.id);
    assert.equal(recent[1].gameId, null);
    assert.equal((await playSessionService.getRecentSessions(userId, 1)).length, 1);
    assert.deepEqual(await playSessionService.getRecentSessions(await makeUser(), 10), []);
  }));

test("playtime stats total every session, count finished ones, and name the most played game while it is in the library", () =>
  withDb(async () => {
    const userId = await makeUser();
    const hades = await makeGame(userId, { title: "Hades" });
    const celeste = await makeGame(userId, { title: "Celeste" });
    await addSession(userId, hades.id, { endedAt: new Date(), durationMinutes: 60 });
    await addSession(userId, celeste.id, { endedAt: new Date(), durationMinutes: 30 });
    await addSession(userId, celeste.id, { endedAt: new Date(), durationMinutes: 45, manual: true });
    await addSession(userId, celeste.id, { endedAt: null, durationMinutes: 0 });
    await addSession(await makeUser(), hades.id, { durationMinutes: 9999 });

    const stats = await playSessionService.getUserPlaytimeStats(userId);
    assert.equal(stats.totalMinutes, 135);
    assert.equal(stats.totalHours, 2.3);
    assert.equal(stats.totalSessions, 2, "finished and not typed in by hand");
    assert.equal(stats.averageSessionMinutes, 68);
    assert.equal(stats.mostPlayedGame?.title, "Celeste", "75 minutes in all, a hand-dated entry included");
    assert.equal(stats.mostPlayedMinutes, 75);
    await db().game.deleteMany({ where: { id: celeste.id } });
    const without = await playSessionService.getUserPlaytimeStats(userId);
    assert.equal(without.mostPlayedGame, null, "the most played game only counts while it is in the library");
    assert.equal(without.mostPlayedMinutes, 0);
  }));

test("a game's playtime counts its sessions and the store's hours; last played ignores hand-dated month and year entries", () =>
  withDb(async () => {
    const userId = await makeUser();
    const game = await makeGame(userId, { priorMinutes: 120 });
    const recent = hoursAgo(5);
    await addSession(userId, game.id, { startedAt: recent, endedAt: recent, durationMinutes: 30 });
    await addSession(userId, game.id, { startedAt: hoursAgo(1), endedAt: hoursAgo(1), durationMinutes: 600, manual: true, precision: "year" });
    const stats = await playSessionService.getGamePlaytime(userId, game.id);
    assert.equal(stats.totalHours, 12.5);
    assert.equal(stats.lastPlayed!.getTime(), recent.getTime());
    assert.deepEqual(await playSessionService.getGamePlaytime(userId, newId()), { totalHours: 0, lastPlayed: null });
  }));

test("past play: a day, month and year entry are stored as typed in and listed newest first; removing one leaves a sync tombstone", () =>
  withDb(async () => {
    const userId = await makeUser();
    const game = await makeGame(userId);
    const day = parseWhen("2023-12-25")!;
    const month = parseWhen("2023-12")!;
    const year = parseWhen("2022")!;
    const a = await playSessionService.addPastPlay(userId, game.id, 600, day);
    await playSessionService.addPastPlay(userId, game.id, 1200, month);
    await playSessionService.addPastPlay(userId, game.id, 300, year);
    assert.equal(a.manual, true);
    assert.equal(a.precision, "day");
    assert.equal(a.durationMinutes, 600);
    assert.equal(a.startedAt.getTime(), day.startedAt.getTime());
    assert.equal(a.endedAt!.getTime(), day.startedAt.getTime());

    const list = await playSessionService.listPastPlay(userId, game.id);
    assert.deepEqual(list.map((s) => s.precision), ["day", "month", "year"]);
    assert.deepEqual(await playSessionService.listPastPlay(await makeUser(), game.id), []);

    assert.equal(await playSessionService.deletePastPlay(await makeUser(), game.id, a._id), false, "someone else's");
    assert.equal(await playSessionService.deletePastPlay(userId, game.id, a._id), true);
    assert.equal(await playSessionService.deletePastPlay(userId, game.id, a._id), false);
    assert.equal(await db().playSession.count({ where: { userId } }), 2);
    const tombstones = await db().tombstone.findMany({ where: { userId } });
    assert.deepEqual(tombstones.map((t) => [t.coll, t.docId]), [["playSessions", a._id]]);

    // A launch RoninArc recorded is not "past play": it cannot be removed this way.
    const launch = await playSessionService.startSession(userId, game.id);
    assert.equal(await playSessionService.deletePastPlay(userId, game.id, launch._id), false);
  }));

test("lastTouched takes the latest exact session and the latest 'marked as playing' activity, not month or year entries", () =>
  withDb(async () => {
    const userId = await makeUser();
    const game = await makeGame(userId);
    const day = hoursAgo(48);
    await addSession(userId, game.id, { startedAt: day });
    await addSession(userId, game.id, { startedAt: hoursAgo(1), manual: true, precision: "month" });
    const marked = hoursAgo(24);
    await makeActivity(userId, { type: "STATUS_CHANGED", message: `${game.title} marked as Playing`, gameId: game.id, createdAt: hoursAgo(72) });
    await makeActivity(userId, { type: "STATUS_CHANGED", message: `${game.title} marked as Playing`, gameId: game.id, createdAt: marked });
    await makeActivity(userId, { type: "STATUS_CHANGED", message: `${game.title} marked as Paused`, gameId: game.id, createdAt: hoursAgo(0.1) });
    const touched = await lastTouched(userId);
    assert.equal(touched.get(game.id)!.getTime(), marked.getTime());
  }));
