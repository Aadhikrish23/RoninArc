/**
 * Hours played on a game, counting time from before RoninArc:
 * - `priorMinutes` is what you typed in as already played, on top of the sessions RoninArc recorded.
 * - A store's own total (Steam, Epic) already includes sessions up to when it was read, so only later
 *   ones are added.
 * The larger of the two wins, so nothing is ever counted twice.
 */
export function totalPlayedMinutes(
  game: any,
  sessions: ReadonlyArray<{ startedAt: Date; durationMinutes?: number | null }>,
): number {
  const recorded = sessions.reduce((sum, s) => sum + (s.durationMinutes || 0), 0);
  const byHand = recorded + (game?.priorMinutes || 0);
  const fromStores = Object.values<any>(game?.providers ?? {}).map((store) => {
    if (!store?.playtimeMinutes) return 0;
    const readAt = store.playtimeSyncedAt ? new Date(store.playtimeSyncedAt).getTime() : 0;
    const since = sessions.reduce((sum, s) => (new Date(s.startedAt).getTime() > readAt ? sum + (s.durationMinutes || 0) : sum), 0);
    return store.playtimeMinutes + since;
  });
  return Math.max(byHand, ...fromStores);
}
