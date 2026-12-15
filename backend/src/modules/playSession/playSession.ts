import express from "express";

import authMiddleware from "../auth/authMiddleware";

import {
  startSession,
  endSession,
  getRecentSessions,
  getPlaytimeStats,
  getGamePlaytime,
  addPastPlay,
  getPastPlay,
  deletePastPlay,
} from "./playSessionController";

const router = express.Router();

router.use(authMiddleware);

router.post("/start/:gameId", startSession);

router.post("/end/:gameId", endSession);

router.get("/recent", getRecentSessions);

router.get("/stats", getPlaytimeStats);

router.get("/game/:gameId", getGamePlaytime);

// Time played before RoninArc, dated by hand
router.post("/past/:gameId", addPastPlay);
router.get("/past/:gameId", getPastPlay);
router.delete("/past/:gameId/:sessionId", deletePastPlay);

export default router;

