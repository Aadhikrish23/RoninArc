import type { Activity } from "../../generated/prisma/client";
import { db } from "../../db/client";
import { isUserId } from "../../db/ids";

/** One row of the activities table, as Prisma returns it. */
export type ActivityRow = Activity;

/**
 * The JSON the API has always sent for an activity: `_id` (no `id`), the type and message, ISO dates. `gameId` and
 * `collectionId` are left out when the entry has none, as Mongo did (a null is not what the schema promises).
 */
export function activityJson(row: ActivityRow) {
  return {
    _id: row.id,
    userId: row.userId,
    type: row.type,
    message: row.message,
    ...(row.gameId !== null ? { gameId: row.gameId } : {}),
    ...(row.collectionId !== null ? { collectionId: row.collectionId } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The user's newest activities first (ties: the later id first). `limit` is optional. */
export function recentActivityRows(userId: string, limit?: number): Promise<ActivityRow[]> {
  if (!isUserId(userId)) return Promise.resolve([]);
  return db().activity.findMany({ where: { userId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...(limit !== undefined ? { take: limit } : {}) });
}

/**
 * The `STATUS_CHANGED` entries whose message ends with "<title> marked as <label>" (case-insensitive: the dashboard and the
 * backlog read the status a game was last set to from these), newest first. `labels` are the alternatives for `<label>`.
 */
export function statusChangeRows(userId: string, labels: string[], since?: Date): Promise<ActivityRow[]> {
  if (!isUserId(userId)) return Promise.resolve([]);
  return db().activity.findMany({
    where: {
      userId,
      type: "STATUS_CHANGED",
      OR: labels.map((label) => ({ message: { endsWith: ` marked as ${label}`, mode: "insensitive" as const } })),
      ...(since ? { createdAt: { gte: since } } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
}
