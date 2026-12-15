import { db } from "../../db/client";
import { isId, newId } from "../../db/ids";
import { touch } from "../../db/touch";
import { isUniqueViolation } from "../auth/userStore";
import { workspaceIdFor } from "../../db/workspace";
import activityService from "../activity/activityService";
import { gameTitleOf } from "../library/gameStore";
import { findReviewRow, reviewJson } from "./reviewStore";

/** The game's title for activity messages ("Rated Hades 9/10"), or a generic fallback. */
const titleOf = async (userId: string, gameId: string) => (await gameTitleOf(userId, gameId)) ?? "a game";

const getReview = async (userId: string, gameId: string) => {
  const review = await findReviewRow(userId, gameId);
  return review ? reviewJson(review) : null;
};

const upsertReview = async (
  userId: string,
  gameId: string,
  rating: number,
  reviewText?: string,
) => {
  if (!isId(gameId)) throw new Error("Invalid game id");
  // What the reviews model always refused.
  if (typeof rating !== "number" || !(rating >= 1 && rating <= 10)) throw new Error("Rating must be from 1 to 10");

  const existingReview = await findReviewRow(userId, gameId);

  // No text given (e.g. "rate it 9") keeps the existing review text instead of wiping it.
  const cleanText = reviewText === undefined ? existingReview?.reviewText ?? "" : reviewText.trim();
  if (existingReview && existingReview.rating === rating && existingReview.reviewText === cleanText) {
    return reviewJson(existingReview);
  }

  const write = async () =>
    db().review.upsert({
      where: { userId_gameId: { userId, gameId } },
      create: touch({ id: newId(), userId, workspaceId: await workspaceIdFor(userId), gameId, rating, reviewText: cleanText }),
      update: touch({ rating, reviewText: cleanText }),
    });
  let review;
  try {
    review = await write();
  } catch (error) {
    // Two ratings of one game at once: the other one made the row between the check and the write. Update it.
    if (!isUniqueViolation(error)) throw error;
    review = await write();
  }

  await activityService.createActivity(
    userId,
    existingReview ? "REVIEW_UPDATED" : "REVIEW_CREATED",
    existingReview
      ? `Updated rating for ${await titleOf(userId, gameId)} to ${rating}/10`
      : `Rated ${await titleOf(userId, gameId)} ${rating}/10`,
    gameId,
  );

  return reviewJson(review);
};

const deleteReview = async (userId: string, gameId: string) => {
  const found = await findReviewRow(userId, gameId);
  if (!found) return null;
  // The sync tombstone is written in the same transaction as the delete. Someone else may have deleted it first.
  const { count } = await db().review.deleteMany({ where: { id: found.id } });
  if (count === 0) return null;

  await activityService.createActivity(
    userId,
    "REVIEW_DELETED",
    `Deleted review for ${await titleOf(userId, gameId)}`,
    gameId,
  );

  return reviewJson(found);
};
export default { getReview, upsertReview, deleteReview };
