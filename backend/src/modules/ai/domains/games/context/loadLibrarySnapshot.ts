import { Types } from "mongoose";
import { db } from "../../../../../db/client";
import Collection from "../../../../collection/CollectionModel";
import type { LibrarySnapshot } from "../../../context/LibrarySnapshot";

const MAX_GAMES = 300;

/** The user's games (newest first) and collections, for the planner and the rules. */
export async function loadLibrarySnapshot(userId: string): Promise<LibrarySnapshot> {
  const uid = new Types.ObjectId(userId);
  const [games, totalGames, collections] = await Promise.all([
    db().game.findMany({
      where: { userId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: MAX_GAMES,
      select: { id: true, title: true, progressStatus: true },
    }),
    db().game.count({ where: { userId } }),
    Collection.find({ userId: uid }).sort({ createdAt: -1 }).select("name").lean(),
  ]);
  return {
    games: games.map((g: any) => ({ title: g.title, status: g.progressStatus || "none", id: g.id })),
    totalGames,
    collections: collections.map((c: any) => c.name),
  };
}
