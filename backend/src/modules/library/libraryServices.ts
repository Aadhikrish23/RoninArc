/** How a status reads in the activity feed. */
const STATUS_LABELS: Record<string, string> = {
  none: "No Status",
  plan: "Plan to Play",
  playing: "Playing",
  paused: "Paused",
  completed: "Completed",
  dropped: "Dropped",
};
import { db } from "../../db/client";
import { isId, isUserId, newId } from "../../db/ids";
import { touch } from "../../db/touch";
import { workspaceIdFor } from "../../db/workspace";
import { findGameRow, gameJson, updateGameRow, userGameRows } from "./gameStore";
import { markNotInterested } from "../recommendation/feedbackStore";
import AppError from "../../shared/errors/AppError";
import { removeGameFromAllCollections } from "../collection/collectionStore";
import activityService from "../activity/activityService";
import metadataEnrichmentService from "./metadataEnrichmentService";
import { normalizeTitle } from "../providers/shared/matcher/matcher";
import { gameSessionRows, userSessionRows } from "../playSession/playSessionStore";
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
  // There is no unique index on (user, igdbId): this check is what keeps a library from holding a game twice.
  const dedupe = sameGame.length > 0 ? await db().game.findFirst({ where: { userId, OR: sameGame }, select: { id: true } }) : null;

  if (dedupe) {
    throw new AppError(
      "Game already exists",
      400
    );
  }

  if (!payload.allowDuplicate && title) {
    const wanted = normalizeTitle(title);
    const owned = await db().game.findMany({ where: { userId }, select: { title: true } });
    const twin = wanted ? owned.find((g) => normalizeTitle(g.title) === wanted) : undefined;
    if (twin) throw new AppError(`You already have ${twin.title} in your library`, 409);
  }

  const artworkSources: Record<string, string> = {};
  if (payload.imageURL) {
    artworkSources["manual"] = payload.imageURL;
  }

  const data = await db().game.create({
    data: touch({
      id: newId(),
      userId,
      workspaceId: await workspaceIdFor(userId),
      rawgId: payload.rawgId,
      igdbId: payload.igdbId,
      custom: payload.custom,
      title: payload.title!.trim(),
      description: payload.description,
      tags: payload.tags?.map(String),
      exePath: payload.exePath,
      progressStatus: payload.progressStatus,
      lastPlayedAt: payload.lastPlayedAt,
      artwork: {
        selectedSource: "manual",
        sources: artworkSources,
      },
    }),
  });

  await activityService.createActivity(
    userId,
    "GAME_ADDED",
    `Added ${data.title} to library`,
    data.id
  );

  // Its tags, length and ratings, straight away if the database is quick; otherwise they follow.
  if (data.custom) return gameJson(data); // nothing to look up
  const enriched = await Promise.race([
    metadataEnrichmentService.enrichGame(userId, data.id).catch(() => undefined),
    new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ENRICH_WAIT_MS)),
  ]);
  return enriched ?? gameJson(data);
}

async function getUserLibrary(userId: string) {
  const games = await userGameRows(userId);

  const reviews = isUserId(userId) ? await db().review.findMany({ where: { userId }, select: { gameId: true, rating: true } }) : [];

  const reviewMap = new Map(
    reviews.map((review) => [
      review.gameId,
      review.rating,
    ])
  );

  // For the library's "Time played" filter: one query for every session, grouped here.
  const sessions = new Map<string, Awaited<ReturnType<typeof userSessionRows>>>();
  for (const session of await userSessionRows(userId)) {
    const list = sessions.get(session.gameId);
    if (list) list.push(session);
    else sessions.set(session.gameId, [session]);
  }

  return games.map((game) => ({
    ...gameJson(game),
    rating: reviewMap.get(game.id) || null,
    playedMinutes: totalPlayedMinutes(game, sessions.get(game.id) ?? []),
  }));
}
/** A game's rating and minutes played, which the games table doesn't hold: sent with one game as with the list. */
async function libraryFacts(userId: string, gameid: string) {
  const row = await findGameRow(userId, gameid);
  if (!row) return {};
  const review = await db().review.findFirst({ where: { userId, gameId: row.id }, select: { rating: true } });
  return { rating: review?.rating ?? null, playedMinutes: totalPlayedMinutes(row, await gameSessionRows(userId, row.id)) };
}

