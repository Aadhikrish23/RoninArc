import mongoose from "mongoose";
import gameLibrarymodel from "./LibraryGame";
import Review from "../review/Reviewmodel";
import Note from "../notes/Notemodel";
import Collection from "../collection/CollectionModel";
import PlaySession from "../playSession/PlaySessionModel";
import Activity from "../activity/ActivityModel";
import AppError from "../../shared/errors/AppError";

/**
 * Two entries for the same game become one: `keep` gains the other's store links, location, play
 * time, notes, collections and history, and the other is deleted. Where both have a value, `keep` wins.
 */
export async function mergeGames(userId: string, keepId: string, otherId: string) {
  if (keepId === otherId) throw new AppError("Pick two different games", 400);
  const [keep, other] = await Promise.all([
    gameLibrarymodel.findOne({ _id: keepId, userId }).lean<any>(),
    gameLibrarymodel.findOne({ _id: otherId, userId }).lean<any>(),
  ]);
  if (!keep || !other) throw new AppError("Game not found", 404);

  const set: any = {
    providers: { ...(other.providers || {}), ...(keep.providers || {}) },
    exePath: keep.exePath || other.exePath || "",
    priorMinutes: Math.max(keep.priorMinutes || 0, other.priorMinutes || 0),
    tags: keep.tags?.length ? keep.tags : other.tags,
    "artwork.sources": { ...(other.artwork?.sources || {}), ...(keep.artwork?.sources || {}) },
  };
  if (!keep.progressStatus || keep.progressStatus === "none" || keep.progressStatus === "plan") {
    if (other.progressStatus && other.progressStatus !== "none") set.progressStatus = other.progressStatus;
  }
  for (const field of ["igdbId", "rawgId", "description", "developer", "providerGameId", "providerTitle", "normalizedTitle"]) {
    if (!keep[field] && other[field]) set[field] = other[field];
  }
  if ((!keep.provider || keep.provider === "manual") && other.provider) set.provider = other.provider;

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
  await gameLibrarymodel.updateOne({ _id: keep._id }, { $set: set });
  await Review.deleteMany({ userId: owner, gameId: from });
  await Collection.updateMany({ userId: owner }, { $pull: { gameIds: from } });
  // Not libraryServices.deleteGame: you didn't remove the game, you still have it.
  await gameLibrarymodel.findOneAndDelete({ _id: from, userId: owner });
  return gameLibrarymodel.findById(keep._id);
}
