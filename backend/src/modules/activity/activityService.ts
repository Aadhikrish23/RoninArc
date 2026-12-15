import { Types } from "mongoose";

import Activity from "./ActivityModel";
import { withGame } from "../library/gameStore";

const createActivity = async (
  userId: string,
  type:
  | "GAME_ADDED"
  | "GAME_REMOVED"

  | "STATUS_CHANGED"

  | "REVIEW_CREATED"
  | "REVIEW_UPDATED"
  | "REVIEW_DELETED"

  | "COLLECTION_CREATED"
  | "COLLECTION_DELETED"

  | "GAME_ADDED_TO_COLLECTION"
  | "GAME_REMOVED_FROM_COLLECTION"

  | "GAME_LAUNCHED"
  | "COLLECTION_UPDATED"

  | "NOTE_CREATED"
  | "NOTE_DELETED",
  message: string,
  gameId?: Types.ObjectId | string,
  collectionId?: Types.ObjectId | string
) => {
  return Activity.create({
    userId,
    type,
    message,
    gameId,
    collectionId,
  });
};

const getRecentActivities = async (
  userId: string,
  limit = 20
) => {
  const activities = await Activity.find({
    userId,
  })
    .sort({
      createdAt: -1,
    })
    .limit(limit)
    .populate({ path: "collectionId", match: { userId } });
  // The games live in Postgres: what populate({ path: "gameId" }) did, by hand.
  return withGame(userId, activities);
};

export default {
  createActivity,
  getRecentActivities,
};