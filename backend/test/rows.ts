import { db } from "../src/db/client";
import { newId } from "../src/db/ids";
import { touch } from "../src/db/touch";
import { workspaceIdFor } from "../src/db/workspace";

/** Rows written straight into the notes, reviews, collections and activities tables (no service, no activity entry). `data` wins, `updatedAt` included. */

export const makeNote = async (userId: string, gameId: string, data: Record<string, unknown> = {}) =>
  db().note.create({ data: { ...touch({ id: newId(), userId, workspaceId: await workspaceIdFor(userId), gameId, content: "A note" }), ...data } as never });

export const makeReview = async (userId: string, gameId: string, data: Record<string, unknown> = {}) =>
  db().review.create({ data: { ...touch({ id: newId(), userId, workspaceId: await workspaceIdFor(userId), gameId, rating: 8, reviewText: "" }), ...data } as never });

export const makeCollection = async (userId: string, name: string, data: Record<string, unknown> = {}) =>
  db().collection.create({ data: { ...touch({ id: newId(), userId, workspaceId: await workspaceIdFor(userId), name }), ...data } as never });

export const makeActivity = async (userId: string, data: Record<string, unknown> = {}) =>
  db().activity.create({
    data: { ...touch({ id: newId(), userId, workspaceId: await workspaceIdFor(userId), type: "GAME_ADDED", message: "Added a game" }), ...data } as never,
  });
