import mongoose from "mongoose";
import { db } from "../../db/client";
import { touch } from "../../db/touch";
import { gameJson, type GameRow } from "./gameStore";
import Review from "../review/Reviewmodel";
import Note from "../notes/Notemodel";
import Collection from "../collection/CollectionModel";
import PlaySession from "../playSession/PlaySessionModel";
import Activity from "../activity/ActivityModel";
import AppError from "../../shared/errors/AppError";

/**
 * What a merge does to the records that still live in Mongo (notes, reviews, play sessions, activities and collections
 * refer to games by id; they move to Postgres in later tasks). Split in two so the game rows in Postgres can be written
 * between them, and so tests can stand in for Mongo.
 */
export interface RecordMover {
  /** Points the other game's sessions, notes, activities, review and collection entries at `keep`. Safe to run twice. */
  moveToKeep(userId: string, keepId: string, otherId: string): Promise<void>;
  /** Removes what is left of `other`: a review `keep` already had, and its place in any collection. */
  dropOther(userId: string, otherId: string): Promise<void>;
}

export const mongoRecordMover: RecordMover = {
  async moveToKeep(userId, keepId, otherId) {
    const from = new mongoose.Types.ObjectId(otherId);
    const to = new mongoose.Types.ObjectId(keepId);
    const owner = new mongoose.Types.ObjectId(userId);
    // timestamps stay on, so cloud sync sends the moved records up.
    await PlaySession.updateMany({ userId: owner, gameId: from }, { $set: { gameId: to } });
    await Note.updateMany({ userId: owner, gameId: from }, { $set: { gameId: to } });
    await Activity.updateMany({ userId: owner, gameId: from }, { $set: { gameId: to } });
    if (!(await Review.exists({ userId: owner, gameId: to }))) {
      await Review.updateMany({ userId: owner, gameId: from }, { $set: { gameId: to } });
    }
    await Collection.updateMany({ userId: owner, gameIds: from }, { $addToSet: { gameIds: to } });
  },
  async dropOther(userId, otherId) {
    const from = new mongoose.Types.ObjectId(otherId);
    const owner = new mongoose.Types.ObjectId(userId);
    await Review.deleteMany({ userId: owner, gameId: from });
    await Collection.updateMany({ userId: owner }, { $pull: { gameIds: from } });
  },
};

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
 * The games are in Postgres and the records that point at them (notes, reviews, sessions, activities, collections) are
 * still in Mongo, so there is no transaction across both. The steps are ordered so that a failure at any point leaves
 * every record findable, and running the merge again finishes the job:
 *   1. move the records to `keep` (Mongo),
 *   2. write the merged fields to `keep` (Postgres),
 *   3. drop what is left of `other` in Mongo,
 *   4. delete `other`'s game row, last (Postgres, with its sync tombstone).
 */
export async function mergeGames(userId: string, keepId: string, otherId: string, records: RecordMover = mongoRecordMover) {
  if (keepId === otherId) throw new AppError("Pick two different games", 400);
  const [keep, other] = await Promise.all([
    db().game.findFirst({ where: { id: keepId, userId } }),
    db().game.findFirst({ where: { id: otherId, userId } }),
  ]);
  if (!keep || !other) throw new AppError("Game not found", 404);

  await records.moveToKeep(userId, keepId, otherId);
  await db().game.update({ where: { id: keep.id }, data: touch(mergedFields(keep, other)) as never });
  await records.dropOther(userId, otherId);
  // Not libraryServices.deleteGame: you didn't remove the game, you still have it.
  await db().game.deleteMany({ where: { id: otherId, userId } });

  const merged = await db().game.findFirst({ where: { id: keepId } });
  return merged ? gameJson(merged) : null;
}
