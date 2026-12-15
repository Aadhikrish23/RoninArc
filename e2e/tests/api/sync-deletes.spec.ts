import path from "node:path";
import { test, expect } from "@playwright/test";
import { applyPull } from "../../../backend/src/modules/sync/localSync";
import RecommendationFeedback from "../../../backend/src/modules/recommendation/RecommendationFeedback";
import { MONGO_URL } from "../../env";

// The backend's own mongoose, so the models above use this connection.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const mongoose = require(path.resolve(__dirname, "../../../backend/node_modules/mongoose"));

// A sync round pushes first and pulls second. Something deleted in between is still in the cloud's
// answer, and used to be written straight back.
test.describe("Sync and deletes made mid-round", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(() => mongoose.connect(`${MONGO_URL}/RoninArc_sync_deletes`));
  test.afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  /** Dismisses a game, remembers what the cloud holds, then undoes it here. */
  const dismissedThenUndone = async () => {
    const userId = new mongoose.Types.ObjectId();
    // The app keeps these in Postgres now; this spec still tests the (Mongo) sync code, so it uses the sync model directly.
    await RecommendationFeedback.create({ userId, igdbId: 901, title: "Game 901" });
    const inCloud = await RecommendationFeedback.collection.findOne({ userId });
    await RecommendationFeedback.deleteOne({ userId, igdbId: 901 });
    return { userId, inCloud: inCloud! };
  };
  const pull = (doc: unknown) => applyPull({ changes: { feedback: [mongoose.mongo.BSON.EJSON.serialize(doc)] } });

  test("the cloud's older copy doesn't bring back what was just deleted @negative", async () => {
    const { userId, inCloud } = await dismissedThenUndone();
    await pull(inCloud);
    expect(await RecommendationFeedback.countDocuments({ userId })).toBe(0);
  });

  test("a change made on another device after the delete still arrives @positive", async () => {
    const { userId, inCloud } = await dismissedThenUndone();
    await pull({ ...inCloud, updatedAt: new Date(Date.now() + 60_000) });
    expect(await RecommendationFeedback.countDocuments({ userId })).toBe(1);
  });
});
