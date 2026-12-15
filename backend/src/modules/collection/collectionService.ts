import { Types } from "mongoose";

import Collection from "./CollectionModel";
import activityService from "../activity/activityService";
import { gameExists, gameTitleOf, withGameList } from "../library/gameStore";

const createCollection = async (
  userId: string,
  name: string,
  description?: string,
) => {
  if (typeof name !== "string" || !name.trim()) {
    throw new Error("Collection name is required");
  }

  const existingCollection = await Collection.findOne({
    userId,
    name: { $regex: new RegExp("^" + name.trim().replace(/[-\/\\^$*+?.()|[\]{}]/g, "\\$&") + "$", "i") },
  });

  if (existingCollection) {
    return existingCollection;
  }

  const collection = await Collection.create({
    userId,
    name: name.trim(),
    description: description?.trim() || "",
  });
  await activityService.createActivity(
    userId,
    "COLLECTION_CREATED",
    `Created collection "${collection.name}"`,
    undefined,
    collection._id as any,
  );

  return collection;
};

const getCollections = async (userId: string) => {
  const collections = await Collection.find({
    userId,
  }).sort({
    createdAt: -1,
  });
  return withGameList(userId, collections);
};

const getCollectionById = async (
  userId: string,
  collectionId: string,
) => {
  const collection = await Collection.findOne({
    _id: collectionId,
    userId,
  });

  if (!collection) {
    throw new Error("Collection not found");
  }

  return (await withGameList(userId, [collection]))[0];
};

const addGameToCollection = async (
  userId: string,
  collectionId: string,
  gameId: string,
) => {
  const existing = await Collection.findOne({
    _id: collectionId,
    userId,
  });

  if (!existing) {
    throw new Error("Collection not found");
  }

  if (typeof gameId !== "string" || !Types.ObjectId.isValid(gameId)) {
    throw new Error("A valid gameId is required");
  }

  const ownsGame = await gameExists(userId, gameId);
  if (!ownsGame) {
    throw new Error("Game not found in your library");
  }

  const hasGame = existing.gameIds.some(id => id.toString() === gameId.toString());
  if (hasGame) {
    return (await withGameList(userId, [existing]))[0];
  }

  const collection = await Collection.findOneAndUpdate(
    {
      _id: collectionId,
      userId,
    },
    {
      $addToSet: {
        gameIds: gameId,
      },
    },
    {
      new: true,
    },
  );

  if (!collection) {
    throw new Error("Collection not found");
  }
  const gameTitle = await gameTitleOf(userId, gameId);
  
  await activityService.createActivity(
    userId,
    "GAME_ADDED_TO_COLLECTION",
    `Added ${gameTitle||"Game"} to ${collection.name}`,
    new Types.ObjectId(gameId),
    new Types.ObjectId(collectionId),
  );

  return (await withGameList(userId, [collection]))[0];
};

const removeGameFromCollection = async (
  userId: string,
  collectionId: string,
  gameId: string,
) => {
  const existing = await Collection.findOne({
    _id: collectionId,
    userId,
  });

  if (!existing) {
    throw new Error("Collection not found");
  }

  const hasGame = existing.gameIds.some(id => id.toString() === gameId.toString());
  if (!hasGame) {
    return (await withGameList(userId, [existing]))[0];
  }

  const collection = await Collection.findOneAndUpdate(
    {
      _id: collectionId,
      userId,
    },
    {
      $pull: {
        gameIds: gameId,
      },
    },
    {
      new: true,
    },
  );

  if (!collection) {
    throw new Error("Collection not found");
  }
  const gameTitle = await gameTitleOf(userId, gameId);
  await activityService.createActivity(
    userId,
    "GAME_REMOVED_FROM_COLLECTION",
    `Removed ${gameTitle || "Game"} from ${collection.name}`,
    new Types.ObjectId(gameId),
    new Types.ObjectId(collectionId),
  );

  return (await withGameList(userId, [collection]))[0];
};

const deleteCollection = async (
  userId: string,
  collectionId: string,
) => {
  const collection =
    await Collection.findOneAndDelete({
      _id: collectionId,
      userId,
    });

  if (!collection) {
    throw new Error(
      "Collection not found"
    );
  }

  await activityService.createActivity(
    userId,
    "COLLECTION_DELETED",
    `Deleted collection "${collection.name}"`,
    undefined,
    collection._id as any,
  );

  return collection;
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

  const duplicate = await Collection.findOne({
    userId,
    name: name.trim(),
    _id: {
      $ne: collectionId,
    },
  });

  if (duplicate) {
    throw new Error(
      "Collection with this name already exists",
    );
  }

  const collection =
    await Collection.findOneAndUpdate(
      {
        _id: collectionId,
        userId,
      },
      {
        name: name.trim(),
        description:
          description?.trim() || "",
      },
      {
        new: true,
      },
    );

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
    collection._id as any,
  );

  return (await withGameList(userId, [collection]))[0];
};

export default {
  createCollection,

  getCollections,

  getCollectionById,

  addGameToCollection,

  removeGameFromCollection,

  deleteCollection,updateCollection
};
