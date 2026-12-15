import RecommendationFeedback from "../recommendation/RecommendationFeedback";

/**
 * The Mongo-side data of an account (recommendation feedback). Everything else it owns is in Postgres, and
 * `deleteAccountRows` removes it with the account.
 */
export async function deleteUserData(userId: string) {
  await RecommendationFeedback.deleteMany({ userId });
}
