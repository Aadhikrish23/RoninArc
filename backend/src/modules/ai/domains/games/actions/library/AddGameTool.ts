import { BaseTool } from "../../../../sdk/BaseTool";
import { AIToolContext } from "../../../../sdk/AIToolContext";
import { AIToolResult } from "../../../../sdk/AIToolResult";
import libraryToolService from "../../services/LibraryToolService";
import gameDbToolService from "../../services/GameDbToolService";
import { db } from "../../../../../../db/client";
import { gameJson } from "../../../../../library/gameStore";
import { MIN_CONFIDENT_MATCH, rankByTitle } from "../../../../../igdb/titleMatch";
import { expandAbbreviation } from "../../../../../igdb/gameAbbreviations";

interface AddGameInput {
  gameName: string;
}

export class AddGameTool extends BaseTool<AddGameInput, any> {
  readonly category = "library";

  readonly name = "add_game";

  readonly description =
    "Searches the game database for a game by name and adds the best match to the user's library.";

  async execute(
    input: AddGameInput,
    context: AIToolContext,
  ): Promise<AIToolResult<any>> {
    const gameName = (input.gameName || "").trim();
    if (!gameName) {
      return this.failure("I need a game name to add.");
    }

    // "ds3" -> "Dark Souls III": the database can't make that jump by itself.
    const searchTerm = expandAbbreviation(gameName) ?? gameName;
    let results = await gameDbToolService.searchGames(searchTerm, 1);

    // Never just take the first result: pick the title that actually matches
    // what was asked for (including abbreviations like "rdr 2" or "gta 5"), and
    // if nothing does, say so instead of adding some other game.
    let ranked = rankByTitle(searchTerm, (results ?? []) as typeof results[number][]);
    // "add silksnog": nothing close, so try a typo-tolerant search before giving up.
    if ((ranked[0]?.score ?? 0) < 70) {
      const fuzzy = await gameDbToolService.searchGames(searchTerm, 1, false).catch(() => []);
      const seen = new Set((results ?? []).map((r: any) => r.id));
      results = [...(results ?? []), ...fuzzy.filter((g: any) => !seen.has(g.id))];
      ranked = rankByTitle(searchTerm, results as typeof results[number][]);
    }
    if (!results || results.length === 0) {
      return this.failure(`I couldn't find a game called "${gameName}". Check the spelling, or try the full title.`);
    }
    if (ranked[0].score < MIN_CONFIDENT_MATCH) {
      const closest = ranked.slice(0, 3).map((r) => `"${r.item.name}"`).join(", ");
      return this.failure(`I couldn't find a game called "${gameName}". The closest matches were ${closest}. Try the full title.`);
    }
    // "add zelda" once added a 2023 fan remake called "Zelda" (4 player reviews) because its title
    // matched exactly. When the best title match is obscure and real games in the series match
    // too, ask which one instead of guessing.
    const top = ranked[0];
    const added = (r: { item: any }) => Number(r.item.added ?? 0);
    const known = ranked.filter((r) => r !== top && r.score >= 60 && added(r) >= Math.max(200, added(top) * 20));
    if (added(top) < 50 && known.length > 0) {
      const options = known.slice(0, 3).map((r) => r.item.name);
      return this.success(
        { ambiguous: true, options },
        `Which one do you mean? For example ${options.map((o) => `"${o}"`).join(", ")}. Say "add" with the full title and I'll add it.`,
        { ambiguous: true },
      );
    }
    const match = top.item;

    try {
      const game = await libraryToolService.addGame(context.userId, {
        igdbId: match.id,
        title: match.name,
        imageURL: match.imageURL || undefined,
        tags: match.genres || [],
        progressStatus: "plan",
      });

      return this.success(game, `I've added ${match.name} to your library as Plan to Play.`);
    } catch (error: any) {
      if (error?.statusCode === 400 || /already exists/i.test(error?.message || "")) {
        // Not a failure: the game is there, so "add X and mark it completed" can carry on.
        const existing = await db().game.findFirst({ where: { userId: context.userId, OR: [{ igdbId: match.id }, { title: match.name }] } });
        return this.success(existing ? gameJson(existing) : { title: match.name }, `${match.name} is already in your library.`, { alreadyInLibrary: true });
      }
      throw error;
    }
  }
}
