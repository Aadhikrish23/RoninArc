import { db } from "../../db/client";
import { newId } from "../../db/ids";
import { touch } from "../../db/touch";
import { workspaceIdFor } from "../../db/workspace";
import { withGame } from "../library/gameStore";
import { findCollectionRow, collectionJson } from "../collection/collectionStore";
import { activityJson, recentActivityRows } from "./activityStore";

export type ActivityType =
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
  | "NOTE_DELETED";

const createActivity = async (
  userId: string,
  type: ActivityType,
  message: string,
  gameId?: string,
  collectionId?: string,
) => {
  const text = String(message ?? "").trim();
  if (!text) throw new Error("An activity needs a message");
  const row = await db().activity.create({
    data: touch({
      id: newId(),
      userId,
      workspaceId: await workspaceIdFor(userId),
      type,
      message: text,
      gameId: gameId === undefined || gameId === null ? null : String(gameId),
      collectionId: collectionId === undefined || collectionId === null ? null : String(collectionId),
    }),
  });
  return activityJson(row);
};

const getRecentActivities = async (
  userId: string,
  limit = 20
) => {
  const rows = await recentActivityRows(userId, limit);
  // What populate({ path: "collectionId", match: { userId } }) did: the collection, or null when it is gone.
  const collections = new Map<string, ReturnType<typeof collectionJson> | null>();
  for (const id of new Set(rows.map((row) => row.collectionId).filter((id): id is string => id !== null))) {
    const found = await findCollectionRow(userId, id);
    collections.set(id, found ? collectionJson(found) : null);
  }
  const activities = rows.map((row) => {
    const json: Record<string, unknown> = activityJson(row);
    if (row.collectionId !== null) json.collectionId = collections.get(row.collectionId) ?? null;
    return json;
  });
  // The games: what populate({ path: "gameId" }) did, by hand.
  return withGame(userId, activities);
};

export default {
  createActivity,
  getRecentActivities,
};
