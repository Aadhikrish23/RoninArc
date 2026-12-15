import { Types } from "mongoose";

import PlaySession from "./PlaySessionModel";
import { findGameRow, gamesByIds, withGame } from "../library/gameStore";
import { lastPlayedAt, totalPlayedMinutes } from "./playTotal";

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
  const sessions = await PlaySession.find({
    userId,
    manual: { $ne: true },
  })
    .sort({
      startedAt: -1,
    })
    .limit(limit);
  // The games live in Postgres: what populate({ path: "gameId" }) did, by hand.
  return withGame(String(userId), sessions);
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
    (session) => session.endedAt !== null && !session.manual,
  );
  const totalSessions = completedSessions.length;

  const averageSessionMinutes =
    completedSessions.length > 0
      ? Math.round(totalMinutes / completedSessions.length)
      : 0;

  const [top] = await PlaySession.aggregate([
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
  ]);
  // The game itself is in Postgres. The most played game only counts while it is still in the library (as the join did).
  const topGame = top ? (await gamesByIds(String(userId), [top._id])).get(String(top._id)) : undefined;
  const mostPlayed = top && topGame ? [{ ...top, game: topGame }] : [];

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

  const game = await findGameRow(String(userId), gameId);
  const totalMinutes = totalPlayedMinutes(game, sessions);

  return {
    totalHours: Number((totalMinutes / 60).toFixed(1)),
    lastPlayed: lastPlayedAt(game, sessions),
  };
};

/** "2023-12-25", "2023-12" or "2023": how exactly the user remembers when. */
export function parseWhen(when: unknown, now = new Date()): { startedAt: Date; precision: "day" | "month" | "year" } | null {
  if (typeof when !== "string") return null;
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(when.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = m[2] ? Number(m[2]) : undefined;
  const day = m[3] ? Number(m[3]) : undefined;
  if (year < 1990 || year > now.getFullYear()) return null;
  if (month !== undefined && (month < 1 || month > 12)) return null;
  if (year === now.getFullYear() && month !== undefined && month > now.getMonth() + 1) return null;
  if (day !== undefined) {
    const at = new Date(year, month! - 1, day, 12, 0, 0);
    if (at.getMonth() !== month! - 1) return null; // 31 February
    if (at.getTime() > now.getTime()) return null;
    return { startedAt: at, precision: "day" };
  }
  // A month is placed mid-month and a year mid-year; the precision says not to trust the day.
  if (month !== undefined) return { startedAt: new Date(year, month - 1, 15, 12, 0, 0), precision: "month" };
  return { startedAt: new Date(year, 6, 1, 12, 0, 0), precision: "year" };
}

/** Time played before RoninArc, put on the day, month or year the user remembers. */
const addPastPlay = async (userId: Types.ObjectId, gameId: string, minutes: number, when: { startedAt: Date; precision: "day" | "month" | "year" }) =>
  PlaySession.create({ userId, gameId, startedAt: when.startedAt, endedAt: when.startedAt, durationMinutes: minutes, manual: true, precision: when.precision });

const listPastPlay = async (userId: Types.ObjectId, gameId: string) =>
  PlaySession.find({ userId, gameId, manual: true }).sort({ startedAt: -1 });

const deletePastPlay = async (userId: Types.ObjectId, gameId: string, sessionId: string) =>
  PlaySession.findOneAndDelete({ _id: sessionId, userId, gameId, manual: true });

export default {
  addPastPlay,
  listPastPlay,
  deletePastPlay,
  startSession,

  endSession,

  getRecentSessions,

  getUserPlaytimeStats,

  getGamePlaytime,

};
