import assert from "node:assert/strict";
import { prisma as pc } from "./db.ts";
import { prisma as cloud } from "./cloudDb.ts";
import { app } from "./appClient.ts";
import { applyPush, pull } from "./sync.ts";
import { syncRound, pendingCounts, type Transport } from "./localSync.ts";

const oid = (n: number) => n.toString(16).padStart(24, "0");
const ME = oid(1);
const O = (id: string) => ({ $oid: id });
const Dt = (v: string | Date) => ({ $date: new Date(v).toISOString() });
const wire = (o: any) => JSON.parse(JSON.stringify(o)); // what HTTP does to it
const transport: Transport = { push: async (b) => wire(await applyPush(ME, wire(b))), pull: async (s) => wire(await pull(ME, s)) };
const round = async () => { cursor = await syncRound(transport, ME, cursor); };
let cursor: string | undefined;
const phone = (changes: any, deletes?: any) => applyPush(ME, wire({ changes, deletes }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
const test = async (name: string, fn: () => Promise<void>) => { try { await fn(); passed++; console.log("  ok  ", name); } catch (e: any) { console.log("  FAIL", name, "\n      ", e.stack.split("\n").slice(0, 3).join("\n       ")); process.exitCode = 1; } };
const same = async (model: string) => {
  const strip = (r: any) => { const { exePath, syncedUpdatedAt, changedAt, appliedAt, updatedAt, ...rest } = r; return JSON.stringify(Object.entries(rest).sort()); };
  const a = (await (pc as any)[model].findMany({ orderBy: { id: "asc" } })).map(strip), b = (await (cloud as any)[model].findMany({ orderBy: { id: "asc" } })).map(strip);
  assert.deepEqual(a, b, `${model}: PC and cloud differ`);
};

console.log("PC (Prisma + PGlite) <-> cloud (Prisma + PGlite)");
await test("a game made on the PC goes up once, keeps its .exe path to itself, and the PC then has nothing pending", async () => {
  await app.game.create({ data: { id: oid(10), userId: ME, title: "Hades", igdbId: 1145360, exePath: "D:\\Games\\Hades.exe", tags: ["roguelike"], providers: { steam: { appId: 1 } } } });
  assert.deepEqual(await pendingCounts(ME), { changes: 1, deletes: 0 });
  await round();
  const up = await cloud.game.findUnique({ where: { id: oid(10) } });
  assert.equal(up?.title, "Hades"); assert.equal(up?.exePath, "");
  assert.deepEqual(await pendingCounts(ME), { changes: 0, deletes: 0 });
  assert.equal((await pc.game.findUnique({ where: { id: oid(10) } }))?.exePath, "D:\\Games\\Hades.exe");
  await round(); // nothing changed: nothing goes up, nothing comes down
  assert.deepEqual(await pendingCounts(ME), { changes: 0, deletes: 0 });
  await same("game");
});
await test("a change from the phone reaches the PC, the .exe path survives, and it is not sent back up", async () => {
  await sleep(20);
  await phone({ games: [{ _id: O(oid(10)), title: "Hades", igdbId: 1145360, tags: ["roguelike"], providers: {}, progressStatus: "completed", updatedAt: Dt(new Date()), createdAt: Dt("2026-12-01") }] });
  await round();
  const g = await pc.game.findUnique({ where: { id: oid(10) } });
  assert.equal(g?.progressStatus, "completed"); assert.equal(g?.exePath, "D:\\Games\\Hades.exe");
  assert.deepEqual(await pendingCounts(ME), { changes: 0, deletes: 0 }, "a pulled change isn't dirty");
  await same("game");
});
await test("both edited: the later edit wins on both sides", async () => {
  await sleep(20);
  await phone({ games: [{ _id: O(oid(10)), title: "Hades", igdbId: 1145360, tags: [], providers: {}, progressStatus: "dropped", updatedAt: Dt(new Date(Date.now() - 60_000)), createdAt: Dt("2026-12-01") }] }).catch(() => {});
  await app.game.update({ where: { id: oid(10) }, data: { progressStatus: "playing" } }); // PC edit is newer than the phone's
  await round();
  assert.equal((await cloud.game.findUnique({ where: { id: oid(10) } }))?.progressStatus, "playing");
  assert.equal((await pc.game.findUnique({ where: { id: oid(10) } }))?.progressStatus, "playing");
  await sleep(20);
  await phone({ games: [{ _id: O(oid(10)), title: "Hades", igdbId: 1145360, tags: [], providers: {}, progressStatus: "plan", updatedAt: Dt(new Date(Date.now() + 1000)), createdAt: Dt("2026-12-01") }] });
  await round(); // now the phone's edit is the later one
  assert.equal((await pc.game.findUnique({ where: { id: oid(10) } }))?.progressStatus, "plan");
  await same("game");
});
await test("the same game added on the PC and the phone while offline becomes one, with notes and lists following", async () => {
  await app.game.create({ data: { id: oid(20), userId: ME, title: "Celeste", igdbId: 2020, exePath: "D:\\Celeste.exe" } });
  await app.note.create({ data: { id: oid(21), userId: ME, gameId: oid(20), text: "strawberries" } });
  await app.collection.create({ data: { id: oid(22), userId: ME, name: "Platformers", gameIds: [oid(20)] } });
  await phone({ games: [{ _id: O(oid(25)), title: "Celeste", igdbId: 2020, tags: [], providers: {}, updatedAt: Dt(new Date(Date.now() + 2000)), createdAt: Dt(new Date()) }], collections: [{ _id: O(oid(26)), name: "Platformers", gameIds: [O(oid(25))], updatedAt: Dt(new Date(Date.now() + 2000)) }] });
  await round(); await round();
  const games = await pc.game.findMany({ where: { igdbId: 2020 } });
  assert.equal(games.length, 1, "one Celeste on the PC");
  assert.equal(await cloud.game.count({ where: { igdbId: 2020 } }), 1, "one Celeste in the cloud");
  const survivor = games[0].id;
  assert.equal((await pc.note.findUnique({ where: { id: oid(21) } }))?.gameId, survivor, "the note follows the surviving game");
  const cols = await pc.collection.findMany({ where: { name: "Platformers" } });
  assert.equal(cols.length, 1); assert.deepEqual(cols[0].gameIds, [survivor], "one game, listed once");
  assert.equal(games[0].exePath, "D:\\Celeste.exe", "the PC keeps its path");
  assert.deepEqual(await pendingCounts(ME), { changes: 0, deletes: 0 });
  await same("game"); await same("note"); await same("collection");
});
await test("deleting on the PC deletes in the cloud (with its tombstone); deleting on the phone deletes on the PC", async () => {
  await app.note.delete({ where: { id: oid(21) } });
  assert.deepEqual(await pendingCounts(ME), { changes: 0, deletes: 1 });
  await round();
  assert.equal(await cloud.note.count({ where: { id: oid(21) } }), 0);
  assert.equal(await cloud.tombstone.count({ where: { docId: oid(21) } }), 1);
  assert.deepEqual(await pendingCounts(ME), { changes: 0, deletes: 0 });
  await phone({}, [{ coll: "collections", id: O(oid(22)), deletedAt: Dt(new Date(Date.now() + 1000)) }]).catch(() => {});
  await phone({ collections: [{ _id: O(oid(70)), name: "Temp", gameIds: [], updatedAt: Dt(new Date()) }] });
  await round();
  assert.equal(await pc.collection.count({ where: { name: "Temp" } }), 1);
  await phone({}, [{ coll: "collections", id: O(oid(70)), deletedAt: Dt(new Date(Date.now() + 1000)) }]);
  await round();
  assert.equal(await pc.collection.count({ where: { name: "Temp" } }), 0, "phone's delete reached the PC");
  assert.deepEqual(await pendingCounts(ME), { changes: 0, deletes: 0 }, "and isn't pushed back as a PC delete");
});
await test("a delete made on the PC just before a round isn't undone by the cloud's older copy", async () => {
  await app.game.create({ data: { id: oid(30), userId: ME, title: "Doomed", igdbId: 3030 } });
  await round();
  await sleep(20);
  await app.game.delete({ where: { id: oid(30) } }); // deleted here; the cloud hasn't heard
  const data = wire(await pull(ME));
  const { applyPull } = await import("./localSync.ts");
  await applyPull(data); // the old copy comes down first
  assert.equal(await pc.game.count({ where: { id: oid(30) } }), 0, "stays deleted");
  await round();
  assert.equal(await cloud.game.count({ where: { id: oid(30) } }), 0, "and the delete goes up");
});
await test("a phone edit made after the PC deleted it brings the game back to the PC", async () => {
  await app.game.create({ data: { id: oid(40), userId: ME, title: "Edited Late", igdbId: 4040 } });
  await round();
  await app.game.delete({ where: { id: oid(40) } });
  await phone({ games: [{ _id: O(oid(40)), title: "Edited Late", igdbId: 4040, tags: [], providers: {}, progressStatus: "playing", updatedAt: Dt(new Date(Date.now() + 5000)), createdAt: Dt(new Date()) }] });
  await round();
  assert.equal((await pc.game.findUnique({ where: { id: oid(40) } }))?.progressStatus, "playing");
});
await test("everything agrees at the end", async () => { for (const m of ["game", "note", "collection", "review", "playSession", "activity"]) await same(m); });
console.log(`\n${passed} passed`);
await pc.$disconnect(); await cloud.$disconnect();
