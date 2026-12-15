import Review from "../review/Reviewmodel";
import Collection from "../collection/CollectionModel";
import Activity from "../activity/ActivityModel";
import PlaySession from "../playSession/PlaySessionModel";
import Note from "../notes/Notemodel";
import RecommendationFeedback from "../recommendation/RecommendationFeedback";

/** The Mongo-side data of an account. Its games and Epic ownership are in Postgres: `deleteAccountRows` removes them. */
export async function deleteUserData(userId: string) {
  await Promise.all([
    Review.deleteMany({ userId }),

    Collection.deleteMany({
      userId,
    }),

    Activity.deleteMany({
      userId,
    }),

    PlaySession.deleteMany({
      userId,
    }),

    Note.deleteMany({ userId }),

    RecommendationFeedback.deleteMany({ userId }),
  ]);
}
