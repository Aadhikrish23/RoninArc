// A deterministic library: written once to fixture.json, then loaded into BOTH Mongo and Postgres.
import fs from "node:fs";
const NOW = new Date("2026-12-15T10:00:00.000Z");
const oid = (n) => n.toString(16).padStart(24, "0");
const day = (n, h = 12) => new Date(NOW.getTime() - n * 86400000 + (h - 10) * 3600000).toISOString();
const USER = oid(900);
const statuses = ["playing", "paused", "plan", "completed", "dropped", "none", "playing", "plan", "plan", "completed", "paused", "none"];
const games = statuses.map((progressStatus, i) => ({
  _id: oid(100 + i), userId: USER, title: `Game ${i}`, igdbId: i % 3 ? 1000 + i : null, progressStatus,
  priorMinutes: i % 4 === 0 ? 600 : 0,
  providers: i % 3 === 0 ? { steam: { providerGameId: String(i), syncedAt: day(40), playtimeMinutes: 900 + i * 10, playtimeSyncedAt: day(20), lastPlayedAt: day(25) } } : {},
  artwork: { selectedSource: "igdb", sources: { igdb: `https://img/${i}.jpg` } },
  lastPlayedAt: i === 5 ? day(100) : null,
  createdAt: day(200 - i * 10), updatedAt: day(5),
}));
const sessions = [];
let sid = 1;
const add = (g, d, minutes, extra = {}) => sessions.push({ _id: oid(5000 + sid++), userId: USER, gameId: games[g]._id, startedAt: day(d), endedAt: day(d), durationMinutes: minutes, ...extra });
for (let i = 0; i < 60; i++) add(i % 12, i % 45, 20 + (i * 7) % 90);       // recent play, all games
add(2, 400, 120); add(3, 800, 60);                                         // old exact days
add(0, 30, 1800, { manual: true, precision: "month" });                     // "sometime in <month>"
add(4, 500, 600, { manual: true, precision: "year" });                      // "sometime in <year>"
add(6, 60, 90, { manual: true, precision: "day" });                         // dated by hand to a day
const activities = [
  { type: "STATUS_CHANGED", message: "Game 3 marked as completed", game: 3, d: 10 },
  { type: "STATUS_CHANGED", message: "Game 9 marked as completed", game: 9, d: 300 },
  { type: "STATUS_CHANGED", message: "Game 2 marked as plan", game: 2, d: 90 },
  { type: "STATUS_CHANGED", message: "Game 7 marked as plan to play", game: 7, d: 70 },
  { type: "STATUS_CHANGED", message: "Game 6 marked as playing", game: 6, d: 3 },
  { type: "GAME_ADDED", message: "Added Game 8", game: 8, d: 2 },
  { type: "GAME_ADDED", message: "Added Game 1", game: 1, d: 1 },
].map((a, i) => ({ _id: oid(9000 + i), userId: USER, type: a.type, message: a.message, gameId: games[a.game]._id, createdAt: day(a.d), updatedAt: day(a.d) }));
fs.writeFileSync("fixture.json", JSON.stringify({ NOW, USER, games, sessions, activities }, null, 1));
console.log(games.length, "games,", sessions.length, "sessions,", activities.length, "activities");
