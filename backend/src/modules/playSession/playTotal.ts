/**
 * Hours played on a game, counting time from before RoninArc:
 * - `priorMinutes` is what you typed in as already played, on top of the sessions RoninArc recorded.
 * - A store's own total (Steam, Epic) already includes sessions up to when it was read, so only later
 *   ones are added.
 * The larger of the two wins, so nothing is ever counted twice.
 */
type SessionLike = { startedAt: Date; durationMinutes?: number | null; manual?: boolean | null; precision?: string | null };

/** A session that happened on a known day: RoninArc's own, or a typed-in one dated to the day. */
export const isExact = (s: Pick<SessionLike, "precision">) => !s.precision || s.precision === "day";

export function totalPlayedMinutes(
  game: any,
  sessions: ReadonlyArray<SessionLike>,
): number {
  const recorded = sessions.reduce((sum, s) => sum + (s.durationMinutes || 0), 0);
  const byHand = recorded + (game?.priorMinutes || 0);
  const fromStores = Object.values<any>(game?.providers ?? {}).map((store) => {
    if (!store?.playtimeMinutes) return 0;
    const readAt = store.playtimeSyncedAt ? new Date(store.playtimeSyncedAt).getTime() : 0;
    // Typed-in entries are from the past: they are never "after" the store's count.
    const since = sessions.reduce((sum, s) => (!s.manual && new Date(s.startedAt).getTime() > readAt ? sum + (s.durationMinutes || 0) : sum), 0);
    return store.playtimeMinutes + since;
  });
  return Math.max(byHand, ...fromStores);
}

/** When the game was last played: the latest of RoninArc's own sessions and what a store reports (Steam). */
export function lastPlayedAt(
  game: any,
  sessions: ReadonlyArray<{ startedAt: Date; precision?: string | null }>,
): Date | null {
  // "Sometime in 2023" says nothing about the day, so it can't be when it was last played.
  const times = sessions.filter(isExact).map((s) => new Date(s.startedAt).getTime());
  if (game?.lastPlayedAt) times.push(new Date(game.lastPlayedAt).getTime());
  for (const store of Object.values<any>(game?.providers ?? {})) {
    if (store?.lastPlayedAt) times.push(new Date(store.lastPlayedAt).getTime());
  }
  const valid = times.filter((t) => Number.isFinite(t));
  return valid.length ? new Date(Math.max(...valid)) : null;
}

/** A game with hours on it is not "No status": under an hour is a launch-and-quit, so it stays as it is. */
const MIN_MINUTES_TO_COUNT_AS_STARTED = 60;
const RECENT_DAYS = 30;

/**
 * The status a game with no status should get from its hours: Playing if played in the last month (or
 * the date is unknown, like hours typed in by hand), Paused if it was left alone longer than that.
 * Returns null when the game should stay as it is.
 */
export function statusFromHours(
  game: { progressStatus?: string },
  minutes: number,
  lastPlayed: Date | null,
  now = new Date(),
): "playing" | "paused" | null {
  if (game.progressStatus && game.progressStatus !== "none") return null;
  if (minutes < MIN_MINUTES_TO_COUNT_AS_STARTED) return null;
  if (!lastPlayed) return "playing";
  return now.getTime() - lastPlayed.getTime() <= RECENT_DAYS * 86_400_000 ? "playing" : "paused";
}
