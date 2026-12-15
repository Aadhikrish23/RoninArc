// The PC app's own client: every delete through it leaves a tombstone (the Mongoose tombstonePlugin, as a Prisma extension).
import { prisma } from "./db.ts";
const COLL: Record<string, string> = { Game: "games", Note: "notes", Collection: "collections", Review: "reviews", PlaySession: "playSessions", Activity: "activities" };
const lower = (m: string) => m[0].toLowerCase() + m.slice(1);
export const app = prisma.$extends({
  query: {
    $allModels: {
      async delete({ model, args, query }: any) {
        const coll = COLL[model];
        if (!coll) return query(args);
        return (prisma as any).$transaction(async (tx: any) => {
          const row = await tx[lower(model)].findFirst({ where: args.where, select: { id: true, userId: true } });
          const out = await tx[lower(model)].delete(args);
          if (row) await tx.tombstone.create({ data: { coll, docId: row.id, userId: row.userId, deletedAt: new Date() } });
          return out;
        });
      },
      async deleteMany({ model, args, query }: any) {
        const coll = COLL[model];
        if (!coll) return query(args);
        return (prisma as any).$transaction(async (tx: any) => {
          const d = tx[lower(model)];
          const rows = await d.findMany({ where: args.where, select: { id: true, userId: true } });
          const out = await d.deleteMany(args);
          if (rows.length) await tx.tombstone.createMany({ data: rows.map((r: any) => ({ coll, docId: r.id, userId: r.userId, deletedAt: new Date() })) });
          return out;
        });
      },
    },
  },
});
