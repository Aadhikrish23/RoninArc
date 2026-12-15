import { Request, Response, NextFunction } from "express";
import { Types } from "mongoose";

import playSessionService, { parseWhen } from "./playSessionService";
import AppError from "../../shared/errors/AppError";
import gameLibrarymodel from "../library/LibraryGame";

export const startSession = async (req: Request, res: Response) => {
  try {
    const userId = req.user.id;

    const { gameId } = req.params;

    if (!Types.ObjectId.isValid(gameId)) {
      return res.status(400).json({
        Status: "Failed",
        Message: "Invalid game id",
      });
    }
    if (!(await gameLibrarymodel.exists({ _id: gameId, userId }))) {
      return res.status(404).json({
        Status: "Failed",
        Message: "Game not found in your library",
      });
    }

    const session = await playSessionService.startSession(
      new Types.ObjectId(userId),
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

    if (!Types.ObjectId.isValid(gameId)) {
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
      new Types.ObjectId(userId),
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
      new Types.ObjectId(userId),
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
      new Types.ObjectId(userId),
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

    if (!Types.ObjectId.isValid(gameId)) {
      return res.status(400).json({
        Status: "Failed",
        Message: "Invalid game id",
      });
    }

    const stats = await playSessionService.getGamePlaytime(
      new Types.ObjectId(userId),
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
    if (!Types.ObjectId.isValid(gameId)) return next(new AppError("Invalid game id", 400));
    if (!(await gameLibrarymodel.exists({ _id: gameId, userId: req.user.id }))) return next(new AppError("Game not found in your library", 404));
    const { minutes, when } = req.body ?? {};
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_PAST_MINUTES) return next(new AppError("minutes must be a whole number from 1 to 6000000", 400));
    const parsed = parseWhen(when);
    if (!parsed) return next(new AppError("when must be a past day (2023-12-25), month (2023-12) or year (2023)", 400));
    const session = await playSessionService.addPastPlay(new Types.ObjectId(req.user.id), gameId, minutes, parsed);
    return res.status(201).json({ Status: "Success", Data: session });
  } catch (error) {
    next(error);
  }
};

export const getPastPlay = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { gameId } = req.params;
    if (!Types.ObjectId.isValid(gameId)) return next(new AppError("Invalid game id", 400));
    const sessions = await playSessionService.listPastPlay(new Types.ObjectId(req.user.id), gameId);
    return res.status(200).json({ Status: "Success", Data: sessions });
  } catch (error) {
    next(error);
  }
};

export const deletePastPlay = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { gameId, sessionId } = req.params;
    if (!Types.ObjectId.isValid(gameId) || !Types.ObjectId.isValid(sessionId)) return next(new AppError("Invalid id", 400));
    const gone = await playSessionService.deletePastPlay(new Types.ObjectId(req.user.id), gameId, sessionId);
    if (!gone) return next(new AppError("That entry wasn't found", 404));
    return res.status(200).json({ Status: "Success" });
  } catch (error) {
    next(error);
  }
};
