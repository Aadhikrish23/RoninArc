import { Types } from "mongoose";
import Activity from "../activity/ActivityModel";
import PlaySession from "../playSession/PlaySessionModel";
import { isExact } from "../playSession/playTotal";

/** A game you're "playing" but haven't touched for this long is backlog again. */
export const STALE_AFTER_DAYS = 30;

/** When each game was last played, or last set to Playing. */
export async function lastTouched(userId: string): Promise<Map<string, Date>> {
  const uid = new Types.ObjectId(userId);
  const [sessions, marked] = await Promise.all([
    PlaySession.find({ userId: uid }).select("gameId startedAt precision").lean(),
    Activity.find({ userId: uid, type: "STATUS_CHANGED", message: / marked as playing$/i }).select("gameId createdAt").lean(),
  ]);
  const latest = new Map<string, Date>();
  const note = (id: unknown, at: Date) => {
    const key = String(id);
    if (!latest.has(key) || at > latest.get(key)!) latest.set(key, at);
  };
  for (const s of sessions as any[]) if (isExact(s)) note(s.gameId, s.startedAt);
  for (const a of marked as any[]) note(a.gameId, a.createdAt);
  return latest;
}

export function isStale(game: any, touched: Map<string, Date>, now = new Date()): boolean {
  if (game.progressStatus !== "playing") return false;
  const at = touched.get(String(game._id)) ?? game.createdAt;
  return !!at && now.getTime() - new Date(at).getTime() > STALE_AFTER_DAYS * 24 * 60 * 60 * 1000;
}

/** Backlog: planned, paused, or "playing" but left alone. A game with no status never is. */
export function isBacklog(game: any, touched: Map<string, Date>, now = new Date()): boolean {
  return game.progressStatus === "plan" || game.progressStatus === "paused" || isStale(game, touched, now);
}
