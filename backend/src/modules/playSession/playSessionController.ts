import { Request, Response, NextFunction } from "express";

import playSessionService, { parseWhen } from "./playSessionService";
import AppError from "../../shared/errors/AppError";
import { gameExists } from "../library/gameStore";
import { isId } from "../../db/ids";

export const startSession = async (req: Request, res: Response) => {
  try {
    const userId = req.user.id;

    const { gameId } = req.params;

    if (!isId(gameId)) {
      return res.status(400).json({
        Status: "Failed",
        Message: "Invalid game id",
      });
    }
    if (!(await gameExists(userId, gameId))) {
      return res.status(404).json({
        Status: "Failed",
        Message: "Game not found in your library",
      });
    }

    const session = await playSessionService.startSession(
      userId,
      gameId,
    );

    return res.status(200).json({
      Status: "Success",
      Data: session,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return res.status(400).json({
      Status: "Failed",
      Message: message || "Failed to start session",
    });
  }
};

export const endSession = async (req: Request, res: Response) => {
  try {
    const userId = req.user.id;

    const { gameId } = req.params;

    if (!isId(gameId)) {
      return res.status(400).json({
        Status: "Failed",
        Message: "Invalid game id",
      });
    }

    // When the game was last seen running (sent by the desktop app); the service keeps it within the session.
    const rawEndedAt = req.body?.endedAt;
    const endedAt = rawEndedAt === undefined ? undefined : new Date(rawEndedAt);
    if (endedAt && (typeof rawEndedAt !== "string" || Number.isNaN(endedAt.getTime()))) {
      return res.status(400).json({
        Status: "Failed",
        Message: "endedAt must be a date-time",
      });
    }

    const session = await playSessionService.endSession(
      userId,
      gameId,
      endedAt,
    );

    if (!session) {
      return res.status(404).json({
        Status: "Failed",
        Message: "No active session found",
      });
    }

    return res.status(200).json({
      Status: "Success",
      Data: session,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return res.status(400).json({
      Status: "Failed",
      Message: message || "Failed to end session",
    });
  }
};

export const getRecentSessions = async (req: Request, res: Response) => {
  try {
    const userId = req.user.id;

    const limit = Math.max(1, Math.min(Number(req.query.limit || 10), 50));

    const sessions = await playSessionService.getRecentSessions(
      userId,
      limit,
    );

    return res.status(200).json({
      Status: "Success",
      Data: sessions,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return res.status(500).json({
      Status: "Failed",
      Message: message || "Failed to fetch sessions",
    });
  }
};

export const getPlaytimeStats = async (req: Request, res: Response) => {
  try {
    const userId = req.user.id;

    const stats = await playSessionService.getUserPlaytimeStats(
      userId,
    );

    return res.status(200).json({
      Status: "Success",
      Data: stats,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return res.status(500).json({
      Status: "Failed",
      Message: message || "Failed to fetch playtime stats",
    });
  }
};

export const getGamePlaytime = async (req: Request, res: Response) => {
  try {
    const userId = req.user.id;
    const { gameId } = req.params;

    if (!isId(gameId)) {
      return res.status(400).json({
        Status: "Failed",
        Message: "Invalid game id",
      });
    }

    const stats = await playSessionService.getGamePlaytime(
      userId,
      gameId,
    );

    return res.status(200).json({
      Status: "Success",
      Data: stats,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return res.status(500).json({
      Status: "Failed",
      Message: message || "Failed to fetch game playtime stats",
    });
  }
};


const MAX_PAST_MINUTES = 6_000_000;

/** Time played before RoninArc, dated to a day, month or year. */
export const addPastPlay = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { gameId } = req.params;
    if (!isId(gameId)) return next(new AppError("Invalid game id", 400));
    if (!(await gameExists(req.user.id, gameId))) return next(new AppError("Game not found in your library", 404));
    const { minutes, when } = req.body ?? {};
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_PAST_MINUTES) return next(new AppError("minutes must be a whole number from 1 to 6000000", 400));
    const parsed = parseWhen(when);
    if (!parsed) return next(new AppError("when must be a past day (2023-12-25), month (2023-12) or year (2023)", 400));
    const session = await playSessionService.addPastPlay(req.user.id, gameId, minutes, parsed);
    return res.status(201).json({ Status: "Success", Data: session });
  } catch (error) {
    next(error);
  }
};

export const getPastPlay = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { gameId } = req.params;
    if (!isId(gameId)) return next(new AppError("Invalid game id", 400));
    const sessions = await playSessionService.listPastPlay(req.user.id, gameId);
    return res.status(200).json({ Status: "Success", Data: sessions });
  } catch (error) {
    next(error);
  }
};

export const deletePastPlay = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { gameId, sessionId } = req.params;
    if (!isId(gameId) || !isId(sessionId)) return next(new AppError("Invalid id", 400));
    const gone = await playSessionService.deletePastPlay(req.user.id, gameId, sessionId);
    if (!gone) return next(new AppError("That entry wasn't found", 404));
    return res.status(200).json({ Status: "Success" });
  } catch (error) {
    next(error);
  }
};
