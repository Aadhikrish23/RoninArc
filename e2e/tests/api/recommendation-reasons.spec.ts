import { test, expect } from "@playwright/test";
import { buildTasteProfile, linkFor, playedGames, rankBacklog, rankDiscover } from "../../../backend/src/modules/recommendation/recommendationEngine";

const game = (title: string, extra: Record<string, unknown> = {}) =>
  ({ _id: title, title, tags: ["Action", "RPG"], styles: [], series: [], developers: [], progressStatus: "none", rating: null, playMinutes: 0, ...extra }) as any;

const darkSouls = game("Dark Souls", { progressStatus: "playing", developers: ["FromSoftware"], styles: ["souls-like"] });
const godOfWar = game("God of War", { progressStatus: "playing", developers: ["Santa Monica Studio"] });

// A suggestion has to connect to a game the user plays, and say how.
test.describe("Recommendation reasons", () => {
  const played = playedGames([darkSouls, godOfWar]);

  test("same series, then same studio, then same style @positive", () => {
    expect(linkFor({ title: "God of War Ragnar\u00f6k" }, played)?.reason).toBe("Same series as God of War");
    expect(linkFor({ title: "Sekiro", developers: ["FromSoftware"] }, played)?.reason).toBe("From FromSoftware, like Dark Souls");
    expect(linkFor({ title: "Lies of P", styles: ["souls-like"] }, played)?.reason).toBe("Souls-like, like Dark Souls");
  });

  test("sharing genres or one word of a title is not a link @negative", () => {
    expect(linkFor({ title: "The Witcher 3" }, played)).toBeUndefined();
    expect(linkFor({ title: "God Eater" }, played)).toBeUndefined();
  });

  test("a free claim with no status is never suggested unless it links @negative", () => {
    const library = [darkSouls, game("Free Claim"), game("Sekiro", { developers: ["FromSoftware"] })];
    const picks = rankBacklog(library, buildTasteProfile(library), { limit: 6 });
    expect(picks.map((r) => r.title)).toEqual(["Dark Souls", "Sekiro"]);
  });

  test("a well-reviewed game with no link is not a discovery @negative", () => {
    const picks = rankDiscover(
      [
        { id: 7, name: "The Witcher 3: Wild Hunt", genres: ["Action", "RPG"], rating: 4.8, criticScore: 95 },
        { id: 8, name: "Sekiro", genres: ["Action"], developers: ["FromSoftware"] },
      ],
      [darkSouls],
      buildTasteProfile([darkSouls]),
      { limit: 6, dismissed: new Set(), linkedOnly: true },
    );
    expect(picks.map((r) => [r.title, r.reasons])).toEqual([["Sekiro", ["From FromSoftware, like Dark Souls"]]]);
  });
});
