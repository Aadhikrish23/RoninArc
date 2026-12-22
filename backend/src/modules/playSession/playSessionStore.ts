import type { PlaySession } from "../../generated/prisma/client";
import { db } from "../../db/client";
import { isId, isUserId } from "../../db/ids";

/** One row of the play_sessions table, as Prisma returns it. */
export type SessionRow = PlaySession;

/**
 * The JSON the API has always sent for a play session: `_id` (and no `id`: the Mongoose model had no virtuals), ISO dates,
 * and none of the storage-only columns (workspace and sync bookkeeping).
 */
export function sessionJson(row: SessionRow) {
  return {
    _id: row.id,
    userId: row.userId,
    gameId: row.gameId,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    durationMinutes: row.durationMinutes,
    manual: row.manual,
    precision: row.precision as "day" | "month" | "year",
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Every session of a user, oldest id first. Ids start with their creation time, so this is the order Mongo gave (insertion
 * order), which the dashboard's ties (two games with the same minutes) have always followed.
 */
export function userSessionRows(userId: string): Promise<SessionRow[]> {
  if (!isUserId(userId)) return Promise.resolve([]);
  return db().playSession.findMany({ where: { userId }, orderBy: { id: "asc" } });
}

/** The sessions of one of the user's games, oldest id first. */
export function gameSessionRows(userId: string, gameId: string): Promise<SessionRow[]> {
  if (!isUserId(userId) || !isId(gameId)) return Promise.resolve([]);
  return db().playSession.findMany({ where: { userId, gameId }, orderBy: { id: "asc" } });
}
