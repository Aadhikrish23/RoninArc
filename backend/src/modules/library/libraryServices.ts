import mongoose from "mongoose";

/** How a status reads in the activity feed. */
const STATUS_LABELS: Record<string, string> = {
  none: "No Status",
  plan: "Plan to Play",
  playing: "Playing",
  paused: "Paused",
  completed: "Completed",
  dropped: "Dropped",
};
import gameLibrarymodel from "./LibraryGame";
import { markNotInterested } from "../recommendation/RecommendationFeedback";
import AppError from "../../shared/errors/AppError";
import Review from "../review/Reviewmodel";
import Note from "../notes/Notemodel";
import Collection from "../collection/CollectionModel";
import activityService from "../activity/activityService";
import metadataEnrichmentService from "./metadataEnrichmentService";
import { normalizeTitle } from "../providers/shared/matcher/matcher";
import PlaySession from "../playSession/PlaySessionModel";
import { lastPlayedAt, statusFromHours, totalPlayedMinutes } from "../playSession/playTotal";

/** How long adding a game waits for its details before answering anyway. */
const ENRICH_WAIT_MS = 4000;

async function addGameToLibrary(
  userId: string,
  payload: Partial<{
      rawgId: number;
      igdbId: number;
    title: string;
    description?: string;
    tags?: string[];
    imageURL?: string;
    exePath?: string;
    progressStatus: string;
    custom: boolean;
    lastPlayedAt: Date;
    /** Set once the user has said they really want a second entry with the same title. */
    allowDuplicate: boolean;
  }>
) {
  const title = payload.title?.trim();

  const sameGame = [
    ...(typeof payload.igdbId === "number" ? [{ igdbId: payload.igdbId }] : []),
    ...(typeof payload.rawgId === "number" ? [{ rawgId: payload.rawgId }] : []),
  ];
  const dedupe = sameGame.length > 0 ? await gameLibrarymodel.findOne({ userId, $or: sameGame }) : null;

  if (dedupe) {
    throw new AppError(
      "Game already exists",
      400
    );
  }

  if (!payload.allowDuplicate && title) {
    const wanted = normalizeTitle(title);
    const owned = await gameLibrarymodel.find({ userId }).select("title").lean();
    const twin = wanted ? owned.find((g) => normalizeTitle(g.title) === wanted) : undefined;
    if (twin) throw new AppError(`You already have ${twin.title} in your library`, 409);
  }

  const artworkSources: Record<string, string> = {};
  if (payload.imageURL) {
    artworkSources["manual"] = payload.imageURL;
  }

  const data =
    await gameLibrarymodel.create({
      userId: userId,
      rawgId: payload.rawgId,
      igdbId: payload.igdbId,
      custom: payload.custom,
      title: payload.title,
      description: payload.description,
      tags: payload.tags,
      exePath: payload.exePath,
      progressStatus: payload.progressStatus,
      lastPlayedAt: payload.lastPlayedAt,
      artwork: {
        selectedSource: "manual",
        sources: artworkSources,
      },
    });

  await activityService.createActivity(
    userId,
    "GAME_ADDED",
    `Added ${data.title} to library`,
    data._id as any
  );

  // Its tags, length and ratings, straight away if the database is quick; otherwise they follow.
  if (data.custom) return data.toObject(); // nothing to look up
  const enriched = await Promise.race([
    metadataEnrichmentService.enrichGame(userId, String(data._id)).catch(() => undefined),
    new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ENRICH_WAIT_MS)),
  ]);
  return enriched ?? data.toObject();
}

async function getUserLibrary(userId: string) {
 
  const games = await gameLibrarymodel.find({ userId });

  const reviews = await Review.find({
    userId: userId,
  }).lean();

  const reviewMap = new Map(
    reviews.map((review) => [
      review.gameId.toString(),
      review.rating,
    ])
  );

  return games.map((game) => {
    const gameObj = game.toJSON();
    return {
      ...gameObj,
      rating:
        reviewMap.get(
          game._id.toString()
        ) || null,
    };
  });
}
async function getGameById(userId: string, gameid: string) {
  const data = await gameLibrarymodel.findOne({
    _id: gameid,
    userId,
  });

  if (!data) {
    return null;
  }

  const metadataState = data.metadataState?.status;

  const needsEnrichment =
    !data.igdbId &&
    metadataState !== "pending" &&
    metadataState !== "enriching" &&
    metadataState !== "complete";
    let enriched ;

  if (needsEnrichment) {
    console.log(
      `[Library] Queueing metadata enrichment for ${data.title}`
    );

     enriched = metadataEnrichmentService.enrichGame(
      userId,
      data._id.toString()
    );
  }

  
    

return enriched ?? data.toObject();
}
async function getGameFilter(
  userId: string,
  searchparam: string,
  searchvalue: string
) {
  const data = await gameLibrarymodel.find({
    userId: userId,
    [searchparam]: searchvalue,
  });
  if (!data) {
    return null;
  }
  return data.map((g) => g.toObject());
}

async function updateGame(
  userId: string,
  gameid: string,
  payload: Partial<{
    tags?: string[];
    exePath?: string;
    progressStatus?: string;
    priorMinutes?: number;
  }>
) {
  const oldGame =
    await gameLibrarymodel.findOne({
      _id: gameid,
      userId: userId,
    });

  if (!oldGame) {
    return null;
  }

  // Typing in hours on a game with no status means it has been started.
  if (payload.priorMinutes !== undefined && payload.progressStatus === undefined) {
    const sessions = await PlaySession.find({ userId, gameId: oldGame._id }).select("startedAt durationMinutes").lean();
    const inferred = statusFromHours(oldGame, totalPlayedMinutes({ ...oldGame.toObject(), priorMinutes: payload.priorMinutes }, sessions), lastPlayedAt(oldGame, sessions));
    if (inferred) payload.progressStatus = inferred;
  }

  if (payload.progressStatus !== undefined && oldGame.progressStatus === payload.progressStatus) {
    return oldGame.toObject();
  }

  const data =
    await gameLibrarymodel.findOneAndUpdate(
      {
        _id: gameid,
        userId: userId,
      },
      payload,
      {
        new: true,
        runValidators: true,
      }
    );

  if (!data) {
    return null;
  }

  if (
    payload.progressStatus &&
    oldGame &&
    oldGame.progressStatus !== payload.progressStatus
  ) {
    await activityService.createActivity(
      userId,
      "STATUS_CHANGED",
      `${data.title} marked as ${STATUS_LABELS[payload.progressStatus as string] ?? payload.progressStatus}`,
      data._id as any
    );
  }

  return data.toObject();
}

async function deleteGame(
  userId: string,
  gameid: string
) {
  const data =
    await gameLibrarymodel.findOneAndDelete({
      _id: gameid,
      userId,
    });

  if (!data) {
    return null;
  }

  await Collection.updateMany(
    {
      userId: userId,
    },
    {
      $pull: {
        gameIds: gameid,
      },
    }
  );

  await Review.deleteMany({
    userId: userId,
    gameId: gameid,
  });

  await Note.deleteMany({
    userId: userId,
    gameId: gameid,
  });

  // Removing a game says "not for me": don't recommend it straight back.
  await markNotInterested(userId, { rawgId: data.rawgId, igdbId: data.igdbId }, data.title).catch(() => undefined);

  await activityService.createActivity(
    userId,
    "GAME_REMOVED",
    `Removed ${data.title} from library`
  );

  return data.toObject();
}


export default {
  addGameToLibrary,
  getUserLibrary,
  getGameFilter,
  getGameById,
  updateGame,
  deleteGame,
};
