import { db } from "../../db/client";
import { touch } from "../../db/touch";
import { pcNow } from "../../shared/clock";
import { gameJson, type GameRow } from "./gameStore";
import AppError from "../../shared/errors/AppError";

/** What `keep` gains from `other` (where both have a value, `keep` wins). */
export function mergedFields(keep: GameRow, other: GameRow): Record<string, unknown> {
  const keepArtwork = (keep.artwork ?? {}) as { selectedSource?: string; sources?: Record<string, string> };
  const otherArtwork = (other.artwork ?? {}) as { sources?: Record<string, string> };
  const set: Record<string, unknown> = {
    providers: { ...((other.providers as object) || {}), ...((keep.providers as object) || {}) },
    exePath: keep.exePath || other.exePath || "",
    priorMinutes: Math.max(keep.priorMinutes || 0, other.priorMinutes || 0),
    tags: keep.tags?.length ? keep.tags : other.tags,
    artwork: { ...keepArtwork, sources: { ...(otherArtwork.sources || {}), ...(keepArtwork.sources || {}) } },
  };
  if (!keep.progressStatus || keep.progressStatus === "none" || keep.progressStatus === "plan") {
    if (other.progressStatus && other.progressStatus !== "none") set.progressStatus = other.progressStatus;
  }
  for (const field of ["igdbId", "rawgId", "description", "developer", "providerGameId", "providerTitle", "normalizedTitle"] as const) {
    if (!keep[field] && other[field]) set[field] = other[field];
  }
  if ((!keep.provider || keep.provider === "manual") && other.provider) set.provider = other.provider;
  return set;
}

/**
 * Two entries for the same game become one: `keep` gains the other's store links, location, play
 * time, notes, collections and history, and the other is deleted. Where both have a value, `keep` wins.
 *
 * Everything is in Postgres, so the whole merge is one transaction: it happens completely or not at all (a failure leaves
 * both games and everything pointing at them as they were, and running the merge again does it all):
 *   1. move the other game's play sessions, notes, activities and review (unless `keep` has one) to `keep`,
 *   2. in every collection that has the other game, put `keep` (if it is not there) and take the other out,
 *   3. write the merged fields to `keep`,
 *   4. delete what is left of the other game: its review (when `keep` had one) and its row, with its sync tombstone.
 * `hooks.beforeDelete` runs inside the transaction just before step 4 (tests use it to make a merge fail part-way).
 */
export async function mergeGames(userId: string, keepId: string, otherId: string, hooks: { beforeDelete?: () => Promise<void> } = {}) {
  if (keepId === otherId) throw new AppError("Pick two different games", 400);
  const [keep, other] = await Promise.all([
    db().game.findFirst({ where: { id: keepId, userId } }),
    db().game.findFirst({ where: { id: otherId, userId } }),
  ]);
  if (!keep || !other) throw new AppError("Game not found", 404);

  await db().$transaction(
    async (tx) => {
      // Moved records are edited records: their updatedAt moves, so cloud sync sends them up.
      await tx.playSession.updateMany({ where: { userId, gameId: otherId }, data: touch({ gameId: keepId }) });
      await tx.note.updateMany({ where: { userId, gameId: otherId }, data: touch({ gameId: keepId }) });
      await tx.activity.updateMany({ where: { userId, gameId: otherId }, data: touch({ gameId: keepId }) });
      const keepHasReview = (await tx.review.count({ where: { userId, gameId: keepId } })) > 0;
      if (!keepHasReview) await tx.review.updateMany({ where: { userId, gameId: otherId }, data: touch({ gameId: keepId }) });
      // The other game's place in a collection goes to `keep` (at the end, unless it is already there).
      await tx.$executeRawUnsafe(
        `UPDATE roninarc.collections
         SET game_ids = array_remove(CASE WHEN $3::text = ANY(game_ids) THEN game_ids ELSE array_append(game_ids, $3::text) END, $2::text),
             updated_at = $4::timestamptz
         WHERE user_id = $1 AND $2::text = ANY(game_ids)`,
        userId,
        otherId,
        keepId,
        pcNow().toISOString(),
      );
      await tx.game.update({ where: { id: keep.id }, data: touch(mergedFields(keep, other)) as never });
      await hooks.beforeDelete?.();
      // A review the other game had that `keep` already had too: `keep`'s stays.
      await tx.review.deleteMany({ where: { userId, gameId: otherId } });
      // Not libraryServices.deleteGame: you didn't remove the game, you still have it.
      await tx.game.deleteMany({ where: { id: otherId, userId } });
    },
    { maxWait: 60_000, timeout: 300_000 },
  );

  const merged = await db().game.findFirst({ where: { id: keepId } });
  return merged ? gameJson(merged) : null;
}
