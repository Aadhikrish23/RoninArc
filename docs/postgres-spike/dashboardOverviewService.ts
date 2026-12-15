import { isExact, lastPlayedAt, totalPlayedMinutes } from "./playTotal.ts";
import { prisma, withId } from "./db.ts";
import { isBacklog, lastTouched } from "./backlog.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const STATUSES = ["none", "plan", "playing", "paused", "completed", "dropped"] as const;

/** Just what a dashboard row needs to show and link to a game. */
export interface GameSummary {
  _id: string;
  title: string;
  imageURL: string | null;
  igdbId: number | null;
  progressStatus: string;
}

export interface DashboardOverview {
  continuePlaying: { game: GameSummary; lastPlayed: string | null; minutesPlayed: number }[];
  playtime: {
    last7DaysMinutes: number;
    last30DaysMinutes: number;
    totalMinutes: number;
    sessionsLast7Days: number;
    /** Oldest first, always 7 entries ending today (local server date). */
    daily: { date: string; minutes: number }[];
    mostPlayed: { game: GameSummary; minutesPlayed: number }[];
    /** Every day something was played, oldest first, longest played first within a day. */
    history: { date: string; games: { game: GameSummary; minutes: number }[] }[];
    minutesByGame: Record<string, number>;
    /**
     * Time the user dated only to a month ("2023-12") or a year ("2023"): it counts for that period, but is
     * on no particular day.
     */
    loose: { period: string; precision: "month" | "year"; games: { game: GameSummary; minutes: number }[] }[];
    /** Hours with no dates at all (a store's counter, or typed in without a date), most first. */
    undated: { game: GameSummary; minutes: number }[];
  };
  /**
   * The backlog is what's waiting for you: Plan to Play, Paused, and Playing
   * games untouched for a month. Games with no status are never backlog; they
   * are only counted (`unsortedCount`).
   */
  backlog: {
    /** Plan to Play + Paused + Playing but untouched for 30 days. */
    size: number;
    byStatus: Record<(typeof STATUSES)[number], number>;
    completedThisYear: number;
    /** Library games with no status at all. */
    unsortedCount: number;
    /** Planned games with no play session yet. */
    untouchedCount: number;
    /** Those games, the ones planned longest ago first. */
    untouched: { game: GameSummary; plannedAt: string }[];
    /**
     * What to play next, at most 8: Paused games first (you're closest to finishing those), then ones left on
     * Playing for over a month, then Plan to Play, the ones planned longest ago first.
     */
    upNext: { game: GameSummary; reason: "paused" | "stale" | "planned"; minutesPlayed: number; since: string }[];
  };
  recentActivity: { _id: string; type: string; message: string; createdAt: string; game: GameSummary | null }[];
}

// Queries here use .lean(), which skips the model's `imageURL` virtual, so
// resolve the selected artwork the same way the virtual does.
const coverOf = (g: any): string | null => g.imageURL || g.artwork?.sources?.[g.artwork?.selectedSource] || null;

const summarize = (g: any): GameSummary => ({
  _id: String(g._id),
  title: g.title,
  imageURL: coverOf(g),
  igdbId: g.igdbId ?? null,
  progressStatus: g.progressStatus || "none",
});

const dayKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const getOverview = async (userId: string, now = new Date()): Promise<DashboardOverview> => {
  const yearStart = new Date(now.getFullYear(), 0, 1);

  const [gameRows, sessionRows, completions, recentRows, planned] = await Promise.all([
    prisma.game.findMany({ where: { userId } }),
    prisma.playSession.findMany({ where: { userId } }),
    prisma.activity.findMany({ where: { userId, type: "STATUS_CHANGED", message: { endsWith: " marked as completed", mode: "insensitive" }, createdAt: { gte: yearStart } }, select: { gameId: true } }),
    prisma.activity.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 10 }),
    // When each game was last set to Plan to Play (newest first, so the first hit per game wins).
    prisma.activity.findMany({ where: { userId, type: "STATUS_CHANGED", OR: [{ message: { endsWith: " marked as plan", mode: "insensitive" } }, { message: { endsWith: " marked as plan to play", mode: "insensitive" } }] }, orderBy: { createdAt: "desc" }, select: { gameId: true, createdAt: true } }),
  ]);
  // Same shapes the Mongo version works with: `_id`, and a game attached to each activity when it is the user's own.
  const games = gameRows.map(withId);
  const sessions = sessionRows.map(withId);
  const byId = new Map(games.map((g: any) => [g._id, g]));
  const activities = recentRows.map((a) => ({ ...withId(a), gameId: a.gameId ? byId.get(a.gameId) ?? null : null }));

  // Per-game playtime and last session, from play sessions.
  const perGame = new Map<string, { minutes: number; lastPlayed: Date | null }>();
  for (const s of sessions) {
    const key = String(s.gameId);
    const entry = perGame.get(key) ?? { minutes: 0, lastPlayed: null };
    entry.minutes += s.durationMinutes || 0;
    if (isExact(s) && (!entry.lastPlayed || s.startedAt > entry.lastPlayed)) entry.lastPlayed = s.startedAt;
    perGame.set(key, entry);
  }
  const gamesById = new Map(games.map((g) => [String(g._id), g]));

  // Each game's total also counts time from before RoninArc (Steam's counter, or typed in).
  const sessionsByGame = new Map<string, typeof sessions>();
  for (const s of sessions) sessionsByGame.set(String(s.gameId), [...(sessionsByGame.get(String(s.gameId)) ?? []), s]);
  for (const [id, g] of gamesById) {
    const minutes = totalPlayedMinutes(g, sessionsByGame.get(id) ?? []);
    const lastPlayed = lastPlayedAt(g, sessionsByGame.get(id) ?? []);
    if (!minutes && !lastPlayed) continue;
    perGame.set(id, { minutes, lastPlayed });
  }

  const continuePlaying = games
    .filter((g) => g.progressStatus === "playing" || g.progressStatus === "paused")
    .map((g) => {
      const stats = perGame.get(String(g._id));
      return { game: summarize(g), lastPlayed: stats?.lastPlayed ?? null, minutesPlayed: stats?.minutes ?? 0 };
    })
    // Games you're playing come before paused ones; most recently played first within each.
    .sort(
      (a, b) =>
        Number(a.game.progressStatus === "paused") - Number(b.game.progressStatus === "paused") ||
        (b.lastPlayed?.getTime() ?? 0) - (a.lastPlayed?.getTime() ?? 0),
    )
    .slice(0, 6)
    .map((row) => ({ ...row, lastPlayed: row.lastPlayed ? row.lastPlayed.toISOString() : null }));

  // Playtime windows.
  const weekAgo = new Date(now.getTime() - 7 * DAY_MS);
  const monthAgo = new Date(now.getTime() - 30 * DAY_MS);
  const daily = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (6 - i));
    return { date: dayKey(d), minutes: 0 };
  });
  const dailyIndex = new Map(daily.map((d, i) => [d.date, i]));
  let last7DaysMinutes = 0;
  let last30DaysMinutes = 0;
  let sessionsLast7Days = 0;
  let totalMinutes = 0;
  for (const s of sessions) {
    const minutes = s.durationMinutes || 0;
    if (!gamesById.has(String(s.gameId))) totalMinutes += minutes; // a removed game: only its sessions are known
    if (!isExact(s)) continue; // "sometime in 2023" belongs to no recent window or day
    if (s.startedAt >= monthAgo) last30DaysMinutes += minutes;
    if (s.startedAt >= weekAgo) {
      last7DaysMinutes += minutes;
      sessionsLast7Days += 1;
    }
    const idx = dailyIndex.get(dayKey(s.startedAt));
    if (idx !== undefined) daily[idx].minutes += minutes;
  }
  for (const [id, v] of perGame) if (gamesById.has(id)) totalMinutes += v.minutes;
  const mostPlayed = [...perGame.entries()]
    .filter(([id, v]) => v.minutes > 0 && gamesById.has(id))
    .sort((a, b) => b[1].minutes - a[1].minutes)
    .slice(0, 5)
    .map(([id, v]) => ({ game: summarize(gamesById.get(id)), minutesPlayed: v.minutes }));

  // What was played on which day.
  const byDay = new Map<string, Map<string, number>>();
  for (const s of sessions) {
    const id = String(s.gameId);
    if (!s.durationMinutes || !gamesById.has(id) || !isExact(s)) continue;
    const date = dayKey(s.startedAt);
    const day = byDay.get(date) ?? new Map<string, number>();
    day.set(id, (day.get(id) ?? 0) + s.durationMinutes);
    byDay.set(date, day);
  }
  const history = [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, day]) => ({
      date,
      games: [...day.entries()].sort((a, b) => b[1] - a[1]).map(([id, minutes]) => ({ game: summarize(gamesById.get(id)), minutes })),
    }));

  // Time dated only to a month or a year.
  const looseBy = new Map<string, { precision: "month" | "year"; games: Map<string, number> }>();
  for (const s of sessions) {
    const id = String(s.gameId);
    if (isExact(s) || !s.durationMinutes || !gamesById.has(id)) continue;
    const precision = s.precision === "month" ? "month" : "year";
    const period = precision === "month" ? dayKey(s.startedAt).slice(0, 7) : String(s.startedAt.getFullYear());
    const entry = looseBy.get(period) ?? { precision, games: new Map<string, number>() };
    entry.games.set(id, (entry.games.get(id) ?? 0) + s.durationMinutes);
    looseBy.set(period, entry);
  }
  const loose = [...looseBy.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([period, { precision, games: byGame }]) => ({
      period,
      precision,
      games: [...byGame.entries()].sort((a, b) => b[1] - a[1]).map(([id, minutes]) => ({ game: summarize(gamesById.get(id)), minutes })),
    }));

  // Hours with no date: a game's total less every session that has one.
  const recordedBy = new Map<string, number>();
  for (const s of sessions) recordedBy.set(String(s.gameId), (recordedBy.get(String(s.gameId)) ?? 0) + (s.durationMinutes || 0));
  const undated = [...perGame.entries()]
    .filter(([id]) => gamesById.has(id))
    .map(([id, v]) => ({ id, minutes: Math.round(v.minutes - (recordedBy.get(id) ?? 0)) }))
    .filter((x) => x.minutes >= 1)
    .sort((a, b) => b.minutes - a.minutes)
    .slice(0, 50)
    .map(({ id, minutes }) => ({ game: summarize(gamesById.get(id)), minutes }));

  // Backlog.
  const touched = await lastTouched(userId);
  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0])) as DashboardOverview["backlog"]["byStatus"];
  for (const g of games) {
    const status = (STATUSES as readonly string[]).includes(g.progressStatus) ? g.progressStatus : "none";
    byStatus[status as keyof typeof byStatus] += 1;
  }
  const completedIds = new Set(
    completions
      .map((a) => (a.gameId ? String(a.gameId) : null))
      .filter((id): id is string => !!id && gamesById.get(id)?.progressStatus === "completed"),
  );
  // Games added straight as planned have no status-change activity; their add date stands in.
  const plannedAtById = new Map<string, Date>();
  for (const a of planned) {
    const id = a.gameId ? String(a.gameId) : null;
    if (id && !plannedAtById.has(id)) plannedAtById.set(id, new Date(a.createdAt));
  }
  const plannedAt = (g: any) => plannedAtById.get(String(g._id)) ?? new Date(g.createdAt);
  const untouchedAll = games
    .filter((g) => g.progressStatus === "plan" && !perGame.has(String(g._id)))
    .sort((a, b) => plannedAt(a).getTime() - plannedAt(b).getTime());

  const sinceOf = (g: any, fallback: Date) => perGame.get(String(g._id))?.lastPlayed ?? touched.get(String(g._id)) ?? fallback;
  const upNextRows = games
    .filter((g) => isBacklog(g, touched, now))
    .map((g) => {
      const reason = g.progressStatus === "paused" ? ("paused" as const) : g.progressStatus === "plan" ? ("planned" as const) : ("stale" as const);
      const since = reason === "planned" ? plannedAt(g) : new Date(sinceOf(g, new Date(g.createdAt)));
      return { g, reason, since };
    })
    .sort((a, b) => {
      const order = { paused: 0, stale: 1, planned: 2 };
      // Paused and stale: the one touched most recently first. Planned: the one waiting longest first.
      return order[a.reason] - order[b.reason] || (a.reason === "planned" ? a.since.getTime() - b.since.getTime() : b.since.getTime() - a.since.getTime());
    })
    .slice(0, 8)
    .map(({ g, reason, since }) => ({ game: summarize(g), reason, minutesPlayed: perGame.get(String(g._id))?.minutes ?? 0, since: since.toISOString() }));

  const recentActivity = activities.map((a: any) => ({
    _id: String(a._id),
    type: a.type,
    message: a.message,
    createdAt: new Date(a.createdAt).toISOString(),
    game: a.gameId && typeof a.gameId === "object" && a.gameId.title ? summarize(a.gameId) : null,
  }));

  return {
    continuePlaying,
    playtime: {
      last7DaysMinutes, last30DaysMinutes, totalMinutes, sessionsLast7Days, daily, mostPlayed, history, loose, undated,
      minutesByGame: Object.fromEntries([...perGame.entries()].filter(([id, v]) => v.minutes > 0 && gamesById.has(id)).map(([id, v]) => [id, v.minutes])),
    },
    backlog: {
      size: games.filter((g) => isBacklog(g, touched, now)).length,
      byStatus,
      completedThisYear: completedIds.size,
      unsortedCount: byStatus.none,
      untouchedCount: untouchedAll.length,
      untouched: untouchedAll.slice(0, 5).map((g) => ({ game: summarize(g), plannedAt: plannedAt(g).toISOString() })),
      upNext: upNextRows,
    },
    recentActivity,
  };
};

export default { getOverview };
