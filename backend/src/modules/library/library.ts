import express from "express";
import authMiddleware from "../auth/authMiddleware";
import librarycontroller from "./librarycontroller";

const library_router = express.Router();

// Get all games
library_router.get("/", authMiddleware, librarycontroller.getLibrary);

// Add a new game
library_router.post("/add", authMiddleware, librarycontroller.addGame);

// Which names found on the PC are known games
library_router.post("/match-titles", authMiddleware, librarycontroller.matchTitles);

// Dynamic filter
library_router.get(
  "/filter/search",
  authMiddleware,
  librarycontroller.filterGames,
);

// Get a single game by id
library_router.get("/:gameid", authMiddleware, librarycontroller.getGameById);

// Update a single game by id
library_router.patch("/:gameid", authMiddleware, librarycontroller.updateGame);

// Delete a single game by id
library_router.post("/:gameid/merge", authMiddleware, librarycontroller.mergeGame);

library_router.delete("/:gameid", authMiddleware, librarycontroller.deleteGame);
library_router.post(
  "/:gameid/enrich",
  authMiddleware,
  librarycontroller.enrichGame,
);

export default library_router;