async function getGameById(userId: string, gameid: string) {
  const data = await findGameRow(userId, gameid);

  if (!data) {
    return null;
  }

  const metadataState = (data.metadataState as { status?: string } | null)?.status;

  const needsEnrichment =
    !data.igdbId &&
    metadataState !== "pending" &&
    metadataState !== "enriching" &&
    metadataState !== "complete";
  let enriched;

  if (needsEnrichment) {
    console.log(
      `[Library] Queueing metadata enrichment for ${data.title}`
    );

    enriched = metadataEnrichmentService.enrichGame(
      userId,
      data.id
    );
  }

  return enriched ?? gameJson(data);
}
async function getGameFilter(
  userId: string,
  searchparam: string,
  searchvalue: string
) {
  if (!isUserId(userId)) return [];
  const where = (() => {
    switch (searchparam) {
      case "title":
        return { title: searchvalue };
      case "progressStatus":
        return { progressStatus: searchvalue };
      case "tags":
        return { tags: { has: searchvalue } };
      case "_id":
      case "id":
        return isId(searchvalue) ? { id: searchvalue } : null;
      default:
        return null;
    }
  })();
  if (!where) return [];
  const data = await db().game.findMany({ where: { userId, ...where }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  return data.map(gameJson);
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
  const oldGame = await findGameRow(userId, gameid);

  if (!oldGame) {
    return null;
  }

  // Typing in hours on a game with no status means it has been started.
  if (payload.priorMinutes !== undefined && payload.progressStatus === undefined) {
    const sessions = await gameSessionRows(userId, oldGame.id);
    const inferred = statusFromHours(oldGame, totalPlayedMinutes({ ...oldGame, priorMinutes: payload.priorMinutes }, sessions), lastPlayedAt(oldGame, sessions));
    if (inferred) payload.progressStatus = inferred;
  }

  if (payload.progressStatus !== undefined && oldGame.progressStatus === payload.progressStatus) {
    return gameJson(oldGame);
  }

  const data = await updateGameRow(userId, gameid, { ...payload, ...(payload.tags ? { tags: payload.tags.map(String) } : {}) });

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
      data.id
    );
  }

  return gameJson(data);
}

async function deleteGame(
  userId: string,
  gameid: string
) {
  const data = await findGameRow(userId, gameid);

  if (!data) {
    return null;
  }

  // The game, its place in the collections, its review and its notes go together, and the tombstones sync needs are
  // written in the same transaction as the deletes.
  const count = await db().$transaction(async (tx) => {
    const { count } = await tx.game.deleteMany({ where: { id: data.id, userId } });
    if (count === 0) return 0; // someone else deleted it first
    await removeGameFromAllCollections(userId, data.id, tx);
    await tx.review.deleteMany({ where: { userId, gameId: data.id } });
    await tx.note.deleteMany({ where: { userId, gameId: data.id } });
    return count;
  });
  if (count === 0) return null;

  // Removing a game says "not for me": don't recommend it straight back.
  await markNotInterested(userId, { rawgId: data.rawgId, igdbId: data.igdbId }, data.title).catch(() => undefined);

  await activityService.createActivity(
    userId,
    "GAME_REMOVED",
    `Removed ${data.title} from library`
  );

  return gameJson(data);
}


export default {
  addGameToLibrary,
  getUserLibrary,
  libraryFacts,
  getGameFilter,
  getGameById,
  updateGame,
  deleteGame,
};
