// Runs the MONGO dashboard (from the `main` worktree) on fixture.json and writes the result.
process.env.TZ = "America/New_York";
const fs = require("node:fs");
const mongoose = require("mongoose");
const WT = "E:/RoninArc-gate-a/main-wt/backend/src/modules";
async function main() {
  const LibraryGame = require(`${WT}/library/LibraryGame.ts`).default;
  const PlaySession = require(`${WT}/playSession/PlaySessionModel.ts`).default;
  const Activity = require(`${WT}/activity/ActivityModel.ts`).default;
  const svc = require(`${WT}/dashboard/dashboardOverviewService.ts`).default;
  await mongoose.connect("mongodb://127.0.0.1:27143/dash_capture");
  await mongoose.connection.dropDatabase();
  const fx = JSON.parse(fs.readFileSync("fixture.json", "utf8"));
  const O = (v: string) => new mongoose.Types.ObjectId(v);
  const D = (v: any) => (v ? new Date(v) : null);
  const opts = { timestamps: false } as any;
  await LibraryGame.insertMany(fx.games.map((g: any) => ({
    _id: O(g._id), userId: O(g.userId), title: g.title, igdbId: g.igdbId, progressStatus: g.progressStatus, priorMinutes: g.priorMinutes,
    providers: Object.fromEntries(Object.entries(g.providers).map(([k, v]: any) => [k, { ...v, syncedAt: D(v.syncedAt), playtimeSyncedAt: D(v.playtimeSyncedAt), lastPlayedAt: D(v.lastPlayedAt) }])),
    artwork: g.artwork, lastPlayedAt: D(g.lastPlayedAt), createdAt: D(g.createdAt), updatedAt: D(g.updatedAt),
  })), opts);
  await PlaySession.insertMany(fx.sessions.map((s: any) => ({
    _id: O(s._id), userId: O(s.userId), gameId: O(s.gameId), startedAt: D(s.startedAt), endedAt: D(s.endedAt), durationMinutes: s.durationMinutes,
    manual: !!s.manual, precision: s.precision ?? "day", createdAt: D(s.startedAt), updatedAt: D(s.startedAt),
  })), opts);
  await Activity.insertMany(fx.activities.map((a: any) => ({
    _id: O(a._id), userId: O(a.userId), gameId: O(a.gameId), type: a.type, message: a.message, createdAt: D(a.createdAt), updatedAt: D(a.updatedAt),
  })), opts);
  const out = await svc.getOverview(fx.USER, new Date(fx.NOW));
  fs.writeFileSync("expected.json", JSON.stringify(out, null, 1));
  console.log("history days", out.playtime.history.length, "tz", new Date(2026, 2, 8, 0, 30).toISOString());
  await mongoose.disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
