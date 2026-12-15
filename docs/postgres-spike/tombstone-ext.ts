import assert from "node:assert/strict";
import { prisma } from "./db.ts";

const SYNCED = { Game: "games", Note: "notes", Collection: "collections", Review: "reviews", PlaySession: "playSessions", Activity: "activities" } as const;
// The Prisma version of tombstonePlugin: every app delete leaves a tombstone, in the same transaction.
const app = prisma.$extends({
  query: {
    $allModels: {
      async delete({ model, args, query }: any) {
        const coll = (SYNCED as any)[model];
        if (!coll) return query(args);
        return (prisma as any).$transaction(async (tx: any) => {
          const row = await tx[model[0].toLowerCase() + model.slice(1)].findFirst({ where: args.where, select: { id: true, userId: true } });
          const out = await tx[model[0].toLowerCase() + model.slice(1)].delete(args);
          if (row) await tx.tombstone.create({ data: { coll, docId: row.id, userId: row.userId, deletedAt: new Date() } });
          return out;
        });
      },
      async deleteMany({ model, args, query }: any) {
        const coll = (SYNCED as any)[model];
        if (!coll) return query(args);
        return (prisma as any).$transaction(async (tx: any) => {
          const d = tx[model[0].toLowerCase() + model.slice(1)];
          const rows = await d.findMany({ where: args.where, select: { id: true, userId: true } });
          const out = await d.deleteMany(args);
          if (rows.length) await tx.tombstone.createMany({ data: rows.map((r: any) => ({ coll, docId: r.id, userId: r.userId, deletedAt: new Date() })) });
          return out;
        });
      },
    },
  },
});
const id = (n: number) => n.toString(16).padStart(24, "0"), u = id(7);
await prisma.game.createMany({ data: [1, 2, 3].map((n) => ({ id: id(n), userId: u, title: "G" + n })) });
await app.game.delete({ where: { id: id(1) } });
await app.game.deleteMany({ where: { userId: u } });
const t = await prisma.tombstone.findMany({ where: { userId: u }, orderBy: { docId: "asc" } });
assert.deepEqual(t.map((x) => [x.coll, x.docId]), [["games", id(1)], ["games", id(2)], ["games", id(3)]]);
assert.equal(await prisma.game.count({ where: { userId: u } }), 0);
console.log("app deletes leave tombstones (delete + deleteMany, same transaction): ok");
await prisma.$disconnect();
