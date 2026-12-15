import { db } from "../../../../../db/client";
import type { LibrarySnapshot } from "../../../context/LibrarySnapshot";

const MAX_GAMES = 300;

/** The user's games (newest first) and collections, for the planner and the rules. */
export async function loadLibrarySnapshot(userId: string): Promise<LibrarySnapshot> {
  const [games, totalGames, collections] = await Promise.all([
    db().game.findMany({
      where: { userId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: MAX_GAMES,
      select: { id: true, title: true, progressStatus: true },
    }),
    db().game.count({ where: { userId } }),
    db().collection.findMany({ where: { userId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { name: true } }),
  ]);
  return {
    games: games.map((g: any) => ({ title: g.title, status: g.progressStatus || "none", id: g.id })),
    totalGames,
    collections: collections.map((c: any) => c.name),
  };
}
