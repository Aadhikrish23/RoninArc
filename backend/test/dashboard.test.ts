// The dashboard's numbers must not change with the move to Postgres. `fixtures/dashboard-expected.json` is the output of the
// MongoDB version (the `main` branch) on `fixtures/dashboard-fixture.json`: the spike's library plus four sessions at 00:30
// and 23:30 local time on the two daylight-saving change days of 2026 (docs/postgres-spike/capture-dashboard-mongo.cts).
// The dashboard groups play by the SERVER's local day, so the time zone is a DST one (this machine's may have none).
process.env.TZ = "America/New_York";

import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { initDb, db, closeDb } from "../src/db/client";
import { workspaceIdFor } from "../src/db/workspace";
import dashboardOverviewService from "../src/modules/dashboard/dashboardOverviewService";
import { testEnv } from "./helpers";

const load = (name: string) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const fixture = load("dashboard-fixture.json");
const expected = load("dashboard-expected.json");
const date = (v: unknown) => (v ? new Date(v as string) : null);

async function withFixture(run: () => Promise<void>) {
  const { env, cleanup } = await testEnv();
  try {
    await initDb(env);
    await db().user.create({ data: { id: fixture.USER, username: "dashboard-fixture", passwordHash: "x" } });
    const workspaceId = await workspaceIdFor(fixture.USER);
    await db().game.createMany({
      data: fixture.games.map((g: any) => ({
        id: g._id, userId: g.userId, workspaceId, title: g.title, igdbId: g.igdbId, progressStatus: g.progressStatus, priorMinutes: g.priorMinutes,
        providers: g.providers, artwork: g.artwork, lastPlayedAt: date(g.lastPlayedAt), createdAt: date(g.createdAt)!, updatedAt: date(g.updatedAt)!,
      })),
    });
    await db().playSession.createMany({
      data: fixture.sessions.map((s: any) => ({
        id: s._id, userId: s.userId, workspaceId, gameId: s.gameId, startedAt: date(s.startedAt)!, endedAt: date(s.endedAt), durationMinutes: s.durationMinutes,
        manual: !!s.manual, precision: s.precision ?? "day", createdAt: date(s.startedAt)!, updatedAt: date(s.startedAt)!,
      })),
    });
    await db().activity.createMany({
      data: fixture.activities.map((a: any) => ({
        id: a._id, userId: a.userId, workspaceId, type: a.type, message: a.message, gameId: a.gameId ?? null, createdAt: date(a.createdAt)!, updatedAt: date(a.updatedAt)!,
      })),
    });
    await run();
  } finally {
    mock.restoreAll();
    await closeDb();
    await cleanup();
  }
}

test("the test runs in a time zone with daylight saving", () => {
  assert.equal(new Date(2026, 2, 8, 0, 30).toISOString(), "2026-03-08T05:30:00.000Z", "00:30 before the clocks go forward is EST");
  assert.equal(new Date(2026, 2, 8, 23, 30).toISOString(), "2026-03-09T03:30:00.000Z", "23:30 the same day is EDT");
});

test("the dashboard overview from Postgres is the one the MongoDB version gave, DST days included", () =>
  withFixture(async () => {
    const overview = await dashboardOverviewService.getOverview(fixture.USER, new Date(fixture.NOW));
    assert.deepEqual(overview, expected);
    // The late-evening and just-after-midnight sessions land on their own local day, on both sides of each clock change.
    const day = (date: string) => overview.playtime.history.find((h) => h.date === date)?.games.map((g) => [g.game.title, g.minutes]);
    assert.deepEqual(day("2026-03-08"), [["Game 1", 35], ["Game 0", 25]]);
    assert.deepEqual(day("2026-11-01"), [["Game 8", 58], ["Game 2", 50], ["Game 0", 45]]);
  }));

test("another account's sessions do not reach the dashboard", () =>
  withFixture(async () => {
    const other = "0000000000000000000003e7";
    await db().user.create({ data: { id: other, username: "other", passwordHash: "x" } });
    const overview = await dashboardOverviewService.getOverview(other, new Date(fixture.NOW));
    assert.equal(overview.playtime.totalMinutes, 0);
    assert.deepEqual(overview.playtime.history, []);
  }));
