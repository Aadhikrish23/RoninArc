import libraryServices from "../../../../library/libraryServices";
import { ContextProvider } from "../../../context/ContextProvider";
import { ContextCategory } from "../../../context/ContextCategory";
import { ContextRequest } from "../../../context/ContextRequest";
import { ContextResult } from "../../../context/ContextResult";
import { ContextFact } from "../../../context/ContextFact";
import { IntentTargetType } from "../../../intent/IntentTargetType";
import { matchLibraryTitle } from "./matchLibraryTitle";

export class LibraryContextProvider implements ContextProvider {
  readonly category = ContextCategory.Library;

  /**
   * Resolves library facts for game targets defined in request.
   */
  async build(request: ContextRequest): Promise<ContextResult> {
    const facts: ContextFact[] = [];

    const gameTargets = request.targets.filter(
      (t) => t.type === IntentTargetType.Game,
    );

    // The whole library is read once: a game, or a series, is found whatever case it is written in and whatever its status is
    // (a game with no status is as much in the library as any other).
    const library = gameTargets.length > 0 ? ((await libraryServices.getUserLibrary(request.userId)) as { title: string }[]) : [];

    for (const target of gameTargets) {
      const libraryGames = matchLibraryTitle(library, target.name);

      if (libraryGames && libraryGames.length > 0) {
        for (const game of libraryGames) {
          facts.push({
            category: this.category,
            value: game,
            confidence: 1.0,
            source: "LibraryDatabase",
            timestamp: new Date(),
          });
        }
      } else {
        facts.push({
          category: this.category,
          value: { title: target.name, existsInLibrary: false },
          confidence: 0.5,
          source: "LibraryDatabase",
          timestamp: new Date(),
        });
      }
    }

    return {
      category: this.category,
      facts,
    };
  }
}
