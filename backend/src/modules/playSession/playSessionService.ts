import { db } from "../../db/client";
import { isId, isUserId, newId } from "../../db/ids";
import { touch } from "../../db/touch";
import { workspaceIdFor } from "../../db/workspace";
import { findGameRow, gamesByIds, withGame } from "../library/gameStore";
import { lastPlayedAt, totalPlayedMinutes } from "./playTotal";
import { gameSessionRows, sessionJson, userSessionRows } from "./playSessionStore";

/** Open sessions older than this are treated as abandoned rather than resumed. */
const ABANDONED_SESSION_MS = 12 * 60 * 60 * 1000;

/** The newest session of this game that was never ended. */
const openSession = (userId: string, gameId: string) =>
  db().playSession.findFirst({ where: { userId, gameId, endedAt: null }, orderBy: [{ startedAt: "desc" }, { id: "desc" }] });

const startSession = async (userId: string, gameId: string) => {
  const existingSession = await openSession(userId, gameId);

  if (existingSession) {
    // A session nobody ended (the game exit was never reported) must not be
    // resumed days later, or the next real launch inherits all that time.
    const ageMs = Date.now() - existingSession.startedAt.getTime();
    if (ageMs < ABANDONED_SESSION_MS) {
      return sessionJson(existingSession);
    }
    await db().playSession.update({ where: { id: existingSession.id }, data: touch({ endedAt: new Date(), durationMinutes: 0 }) });
  }

  const now = new Date();
  const created = await db().playSession.create({
    data: touch({ id: newId(), userId, workspaceId: await workspaceIdFor(userId), gameId, startedAt: now, createdAt: now }),
  });
  return sessionJson(created);
};

/**
 * `lastSeen`: when the desktop app last saw the game running. A check only notices a closed game a
 * few seconds later, so ending at "now" adds time that wasn't played. Kept between start and now.
 */
const endSession = async (userId: string, gameId: string, lastSeen?: Date) => {
  const session = await openSession(userId, gameId);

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

  const ended = await db().playSession.update({ where: { id: session.id }, data: touch({ endedAt, durationMinutes }) });

  return sessionJson(ended);
};

const getRecentSessions = async (userId: string, limit = 10) => {
  const sessions = await db().playSession.findMany({
    where: { userId, manual: false },
    orderBy: [{ startedAt: "desc" }, { id: "desc" }],
    take: limit,
  });
  // What populate({ path: "gameId" }) did: the game itself, from the games table.
  return withGame(userId, sessions.map(sessionJson));
};

const getUserPlaytimeStats = async (userId: string) => {
  const sessions = await userSessionRows(userId);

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

  // The game with the most minutes (the first one reached wins a tie).
  const byGame = new Map<string, number>();
  for (const session of sessions) byGame.set(session.gameId, (byGame.get(session.gameId) ?? 0) + session.durationMinutes);
  let top: { gameId: string; totalMinutes: number } | undefined;
  for (const [gameId, minutes] of byGame) if (!top || minutes > top.totalMinutes) top = { gameId, totalMinutes: minutes };
  // The most played game only counts while it is still in the library (as the join did).
  const topGame = top ? (await gamesByIds(userId, [top.gameId])).get(top.gameId) : undefined;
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

const getGamePlaytime = async (userId: string, gameId: string) => {
  const sessions = await gameSessionRows(userId, gameId);

  const game = await findGameRow(userId, gameId);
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
const addPastPlay = async (userId: string, gameId: string, minutes: number, when: { startedAt: Date; precision: "day" | "month" | "year" }) => {
  const created = await db().playSession.create({
    data: touch({
      id: newId(),
      userId,
      workspaceId: await workspaceIdFor(userId),
      gameId,
      startedAt: when.startedAt,
      endedAt: when.startedAt,
      durationMinutes: minutes,
      manual: true,
      precision: when.precision,
      createdAt: new Date(),
    }),
  });
  return sessionJson(created);
};

const listPastPlay = async (userId: string, gameId: string) => {
  if (!isUserId(userId) || !isId(gameId)) return [];
  const rows = await db().playSession.findMany({ where: { userId, gameId, manual: true }, orderBy: [{ startedAt: "desc" }, { id: "desc" }] });
  return rows.map(sessionJson);
};

/** True when the entry was there and is gone (its deletion is recorded for sync). */
const deletePastPlay = async (userId: string, gameId: string, sessionId: string) => {
  if (!isUserId(userId) || !isId(gameId) || !isId(sessionId)) return false;
  const { count } = await db().playSession.deleteMany({ where: { id: sessionId, userId, gameId, manual: true } });
  return count > 0;
};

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
