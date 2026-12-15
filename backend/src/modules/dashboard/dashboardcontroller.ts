import { NextFunction, Request, Response } from "express";
import dashboardOverviewService from "./dashboardOverviewService";
import { gameJson, userGameRows } from "../library/gameStore";
import { db } from "../../db/client";

const getDashboardStats = async (req: Request, res: Response) => {
  try {
    const userId = req.user.id;

    // Oldest first, like the natural order Mongo gave.
    const rows = await userGameRows(userId);
    const games: any[] = rows;
    const continuePlaying = rows.filter((g) => g.progressStatus === "playing").slice(0, 5).map(gameJson);
    const recentGames = [...rows]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))
      .slice(0, 5)
      .map(gameJson);
    const reviews = await db().review.findMany({ where: { userId }, select: { rating: true } });
    const reviewsWritten = reviews.length;
    const averageRating =
      reviews.length > 0
        ? (
            reviews.reduce((sum, review) => sum + review.rating, 0) /
            reviews.length
          ).toFixed(1)
        : "0";
    const genreMap: Record<string, number> = {};

    games.forEach((game) => {
      game.tags?.forEach((tag: string) => {
        genreMap[tag] = (genreMap[tag] || 0) + 1;
      });
    });

    const genreStats = Object.entries(genreMap)
      .map(([genre, count]) => ({
        genre,
        count,
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);

    const ownedCount = games.filter((g) => g.providers && Object.keys(g.providers).length > 0).length;
    const installedCount = games.filter((g) => {
      if (!g.providers) return false;
      return Object.values(g.providers).some((p: any) => p.installed === true);
    }).length;

    const statusStats = [
      {
        status: "Owned Games",
        count: ownedCount,
      },
      {
        status: "Installed Games",
        count: installedCount,
      },
      {
        status: "Currently Playing",
        count: games.filter((g) => g.progressStatus === "playing").length,
      },
      {
        status: "Planned",
        count: games.filter((g) => g.progressStatus === "plan").length,
      },
      {
        status: "Completed",
        count: games.filter((g) => g.progressStatus === "completed").length,
      },
      {
        status: "Paused",
        count: games.filter((g) => g.progressStatus === "paused").length,
      },
      {
        status: "Dropped",
        count: games.filter((g) => g.progressStatus === "dropped").length,
      },
    ];

    const stats = {
      totalGames: games.length,

      owned: ownedCount,
      installed: installedCount,
      playing: games.filter((g) => g.progressStatus === "playing").length,

      completed: games.filter((g) => g.progressStatus === "completed").length,

      continuePlaying,

      recentGames,

      genreStats,

      statusStats,
    };

    return res.status(200).json(stats);
  } catch (error) {
    return res.status(500).json({
      message: "Failed to load dashboard stats",
    });
  }
};

/** GET /dashboard/overview -- everything the dashboard page shows, in one call. */
const getDashboardOverview = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await dashboardOverviewService.getOverview(req.user.id);
    return res.status(200).json({ Status: "Success", Data: data });
  } catch (error) {
    return next(error);
  }
};

export default {
  getDashboardStats,
  getDashboardOverview,
};
