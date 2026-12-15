import { mergeGames } from "./mergeGames";
import libraryServices from "./libraryServices";
import type { Request, Response, NextFunction } from "express";
import AppError from "../../shared/errors/AppError";
import mongoose from "mongoose";
import metadataEnrichmentService from "./metadataEnrichmentService";
import igdbService from "../igdb/igdbService";
import { rankByTitle } from "../igdb/titleMatch";

const allowerstatus = ["none", "plan", "playing", "paused", "completed", "dropped"];
const allowedSearchParams = ["title", "tags", "progressStatus"];

interface updatetype {
  tags?: string[];
  exePath?: string;
  progressStatus: string;
}
const addGame = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user.id;
    const igdbId = req.body.igdbId;
    let title = req.body.title;
    let description = req.body.description;
    let tags = req.body.tags;
    let imageURL = req.body.imageURL;
    let exePath = req.body.exePath;
    let status = req.body.progressStatus;

    let lastPlayedAt: Date | undefined;
    if (req.body.lastPlayedAt !== undefined) {
      lastPlayedAt = new Date(req.body.lastPlayedAt);
      if (typeof req.body.lastPlayedAt !== "string" || Number.isNaN(lastPlayedAt.getTime()) || lastPlayedAt.getTime() > Date.now() + 86_400_000) {
        return next(new AppError("lastPlayedAt must be a date in the past", 400));
      }
    }

    const custom = req.body.custom === true;
    if (!custom && (typeof igdbId !== "number" || Number.isNaN(igdbId))) {
      return next(new AppError("Valid igdbId is required", 400));
    }
    if (typeof title !== "string" || !title || title.trim() === "") {
      return next(new AppError("Title is required", 400));
    }
    if (!Array.isArray(tags)) {
      return next(new AppError("Invalid Tags", 400));
    }
    if (
      (typeof description !== "string" && description !== undefined) ||
      (typeof imageURL !== "string" && imageURL !== undefined) ||
      (typeof exePath !== "string" && exePath !== undefined)
    ) {
      return next(
        new AppError(
          "Invalid inputs: description,imageURL,exePath must be text/string ",
          400,
        ),
      );
    }

    if (status !== undefined) {
      if (
        typeof status !== "string" ||
        !allowerstatus.includes(status.trim())
      ) {
        return next(new AppError("Invalid status", 400));
      }
    }
    const payload = {
      igdbId: custom ? undefined : igdbId,
      custom,
      lastPlayedAt,
      title: title.trim(),
      
      description: description !== undefined ? description.trim() : undefined,
      tags: tags,
      imageURL: imageURL !== undefined ? imageURL.trim() : undefined,
      exePath: exePath !== undefined ? exePath.trim() : undefined,
      progressStatus: status !== undefined ? status.trim() : "plan",
      allowDuplicate: req.body.allowDuplicate === true,
    };
    const data = await libraryServices.addGameToLibrary(userId, payload);

    return res.status(201).json({ Status: "Success", Data: data });
  } catch (error) {
    next(error);
  }
};

const getLibrary = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user.id;
    const data = await libraryServices.getUserLibrary(userId);

    return res.status(200).json({ Status: "Success", Data: data });
  } catch (error) {
    next(error);
  }
};

const getGameById = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user.id;

    const gameid = req.params.gameid;
    if (!mongoose.Types.ObjectId.isValid(gameid)) {
      return next(new AppError("Invalid game id", 400));
    }

    const data = await libraryServices.getGameById(userId, gameid);
    if (!data) {
      return next(new AppError("no value found", 404));
    }
    return res.status(200).json({ Status: "Success", Data: data });
  } catch (error) {
    next(error);
  }
};

const filterGames = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user.id;
    const searchparam = req.query.param as string;
    const searchvalue = req.query.value as string;
    if (!searchparam) {
      return next(new AppError("Missing search param", 400));
    }
    if (!searchvalue) {
      return next(new AppError("Missing search value", 400));
    }

    const normalizedParam = searchparam === "status" ? "progressStatus" : searchparam;

    if (!allowedSearchParams.includes(normalizedParam)) {
      return next(new AppError("Invalid Search params", 400));
    }
    if (
      !searchvalue ||
      typeof searchvalue !== "string" ||
      searchvalue.trim() === ""
    ) {
      return next(new AppError("Invalid Search value", 400));
    }
    const data = await libraryServices.getGameFilter(
      userId,
      normalizedParam,
      searchvalue,
    );

    if (!data) {
      return next(new AppError("no value found", 404));
    }
    return res.status(200).json({ Status: "Success", Data: data });
  } catch (error) {
    next(error);
  }
};

