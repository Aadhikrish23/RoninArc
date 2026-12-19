import { db } from "../../db/client";
import { isUserId, newId } from "../../db/ids";
import { touch } from "../../db/touch";
import { workspaceIdFor } from "../../db/workspace";
import { isUniqueViolation } from "../../db/errors";

/** RAWG (older entries) and IGDB use the same range of numbers for different games, so these never share a field. */
export interface GameDbIds {
  rawgId?: number | null;
  igdbId?: number | null;
}

const MAX_TITLE = 300;

const entriesFor = ({ rawgId, igdbId }: GameDbIds) => [
  ...(typeof igdbId === "number" ? [{ igdbId }] : []),
  ...(typeof rawgId === "number" ? [{ rawgId }] : []),
];

/**
 * Marks a game "Not interested": discovery stops suggesting it. Rows key on the game database's id (igdbId, older ones
 * rawgId), never on a library game, so a game that is not in the library can be dismissed. Two different IGDB ids are two
 * rows (the unique indexes only cover rows that have that id); the same one twice stays one row.
 */
export async function markNotInterested(userId: string, ids: GameDbIds, title = "") {
  const OR = entriesFor(ids);
  if (OR.length === 0 || !isUserId(userId)) return;
  const known = Object.assign({}, ...OR) as GameDbIds;
  const shortTitle = title.trim().slice(0, MAX_TITLE);
  try {
    const existing = await db().recommendationFeedback.findFirst({ where: { userId, OR }, select: { id: true } });
    if (existing) {
      await db().recommendationFeedback.updateMany({
        where: { id: existing.id, userId },
        data: touch({ ...known, ...(shortTitle ? { title: shortTitle } : {}) }),
      });
      return;
    }
    await db().recommendationFeedback.create({
      data: touch({ id: newId(), userId, workspaceId: await workspaceIdFor(userId), ...known, title: shortTitle }),
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error; // two requests at once: already marked
  }
}

/** Returns whether the game had been marked. The delete leaves a sync tombstone, as every delete of a synced row does. */
export async function clearNotInterested(userId: string, ids: GameDbIds) {
  const OR = entriesFor(ids);
  if (OR.length === 0 || !isUserId(userId)) return false;
  const found = await db().recommendationFeedback.findFirst({ where: { userId, OR }, select: { id: true } });
  if (!found) return false;
  return (await db().recommendationFeedback.deleteMany({ where: { id: found.id, userId } })).count > 0;
}

/** What discovery needs: the game database ids and titles of everything the user dismissed. */
export function dismissedGames(userId: string) {
  if (!isUserId(userId)) return Promise.resolve([]);
  return db().recommendationFeedback.findMany({ where: { userId }, select: { igdbId: true, title: true } });
}
