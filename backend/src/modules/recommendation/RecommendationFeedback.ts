import mongoose from "mongoose";
import { tombstonePlugin } from "../sync/tombstonePlugin";

// A game the user said "Not interested" to, so discovery stops suggesting it.
// The app itself reads and writes this in Postgres (feedbackStore.ts); this Mongoose model is only what the
// sync module still uses, until it moves over.
const recommendationFeedbackSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    rawgId: { type: Number },
    igdbId: { type: Number },
    title: { type: String, default: "", trim: true, maxlength: 300 },
  },
  // Indexes are no longer synced at start-up: the app's data is in Postgres.
  { timestamps: true, autoIndex: false },
);

// Each only covers entries that have that id: to a plain unique index, a missing id is a value,
// so a second game known only by its other id would count as a duplicate.
recommendationFeedbackSchema.index({ userId: 1, rawgId: 1 }, { unique: true, name: "feedback_user_rawg", partialFilterExpression: { rawgId: { $type: "number" } } });
recommendationFeedbackSchema.index({ userId: 1, igdbId: 1 }, { unique: true, name: "feedback_user_igdb", partialFilterExpression: { igdbId: { $type: "number" } } });

// Deletions are recorded so sync can pass them on (modules/sync).
recommendationFeedbackSchema.plugin(tombstonePlugin, { coll: "feedback" });

const RecommendationFeedback = mongoose.model("RecommendationFeedback", recommendationFeedbackSchema);

export default RecommendationFeedback;