const updateGame = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user.id;

    let tags = req.body.tags;
    const gameid = req.params.gameid;

    let exePath = req.body.exePath;
    let status = req.body.progressStatus ;
    if (!mongoose.Types.ObjectId.isValid(gameid)) {
      return next(new AppError("Invalid game id", 400));
    }

    if (typeof exePath !== "string" && exePath !== undefined) {
      return next(
        new AppError("Invalid inputs: exePath must be text/string ", 400),
      );
    }
    if (status !== undefined) {
      if (
        typeof status !== "string" ||
        !allowerstatus.includes(status.trim())
      ) {
        return next(new AppError("Invalid status", 400));
      }
    }

    if (tags !== undefined && !Array.isArray(tags)) {
      return next(new AppError("Invalid Tags", 400));
    }

    const priorMinutes = req.body.priorMinutes;
    if (priorMinutes !== undefined && (!Number.isInteger(priorMinutes) || priorMinutes < 0 || priorMinutes > 6_000_000)) {
      return next(new AppError("Hours already played must be between 0 and 100000", 400));
    }

    let updates = <any>{};
    if (priorMinutes !== undefined) updates["priorMinutes"] = priorMinutes;
    if (Array.isArray(tags)) {
      updates["tags"] = tags;
    }

    if (status) {
      updates["progressStatus"] = status.trim();
    }
    if (exePath !== undefined) {
      updates["exePath"] = exePath.trim();
    }

    const data = await libraryServices.updateGame(userId, gameid, updates);
    if (!data) {
      return next(new AppError("no value found", 404));
    }
    return res.status(200).json({ Status: "Success", Data: data });
  } catch (error) {
    next(error);
  }
};

const deleteGame = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user.id;
    const gameid = req.params.gameid;

    if (!gameid || !mongoose.Types.ObjectId.isValid(gameid)) {
      return next(new AppError("invalid game id", 400));
    }
    const data = await libraryServices.deleteGame(userId, gameid);

    if (!data) {
      return next(new AppError("no value found", 404));
    }

    return res.status(200).json({ Status: "Success", Data: data });
  } catch (error) {
    next(error);
  }
};
const mergeGame = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { gameid } = req.params;
    const otherId = req.body?.otherId;
    if (!mongoose.Types.ObjectId.isValid(gameid) || typeof otherId !== "string" || !mongoose.Types.ObjectId.isValid(otherId)) {
      return next(new AppError("Invalid game id", 400));
    }
    const data = await mergeGames(req.user.id, gameid as string, otherId);
    return res.status(200).json({ Status: "Success", Data: data });
  } catch (error) {
    next(error);
  }
};
const enrichGame = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user.id;
    const gameid = req.params.gameid;

    if (!mongoose.Types.ObjectId.isValid(gameid)) {
      return next(new AppError("Invalid game id", 400));
    }

    const game = await metadataEnrichmentService.enrichGame(
      userId,
      gameid,
    );

    return res.status(200).json({
      Status: "Success",
      Data: game,
    });
  } catch (err) {
    next(err);
  }
};
/** A name found on the PC counts as a match only when it is nearly the game's own title. */
const CONFIDENT_SCORE = 85;
const MAX_TITLES = 60;

const matchTitles = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const titles = req.body.titles;
    if (!Array.isArray(titles) || titles.length === 0 || titles.length > MAX_TITLES || titles.some((t) => typeof t !== "string" || !t.trim() || t.length > 200)) {
      return next(new AppError(`titles must be a list of up to ${MAX_TITLES} names`, 400));
    }
    const results: { title: string; match: { igdbId: number; name: string; imageURL?: string } | null }[] = new Array(titles.length);
    let next_ = 0;
    // A few at a time: each name is one search of the game database.
    const worker = async () => {
      while (next_ < titles.length) {
        const i = next_++;
        const title = titles[i].trim();
        try {
          const best = rankByTitle(title, await igdbService.searchGames(title))[0];
          results[i] = { title, match: best && best.score >= CONFIDENT_SCORE ? { igdbId: best.item.id, name: best.item.name, imageURL: best.item.imageURL } : null };
        } catch {
          results[i] = { title, match: null };
        }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    return res.status(200).json({ Status: "Success", Data: results });
  } catch (error) {
    next(error);
  }
};

export default {
  addGame,
  matchTitles,
  getLibrary,
  getGameById,
  updateGame,
  deleteGame,
  filterGames,
  enrichGame,
  mergeGame
};
