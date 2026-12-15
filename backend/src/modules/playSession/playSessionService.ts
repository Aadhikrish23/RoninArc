import { Types } from "mongoose";

import PlaySession from "./PlaySessionModel";
import LibraryGame from "../library/LibraryGame";
import { totalPlayedMinutes } from "./playTotal";

/** Open sessions older than this are treated as abandoned rather than resumed. */
const ABANDONED_SESSION_MS = 12 * 60 * 60 * 1000;

const startSession = async (userId: Types.ObjectId, gameId: string) => {
  const existingSession = await PlaySession.findOne({
    userId,
    gameId,
    endedAt: null,
  }).sort({
    startedAt: -1,
  });

  if (existingSession) {
    // A session nobody ended (the game exit was never reported) must not be
    // resumed days later, or the next real launch inherits all that time.
    const ageMs = Date.now() - existingSession.startedAt.getTime();
    if (ageMs < ABANDONED_SESSION_MS) {
      return existingSession;
    }
    existingSession.endedAt = new Date();
    existingSession.durationMinutes = 0;
    await existingSession.save();
  }

  return PlaySession.create({
    userId,
    gameId,
  });
};

/**
 * `lastSeen`: when the desktop app last saw the game running. A check only notices a closed game a
 * few seconds later, so ending at "now" adds time that wasn't played. Kept between start and now.
 */
const endSession = async (userId: Types.ObjectId, gameId: string, lastSeen?: Date) => {
  const session = await PlaySession.findOne({
    userId,
    gameId,
    endedAt: null,
  }).sort({
    startedAt: -1,
  });

  if (!session) {
    return null;
  }

  const now = Date.now();
  const endedAt = new Date(
    lastSeen ? Math.min(now, Math.max(session.startedAt.getTime(), lastSeen.getTime())) : now,
  );

  const durationMinutes = Math.floor(
    (endedAt.getTime() - session.startedAt.getTime()) / (1000 * 60),
  );

  session.endedAt = endedAt;

  session.durationMinutes = durationMinutes;

  await session.save();

  return session;
};

const getRecentSessions = async (userId: Types.ObjectId, limit = 10) => {
  return PlaySession.find({
    userId,
  })
    .populate({ path: "gameId", match: { userId } })
    .sort({
      startedAt: -1,
    })
    .limit(limit);
};

const getUserPlaytimeStats = async (userId: Types.ObjectId) => {
  const sessions = await PlaySession.find({
    userId,
  });

  const totalMinutes = sessions.reduce(
    (sum, session) => sum + session.durationMinutes,
    0,
  );

  const completedSessions = sessions.filter(
    (session) => session.endedAt !== null,
  );
  const totalSessions = completedSessions.length;

  const averageSessionMinutes =
    completedSessions.length > 0
      ? Math.round(totalMinutes / completedSessions.length)
      : 0;

  const mostPlayed = await PlaySession.aggregate([
    {
      $match: { userId },
    },
    {
      $group: {
        _id: "$gameId",
        totalMinutes: {
          $sum: "$durationMinutes",
        },
      },
    },
    {
      $sort: {
        totalMinutes: -1,
      },
    },
    {
      $limit: 1,
    },
    {
      $lookup: {
        from: "gamelibraries",
        localField: "_id",
        foreignField: "_id",
        as: "game",
      },
    },
    {
      $unwind: "$game",
    },
  ]);

  return {
    totalMinutes,

    totalHours: Number((totalMinutes / 60).toFixed(1)),

    totalSessions,

    averageSessionMinutes,

    mostPlayedGame: mostPlayed[0]?.game || null,

    mostPlayedMinutes: mostPlayed[0]?.totalMinutes || 0,
  };
};

const getGamePlaytime = async (userId: Types.ObjectId, gameId: string) => {
  const sessions = await PlaySession.find({
    userId,
    gameId: new Types.ObjectId(gameId),
  });

  const game = await LibraryGame.findOne({ _id: new Types.ObjectId(gameId), userId }).lean();
  const totalMinutes = totalPlayedMinutes(game, sessions);

  const lastSession = await PlaySession.findOne({
    userId,
    gameId: new Types.ObjectId(gameId),
  }).sort({
    startedAt: -1,
  });

  return {
    totalHours: Number((totalMinutes / 60).toFixed(1)),
    lastPlayed: lastSession ? lastSession.startedAt : null,
  };
};

export default {
  startSession,

  endSession,

  getRecentSessions,

  getUserPlaytimeStats,

  getGamePlaytime,

};
