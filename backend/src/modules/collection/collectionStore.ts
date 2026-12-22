import type { Collection } from "../../generated/prisma/client";
import { db, type Db } from "../../db/client";
import { isId, isUserId } from "../../db/ids";
import { pcNow } from "../../shared/clock";

/** One row of the collections table, as Prisma returns it. */
export type CollectionRow = Collection;

/** A Prisma client or the transaction client of `db().$transaction(async (tx) => ...)`. */
type Client = Pick<Db, "$executeRawUnsafe">;

/**
 * The JSON the API has always sent for a collection: `_id` (no `id`), the name, description and game ids (as ids; the
 * services swap them for the games where an endpoint populates them), ISO dates, no storage-only columns.
 */
export function collectionJson(row: CollectionRow) {
  return {
    _id: row.id,
    userId: row.userId,
    name: row.name,
    description: row.description,
    gameIds: row.gameIds,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** A row the way code written for Mongo lean results reads it: `_id` beside `id`. */
export const withCollectionId = <T extends { id: string }>(row: T): T & { _id: string } => ({ ...row, _id: row.id });

/** The user's collection with this id; null when there is none (or an id is not an id). */
export function findCollectionRow(userId: string, collectionId: unknown): Promise<CollectionRow | null> {
  if (!isUserId(userId) || !isId(collectionId)) return Promise.resolve(null);
  return db().collection.findFirst({ where: { id: collectionId, userId } });
}

/** The user's collection with exactly this name; null when there is none. */
export function findCollectionByName(userId: string, name: string): Promise<CollectionRow | null> {
  if (!isUserId(userId)) return Promise.resolve(null);
  return db().collection.findFirst({ where: { userId, name }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
}

/** Every collection of the user, oldest first, or newest first with `newestFirst`. */
export function userCollectionRows(userId: string, newestFirst = false): Promise<CollectionRow[]> {
  if (!isUserId(userId)) return Promise.resolve([]);
  const dir = newestFirst ? "desc" : "asc";
  return db().collection.findMany({ where: { userId }, orderBy: [{ createdAt: dir }, { id: dir }] });
}

/**
 * Puts `gameId` at the end of the collection's games unless it is already there, in one statement (so two adds at once
 * cannot lose one). Returns whether it was added.
 */
export async function addGameId(userId: string, collectionId: string, gameId: string): Promise<boolean> {
  const { count } = await db().collection.updateMany({
    where: { id: collectionId, userId, NOT: { gameIds: { has: gameId } } },
    data: { gameIds: { push: gameId }, updatedAt: pcNow() },
  });
  return count > 0;
}

/** Takes `gameId` out of one collection, in one statement. Returns whether it was there. */
export async function removeGameId(userId: string, collectionId: string, gameId: string, client: Client = db()): Promise<boolean> {
  const count = await client.$executeRawUnsafe(
    `UPDATE roninarc.collections SET game_ids = array_remove(game_ids, $3::text), updated_at = $4::timestamptz WHERE id = $1 AND user_id = $2 AND $3::text = ANY(game_ids)`,
    collectionId,
    userId,
    gameId,
    pcNow().toISOString(),
  );
  return count > 0;
}

/** Takes a game out of every one of the user's collections that has it (a game left the library). Only those collections change. */
export async function removeGameFromAllCollections(userId: string, gameId: string, client: Client = db()): Promise<void> {
  await client.$executeRawUnsafe(
    `UPDATE roninarc.collections SET game_ids = array_remove(game_ids, $2::text), updated_at = $3::timestamptz WHERE user_id = $1 AND $2::text = ANY(game_ids)`,
    userId,
    gameId,
    pcNow().toISOString(),
  );
}

/** Adds `gameId` (at the end, if it is not there yet) to each of these collections of the user. */
export async function addGameToCollections(userId: string, collectionIds: string[], gameId: string): Promise<void> {
  const ids = collectionIds.filter(isId);
  if (ids.length === 0 || !isUserId(userId)) return;
  await db().collection.updateMany({
    where: { id: { in: ids }, userId, NOT: { gameIds: { has: gameId } } },
    data: { gameIds: { push: gameId }, updatedAt: pcNow() },
  });
}
