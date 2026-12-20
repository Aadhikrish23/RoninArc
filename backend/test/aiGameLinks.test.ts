import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { RecommendGamesTool } from "../src/modules/ai/domains/games/actions/recommendation/RecommendGamesTool";
import recommendationToolService from "../src/modules/ai/domains/games/services/RecommendationToolService";

test("each recommended game comes with the page to open for it", async () => {
  const pick = (title: string, extra: object) => ({ title, genres: [], score: 1, reasons: [], ...extra });
  const recommend = mock.method(recommendationToolService, "recommend", async () => ({
    backlog: [pick("Garden Story", { source: "library", gameId: "abc", igdbId: 11 }), pick("By Name Only", { source: "library", gameId: "def" })],
    discover: [pick("Fez", { source: "igdb", igdbId: 22 })],
    focus: [],
    profile: { personalized: true },
  }) as any);
  const context: any = { userId: "u1", clientActions: [] };
  await new RecommendGamesTool().execute({}, context);
  assert.deepEqual(context.clientActions, [
    { type: "game_link", title: "Garden Story", id: "11" },
    { type: "game_link", title: "By Name Only", id: "def" },
    { type: "game_link", title: "Fez", id: "22" },
  ]);
  recommend.mock.restore();
});
