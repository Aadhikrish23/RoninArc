import { AsyncLocalStorage } from "node:async_hooks";
import type { PrismaClient } from "../generated/prisma/client";
import { newId } from "./ids";
import { syncHooks } from "./syncHooks";
import { pcNow } from "../shared/clock";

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

/** Prisma model -> its table, for the one DELETE ... RETURNING statement. */
const TABLES: Record<string, string> = {
  game: "games",
  collection: "collections",
  review: "reviews",
  note: "notes",
  playSession: "play_sessions",
  activity: "activities",
  recommendationFeedback: "recommendation_feedbacks",
};

type RowRef = { id: string; userId: string; workspaceId: string };

/** Rows per INSERT: 4 parameters a row, far under Postgres' 65,535 limit and the ~500-row bulk rule. */
const CHUNK = 500;
export const TX_OPTIONS = { maxWait: 60_000, timeout: 300_000 };
const SELECT = { id: true, userId: true, workspaceId: true } as const;

const LIMIT_ERROR =
  "deleteMany with `limit` is not supported on synced models: a tombstone is written for every row it matches, so it could not match what is deleted. Select the ids first and delete those";

/** The row fields a tombstone needs. If the caller selected fields, adds the missing ones (`forced` says so). */
function withRowFields(args: any): { forced: boolean; args: any } {
  if (!args?.select) return { forced: false, args };
  const missing = (Object.keys(SELECT) as (keyof typeof SELECT)[]).filter((key) => !args.select[key]);
  if (missing.length === 0) return { forced: false, args };
  return { forced: true, args: { ...args, select: { ...args.select, ...Object.fromEntries(missing.map((key) => [key, true])) } } };
}

/** Only the fields the caller asked for. */
const pick = (row: any, select: Record<string, unknown>) =>
  Object.fromEntries(Object.keys(select).filter((key) => select[key]).map((key) => [key, row[key]]));

const lowerFirst = (name: string) => name[0].toLowerCase() + name.slice(1);

async function writeTombstones(tx: any, coll: string, rows: RowRef[]): Promise<void> {
  const deletedAt = pcNow().toISOString();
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

/** Deletes the rows with these ids in one statement and returns the ones it deleted. */
async function deleteReturning(tx: any, table: string, ids: string[]): Promise<RowRef[]> {
  const rows: { id: string; user_id: string; workspace_id: string }[] = await tx.$queryRawUnsafe(
    `DELETE FROM roninarc.${table} WHERE id = ANY($1::text[]) RETURNING id, user_id, workspace_id`,
    ids,
  );
  return rows.map((row) => ({ id: row.id, userId: row.user_id, workspaceId: row.workspace_id }));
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
          if (!coll || !syncHooks.tombstones) return query(args);
          // The tombstone is made from the row the DELETE itself returns, so it always matches what was deleted.
          const { forced, args: wide } = withRowFields(args);
          if (__internalParams?.transaction) {
            const tx = currentTx.getStore();
            if (!tx) throw new Error(BATCH_ERROR);
            const deleted = await query(wide);
            await writeTombstones(tx, coll, [deleted]);
            return forced ? pick(deleted, args.select) : deleted;
          }
          return client.$transaction(async (tx: any) => {
            const deleted = await tx[lowerFirst(model)].delete(wide);
            await writeTombstones(tx, coll, [deleted]);
            return forced ? pick(deleted, args.select) : deleted;
          }, TX_OPTIONS);
        },
        async deleteMany({ model, args, query, __internalParams }: any) {
          const coll = (TOMBSTONED as Record<string, string>)[lowerFirst(model)];
          if (!coll || !syncHooks.tombstones) return query(args);
          if (args?.limit !== undefined) throw new Error(LIMIT_ERROR);
          // The rows that match are found first, then removed with ONE statement, DELETE ... RETURNING, and the
          // tombstones are made from what it returns: the rows this call really deleted, even when another connection
          // deletes some of the same rows at the same time (a select-then-delete would write tombstones for both).
          const deleteAndTombstone = async (tx: any) => {
            const key = lowerFirst(model);
            const found: { id: string }[] = await tx[key].findMany({ where: args?.where, select: { id: true } });
            if (found.length === 0) return { count: 0 };
            const rows = await deleteReturning(tx, TABLES[key], found.map((row) => row.id));
            if (rows.length > 0) await writeTombstones(tx, coll, rows);
            return { count: rows.length };
          };
          if (__internalParams?.transaction) {
            const tx = currentTx.getStore();
            if (!tx) throw new Error(BATCH_ERROR);
            return deleteAndTombstone(tx);
          }
          return client.$transaction(deleteAndTombstone, TX_OPTIONS);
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
