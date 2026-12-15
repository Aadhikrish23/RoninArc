import { AsyncLocalStorage } from "node:async_hooks";
import type { PrismaClient } from "../generated/prisma/client";
import { newId } from "./ids";

/** Prisma model (camelCase) -> the collection name the sync protocol uses for its tombstones. */
export const TOMBSTONED = {
  game: "games",
  collection: "collections",
  review: "reviews",
  note: "notes",
  playSession: "playSessions",
  activity: "activities",
  recommendationFeedback: "feedback",
} as const;

type RowRef = { id: string; userId: string; workspaceId: string };

/** Rows per INSERT: 4 parameters a row, far under Postgres' 65,535 limit and the ~500-row bulk rule. */
const CHUNK = 500;
const TX_OPTIONS = { maxWait: 60_000, timeout: 300_000 };
const SELECT = { id: true, userId: true, workspaceId: true } as const;

const lowerFirst = (name: string) => name[0].toLowerCase() + name.slice(1);

async function writeTombstones(tx: any, coll: string, rows: RowRef[]): Promise<void> {
  const deletedAt = new Date().toISOString();
  for (let start = 0; start < rows.length; start += CHUNK) {
    const params: unknown[] = [coll, deletedAt];
    const tuples = rows.slice(start, start + CHUNK).map((row) => {
      params.push(newId(), row.id, row.userId, row.workspaceId);
      const at = params.length - 3; // $at is the new id, then doc id, user id, workspace id
      return `($${at}, $1, $${at + 1}, $${at + 2}, $${at + 3}, $2::timestamptz, false)`;
    });
    await tx.$executeRawUnsafe(
      `INSERT INTO roninarc.tombstones (id, coll, doc_id, user_id, workspace_id, deleted_at, pushed) VALUES ${tuples.join(", ")}`,
      ...params,
    );
  }
}

/** The transaction client a caller got from `db().$transaction(async (tx) => ...)`, so the delete hooks can join it. */
const currentTx = new AsyncLocalStorage<any>();

const BATCH_ERROR =
  "Deleting synced records inside a batch $transaction([...]) is not supported: use the callback form, $transaction(async (tx) => ...)";

/**
 * Every delete of a synced model leaves a tombstone (so the deletion reaches the other devices), in the same
 * transaction as the delete itself. Port of the Mongoose tombstone plugin and of docs/postgres-spike/tombstone-ext.ts.
 *
 * Outside a caller's transaction the hook opens its own. Inside `db().$transaction(async (tx) => ...)` it joins the
 * caller's transaction instead: opening a second one would wait forever on PGlite's single connection. To see the
 * caller's `tx`, the extended client's `$transaction` is wrapped.
 */
export function withTombstones(client: PrismaClient) {
  const hooked = client.$extends({
    name: "tombstones",
    query: {
      $allModels: {
        async delete({ model, args, query, __internalParams }: any) {
          const coll = (TOMBSTONED as Record<string, string>)[lowerFirst(model)];
          if (!coll) return query(args);
          if (__internalParams?.transaction) {
            const tx = currentTx.getStore();
            if (!tx) throw new Error(BATCH_ERROR);
            const row: RowRef | null = await tx[lowerFirst(model)].findFirst({ where: args.where, select: SELECT });
            const deleted = await query(args);
            if (row) await writeTombstones(tx, coll, [row]);
            return deleted;
          }
          return client.$transaction(async (tx: any) => {
            const delegate = tx[lowerFirst(model)];
            const row: RowRef | null = await delegate.findFirst({ where: args.where, select: SELECT });
            const deleted = await delegate.delete(args);
            if (row) await writeTombstones(tx, coll, [row]);
            return deleted;
          }, TX_OPTIONS);
        },
        async deleteMany({ model, args, query, __internalParams }: any) {
          const coll = (TOMBSTONED as Record<string, string>)[lowerFirst(model)];
          if (!coll) return query(args);
          if (__internalParams?.transaction) {
            const tx = currentTx.getStore();
            if (!tx) throw new Error(BATCH_ERROR);
            const rows: RowRef[] = await tx[lowerFirst(model)].findMany({ where: args?.where, select: SELECT });
            const result = await query(args);
            if (rows.length > 0) await writeTombstones(tx, coll, rows);
            return result;
          }
          return client.$transaction(async (tx: any) => {
            const delegate = tx[lowerFirst(model)];
            const rows: RowRef[] = await delegate.findMany({ where: args?.where, select: SELECT });
            const result = await delegate.deleteMany(args);
            if (rows.length > 0) await writeTombstones(tx, coll, rows);
            return result;
          }, TX_OPTIONS);
        },
      },
    },
  });

  const withTxScope = hooked.$extends({
    name: "tombstones-tx-scope",
    client: {
      $transaction(arg: any, options?: any) {
        if (typeof arg !== "function") return (hooked.$transaction as any)(arg, options);
        return hooked.$transaction((tx: any) => currentTx.run(tx, () => arg(tx)), options);
      },
    } as any,
  });
  // Same behaviour, but keep Prisma's own $transaction typing instead of the loose override above.
  return withTxScope as unknown as typeof hooked;
}
