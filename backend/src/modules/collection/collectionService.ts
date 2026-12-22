import { db } from "../../db/client";
import { isId, isUserId, newId } from "../../db/ids";
import { touch } from "../../db/touch";
import { workspaceIdFor } from "../../db/workspace";
import { isUniqueViolation } from "../../db/errors";
import activityService from "../activity/activityService";
import { gameExists, gameTitleOf, withGameList } from "../library/gameStore";
import {
  addGameId,
  collectionJson,
  findCollectionRow,
  removeGameId,
  userCollectionRows,
  type CollectionRow,
} from "./collectionStore";

const DUPLICATE_NAME = "Collection with this name already exists";

/** The collection as an endpoint that populates its games sends it. */
const populated = async (userId: string, row: CollectionRow) => (await withGameList(userId, [collectionJson(row)]))[0];

const createCollection = async (
  userId: string,
  name: string,
  description?: string,
) => {
  if (typeof name !== "string" || !name.trim()) {
    throw new Error("Collection name is required");
  }

  const wanted = name.trim();
  // The same name in any letter case is the same collection. (Compared here, not with a pattern or ILIKE: a name may
  // hold any character, and a user has few collections.)
  const findSameName = async () =>
    (await userCollectionRows(userId)).find((c) => c.name.toLowerCase() === wanted.toLowerCase());

  const existingCollection = await findSameName();
  if (existingCollection) {
    return collectionJson(existingCollection);
  }

  let collection: CollectionRow;
  try {
    collection = await db().collection.create({
      data: touch({
        id: newId(),
        userId,
        workspaceId: await workspaceIdFor(userId),
        name: wanted,
        description: description?.trim() || "",
      }),
    });
  } catch (error) {
    // Two creates of one name at once: the other one won. The name is taken, so it is the existing collection.
    if (!isUniqueViolation(error)) throw error;
    const winner = await findSameName();
    if (!winner) throw error;
    return collectionJson(winner);
  }
  await activityService.createActivity(
    userId,
    "COLLECTION_CREATED",
    `Created collection "${collection.name}"`,
    undefined,
    collection.id,
  );

  return collectionJson(collection);
};

const getCollections = async (userId: string) => {
  const collections = await userCollectionRows(userId, true);
  return withGameList(userId, collections.map(collectionJson));
};

const getCollectionById = async (
  userId: string,
  collectionId: string,
) => {
  const collection = await findCollectionRow(userId, collectionId);

  if (!collection) {
    throw new Error("Collection not found");
  }

  return populated(userId, collection);
};

const addGameToCollection = async (
  userId: string,
  collectionId: string,
  gameId: string,
) => {
  const existing = await findCollectionRow(userId, collectionId);

  if (!existing) {
    throw new Error("Collection not found");
  }

  if (typeof gameId !== "string" || !isId(gameId)) {
    throw new Error("A valid gameId is required");
  }

  const ownsGame = await gameExists(userId, gameId);
  if (!ownsGame) {
    throw new Error("Game not found in your library");
  }

  const hasGame = existing.gameIds.some(id => id === gameId);
  if (hasGame) {
    return populated(userId, existing);
  }

  // One statement: a game added by two requests at once is in the collection once, and the activity is written once.
  const added = await addGameId(userId, collectionId, gameId);

  const collection = await findCollectionRow(userId, collectionId);
  if (!collection) {
    throw new Error("Collection not found");
  }
  if (!added) return populated(userId, collection);
  const gameTitle = await gameTitleOf(userId, gameId);

  await activityService.createActivity(
    userId,
    "GAME_ADDED_TO_COLLECTION",
    `Added ${gameTitle||"Game"} to ${collection.name}`,
    gameId,
    collectionId,
  );

  return populated(userId, collection);
};

const removeGameFromCollection = async (
  userId: string,
  collectionId: string,
  gameId: string,
) => {
  const existing = await findCollectionRow(userId, collectionId);

  if (!existing) {
    throw new Error("Collection not found");
  }

  const hasGame = existing.gameIds.some(id => id === String(gameId));
  if (!hasGame) {
    return populated(userId, existing);
  }

  const removed = await removeGameId(userId, collectionId, String(gameId));

  const collection = await findCollectionRow(userId, collectionId);
  if (!collection) {
    throw new Error("Collection not found");
  }
  if (!removed) return populated(userId, collection);
  const gameTitle = await gameTitleOf(userId, gameId);
  await activityService.createActivity(
    userId,
    "GAME_REMOVED_FROM_COLLECTION",
    `Removed ${gameTitle || "Game"} from ${collection.name}`,
    gameId,
    collectionId,
  );

  return populated(userId, collection);
};

const deleteCollection = async (
  userId: string,
  collectionId: string,
) => {
  const collection = await findCollectionRow(userId, collectionId);
  // The sync tombstone is written in the same transaction as the delete. Someone else may have deleted it first.
  const { count } = collection ? await db().collection.deleteMany({ where: { id: collection.id } }) : { count: 0 };

  if (!collection || count === 0) {
    throw new Error(
      "Collection not found"
    );
  }

  await activityService.createActivity(
    userId,
    "COLLECTION_DELETED",
    `Deleted collection "${collection.name}"`,
    undefined,
    collection.id,
  );

  return collectionJson(collection);
};
const updateCollection = async (
  userId: string,
  collectionId: string,
  name: string,
  description?: string,
) => {
  if (typeof name !== "string" || !name.trim()) {
    throw new Error("Collection name is required");
  }

  const wanted = name.trim();
  const duplicate = await db().collection.findFirst({
    where: { userId, name: wanted, NOT: { id: String(collectionId) } },
    select: { id: true },
  });

  if (duplicate) {
    throw new Error(DUPLICATE_NAME);
  }

  if (!isId(collectionId) || !isUserId(userId)) {
    throw new Error("Collection not found");
  }

  let count: number;
  try {
    ({ count } = await db().collection.updateMany({
      where: { id: collectionId, userId },
      data: touch({ name: wanted, description: description?.trim() || "" }),
    }));
  } catch (error) {
    // The same rename by two requests at once: the unique index (user, name) refuses the second.
    if (isUniqueViolation(error)) throw new Error(DUPLICATE_NAME);
    throw error;
  }
  const collection = count > 0 ? await findCollectionRow(userId, collectionId) : null;

  if (!collection) {
    throw new Error(
      "Collection not found",
    );
  }

  await activityService.createActivity(
    userId,
    "COLLECTION_UPDATED",
    `Updated collection "${collection.name}"`,
    undefined,
    collection.id,
  );

  return populated(userId, collection);
};

export default {
  createCollection,

  getCollections,

  getCollectionById,

  addGameToCollection,

  removeGameFromCollection,

  deleteCollection,updateCollection
};
