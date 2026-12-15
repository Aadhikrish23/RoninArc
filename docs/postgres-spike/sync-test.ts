import assert from "node:assert/strict";
import { prisma } from "./cloudDb.ts";
import { applyPush, pull } from "./sync.ts";

const oid = (n: number) => n.toString(16).padStart(24, "0");
const O = (id: string) => ({ $oid: id });
const Dt = (iso: string | Date) => ({ $date: new Date(iso).toISOString() });
const ME = oid(1), OTHER = oid(2);
let passed = 0;
const test = async (name: string, fn: () => Promise<void>) => { try { await fn(); passed++; console.log("  ok  ", name); } catch (e: any) { console.log("  FAIL", name, "\n      ", e.message.split("\n")[0]); process.exitCode = 1; } };
const game = (id: string, over: any = {}) => ({ _id: O(id), title: "Hades", igdbId: 1145360, tags: ["roguelike"], providers: { steam: { appId: 1 } }, exePath: "D:\\Games\\Hades.exe", progressStatus: "plan", updatedAt: Dt("2026-12-01T10:00:00Z"), createdAt: Dt("2026-12-01T10:00:00Z"), ...over });

console.log("Sync on Prisma + PGlite");
await test("a pushed game is accepted and comes back in the same wire format, without the PC-only .exe path", async () => {
  const r = await applyPush(ME, { changes: { games: [game(oid(10))] } });
  assert.deepEqual(r.accepted.games, [{ id: oid(10), updatedAt: "2026-12-01T10:00:00.000Z" }]);
  const stored = await prisma.game.findUnique({ where: { id: oid(10) } });
  assert.equal(stored?.exePath, "", "exePath must not be stored from the wire");
  const p = await pull(ME);
  const g = p.changes.games[0];
  assert.deepEqual(g._id, O(oid(10)));
  assert.equal(g.title, "Hades");
  assert.ok(g.createdAt.$date && g.updatedAt.$date, "dates in {$date} form");
  assert.equal(g.exePath, undefined);
  assert.ok(g.changedAt.$date, "the author time travels with the document");
});
await test("the later change wins; an older one is refused and the cloud's version is sent back", async () => {
  await applyPush(ME, { changes: { games: [game(oid(10), { progressStatus: "playing", updatedAt: Dt("2026-12-05T10:00:00Z") })] } });
  assert.equal((await prisma.game.findUnique({ where: { id: oid(10) } }))?.progressStatus, "playing");
  const r = await applyPush(ME, { changes: { games: [game(oid(10), { progressStatus: "dropped", updatedAt: Dt("2026-12-02T10:00:00Z") })] } });
  assert.equal(r.rejected.games.length, 1);
  assert.equal(r.rejected.games[0].progressStatus, "playing");
  assert.equal((await prisma.game.findUnique({ where: { id: oid(10) } }))?.progressStatus, "playing");
});
await test("the same game added on two devices becomes one; its notes and collections follow the survivor", async () => {
  const r = await applyPush(ME, {
    changes: {
      games: [game(oid(11), { updatedAt: Dt("2026-12-03T10:00:00Z") })], // same igdbId as oid(10)
      notes: [{ _id: O(oid(50)), gameId: O(oid(11)), text: "Boon notes", updatedAt: Dt("2026-12-03T10:00:00Z") }],
      collections: [{ _id: O(oid(60)), name: "Roguelikes", gameIds: [O(oid(11))], updatedAt: Dt("2026-12-03T10:00:00Z") }],
    },
  });
  assert.deepEqual(r.remapped, [{ coll: "games", from: oid(11), to: oid(10) }]);
  assert.equal(await prisma.game.count({ where: { userId: ME } }), 1);
  assert.equal((await prisma.note.findUnique({ where: { id: oid(50) } }))?.gameId, oid(10));
  assert.deepEqual((await prisma.collection.findUnique({ where: { id: oid(60) } }))?.gameIds, [oid(10)]);
});
await test("a merge in a LATER push rewrites what already points at the merged-away id (array and single refs)", async () => {
  await applyPush(ME, { changes: { games: [game(oid(20), { title: "Celeste", igdbId: null, rawgId: 777, updatedAt: Dt("2026-12-04T10:00:00Z") })] } });
  await applyPush(ME, { changes: { notes: [{ _id: O(oid(51)), gameId: O(oid(20)), text: "x", updatedAt: Dt("2026-12-04T11:00:00Z") }], collections: [{ _id: O(oid(61)), name: "Platformers", gameIds: [O(oid(20))], updatedAt: Dt("2026-12-04T11:00:00Z") }] } });
  const r = await applyPush(ME, { changes: { games: [game(oid(21), { title: "Celeste", igdbId: 999, rawgId: 777, updatedAt: Dt("2026-12-06T10:00:00Z") })] } });
  assert.deepEqual(r.remapped, [{ coll: "games", from: oid(21), to: oid(20) }]);
  const g = await prisma.game.findUnique({ where: { id: oid(20) } });
  assert.equal(g?.igdbId, 999, "merged copy keeps both ids");
  assert.equal(g?.rawgId, 777);
  // (oid(21) merged into oid(20): nothing may still point at the merged-away id)
  assert.equal((await prisma.note.findUnique({ where: { id: oid(51) } }))?.gameId, oid(20));
  const stale = await prisma.collection.count({ where: { gameIds: { has: oid(21) } } });
  assert.equal(stale, 0);
});
await test("refs already stored to an id that later merges away are rewritten (array_replace in SQL)", async () => {
  // A note and a collection arrive first, pointing at a game id the cloud hasn't seen yet...
  await applyPush(ME, { changes: { notes: [{ _id: O(oid(53)), gameId: O(oid(24)), text: "early" }], collections: [{ _id: O(oid(64)), name: "Indie", gameIds: [O(oid(24)), O(oid(10))] }] } });
  assert.equal((await prisma.note.findUnique({ where: { id: oid(53) } }))?.gameId, oid(24));
  // ...then that game turns out to be Hades (igdbId 1145360), which the cloud already has as oid(10).
  const r = await applyPush(ME, { changes: { games: [game(oid(24), { updatedAt: Dt("2026-12-09T10:00:00Z") })] } });
  assert.deepEqual(r.remapped, [{ coll: "games", from: oid(24), to: oid(10) }]);
  assert.equal((await prisma.note.findUnique({ where: { id: oid(53) } }))?.gameId, oid(10), "single ref rewritten");
  const col = (await prisma.collection.findUnique({ where: { id: oid(64) } }))!;
  assert.ok(col.gameIds.includes(oid(10)) && !col.gameIds.includes(oid(24)), "array ref rewritten: " + col.gameIds.map((x) => x.slice(-2)));
});
await test("two collections with the same name merge their game lists", async () => {
  await applyPush(ME, { changes: { games: [game(oid(30), { title: "Hollow Knight", igdbId: 2000 })] } });
  const r = await applyPush(ME, { changes: { collections: [{ _id: O(oid(62)), name: "Roguelikes", gameIds: [O(oid(30))], updatedAt: Dt("2026-12-07T10:00:00Z") }] } });
  assert.equal(r.remapped[0]?.to, oid(60));
  assert.deepEqual([...(await prisma.collection.findUnique({ where: { id: oid(60) } }))!.gameIds].sort(), [oid(10), oid(30)].sort());
});
await test("a delete is recorded, pulled by other devices, and refused if the item was edited after it", async () => {
  const r = await applyPush(ME, { deletes: [{ coll: "notes", id: O(oid(50)), deletedAt: Dt("2026-12-20T10:00:00Z") }] });
  assert.deepEqual(r.deletesAccepted, [oid(50)]);
  assert.equal(await prisma.note.count({ where: { id: oid(50) } }), 0);
  const p = await pull(ME);
  assert.ok(p.deletes.some((d) => d.coll === "notes" && d.id === oid(50)));
  const refused = await applyPush(ME, { deletes: [{ coll: "games", id: O(oid(10)), deletedAt: Dt("2026-12-01T00:00:00Z") }] });
  assert.equal(refused.rejected.games.length, 1);
  assert.equal(await prisma.game.count({ where: { id: oid(10) } }), 1);
});
await test("a push can't touch or attach to another account's data", async () => {
  await applyPush(OTHER, { changes: { games: [game(oid(70), { title: "Secret", igdbId: 4242 })] } });
  const r = await applyPush(ME, { changes: { notes: [{ _id: O(oid(52)), gameId: O(oid(70)), text: "snoop" }], games: [game(oid(70), { title: "Hijack" })] } });
  assert.equal(await prisma.note.count({ where: { id: oid(52) } }), 0, "note on someone else's game is skipped");
  assert.equal((await prisma.game.findUnique({ where: { id: oid(70) } }))?.title, "Secret", "someone else's id can't be overwritten");
  assert.deepEqual(r.accepted.notes ?? [], []);
  const col = await applyPush(ME, { changes: { collections: [{ _id: O(oid(63)), name: "Mine", gameIds: [O(oid(70)), O(oid(10))] }] } });
  assert.deepEqual((await prisma.collection.findUnique({ where: { id: oid(63) } }))?.gameIds, [oid(10)], "foreign id dropped from the list");
  assert.equal(col.accepted.collections.length, 1);
  assert.equal(await prisma.game.count({ where: { userId: ME, igdbId: 4242 } }), 0, "natural-key merge never crosses accounts");
});
await test("a device claiming a far-future time can't win every later edit", async () => {
  await applyPush(ME, { changes: { games: [game(oid(80), { title: "Future", igdbId: 5, updatedAt: Dt("2099-01-01T00:00:00Z") })] } });
  const g = await prisma.game.findUnique({ where: { id: oid(80) } });
  assert.ok(g!.changedAt!.getTime() < Date.now() + 6 * 60_000);
});
await test("junk is ignored: bad ids, unknown collections, operators in field names", async () => {
  const r = await applyPush(ME, { changes: { games: [{ _id: "nope", title: "x" }, { ...game(oid(81), { igdbId: 6 }), $set: { userId: OTHER }, "a.b": 1 }], bogus: [{}] } as any });
  assert.equal(r.accepted.games.length, 1);
  assert.equal((await prisma.game.findUnique({ where: { id: oid(81) } }))?.userId, ME);
});
await test("pull only returns what changed since the cursor, for this user only", async () => {
  const all = await pull(ME);
  assert.ok(all.changes.games.length >= 3);
  assert.ok(all.changes.games.every((g: any) => g.userId.$oid === ME));
  const none = await pull(ME, new Date(Date.now() + 60_000).toISOString());
  assert.deepEqual(none.changes, {});
});
console.log(`\n${passed} passed`);
await prisma.$disconnect();
