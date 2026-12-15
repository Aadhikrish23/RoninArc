process.env.TZ = "America/New_York";
import fs from "node:fs";
// TZ must be America/New_York when this runs: "23:30 and 00:30 local time" on the two DST-change days.
const fx = JSON.parse(fs.readFileSync("fixture.json", "utf8"));
const oid = (n) => n.toString(16).padStart(24, "0");
let n = 7000;
const add = (g, at, minutes) => fx.sessions.push({ _id: oid(n++), userId: fx.USER, gameId: fx.games[g]._id, startedAt: at.toISOString(), endedAt: new Date(at.getTime() + minutes * 60000).toISOString(), durationMinutes: minutes, manual: false, precision: "day" });
// Spring forward (2026-03-08, 02:00 -> 03:00) and fall back (2026-11-01, 02:00 -> 01:00), New York.
add(0, new Date(2026, 2, 8, 0, 30), 25);
add(1, new Date(2026, 2, 8, 23, 30), 35);
add(0, new Date(2026, 10, 1, 0, 30), 45);
add(2, new Date(2026, 10, 1, 23, 30), 50);
for (const s of fx.sessions.slice(-4)) console.log(s.startedAt, new Date(s.startedAt).toString());
fs.writeFileSync("fixture.json", JSON.stringify(fx, null, 1));
