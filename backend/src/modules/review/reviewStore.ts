import type { Prisma, Review } from "../../generated/prisma/client";
import { db } from "../../db/client";
import { isId, isUserId } from "../../db/ids";
import { withGame } from "../library/gameStore";

/** One row of the reviews table, as Prisma returns it. */
export type ReviewRow = Review;

/** The JSON the API has always sent for a review: `_id` (no `id`), the ratings and text, ISO dates, no storage-only columns. */
export function reviewJson(row: ReviewRow) {
  return {
    _id: row.id,
    userId: row.userId,
    gameId: row.gameId,
    rating: row.rating,
    reviewText: row.reviewText,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The user's review of one game; null when there is none (or an id is not an id). */
export function findReviewRow(userId: string, gameId: unknown): Promise<ReviewRow | null> {
  if (!isUserId(userId) || !isId(gameId)) return Promise.resolve(null);
  return db().review.findFirst({ where: { userId, gameId } });
}

/** Whether the user has reviewed this game. */
export async function hasReview(userId: string, gameId: unknown): Promise<boolean> {
  if (!isUserId(userId) || !isId(gameId)) return false;
  return (await db().review.count({ where: { userId, gameId } })) > 0;
}

/**
 * The user's reviews as the AI code reads them: each review as JSON with its `gameId` replaced by the game (null when the
 * game is gone), the way a populated query gave them. Oldest first unless `orderBy` says otherwise.
 */
export async function reviewsWithGame(userId: string, args: { orderBy?: Prisma.ReviewOrderByWithRelationInput[]; take?: number } = {}) {
  if (!isUserId(userId)) return [];
  const rows = await db().review.findMany({
    where: { userId },
    orderBy: args.orderBy ?? [{ createdAt: "asc" }, { id: "asc" }],
    ...(args.take !== undefined ? { take: args.take } : {}),
  });
  return withGame(userId, rows.map(reviewJson));
}
