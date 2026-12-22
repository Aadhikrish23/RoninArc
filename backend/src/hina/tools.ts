import { db } from "../db/client";
import { isId } from "../db/ids";
import { runInWorkspace } from "../db/workspace";
import { matchLibraryTitle } from "../modules/ai/domains/games/context/matchLibraryTitle";
import { closestTitle } from "../modules/ai/domains/games/conversation/TargetGrounding";
import { isBacklog, lastTouched } from "../modules/library/backlog";
import { recentActivityRows } from "../modules/activity/activityStore";
import { addGameToCollections, removeGameFromAllCollections } from "../modules/collection/collectionStore";
import igdbService from "../modules/igdb/igdbService";
import { rankByTitle } from "../modules/igdb/titleMatch";
import { findGameRow, gamesByIds, updateGameRow, userGameRows, type GameRow } from "../modules/library/gameStore";
import libraryServices from "../modules/library/libraryServices";
import playSessionService, { parseWhen } from "../modules/playSession/playSessionService";
import { normalizeTitle } from "../modules/providers/shared/matcher/matcher";
import { clearNotInterested } from "../modules/recommendation/feedbackStore";
import recommendationService from "../modules/recommendation/recommendationService";
import { ProblemError, type ModuleContext, type ReadTool, type ToolImplementation, type WriteTool } from "./contract";
import { asProblem } from "./problems";

const LABELS: Record<string, string> = { none: "No Status", plan: "Plan to Play", playing: "Playing", paused: "Paused", completed: "Completed", dropped: "Dropped" };
/** A name is taken as a catalog game only when it is nearly that game's own title. */
const CONFIDENT_SCORE = 85;

const conflict = (code: string, detail: string) => new ProblemError(409, code, detail);
const changedSince = () => conflict("changed_since", "This has changed since, so undoing could overwrite the newer change. Nothing was undone.");

/** The one library game a phrase means: an id, its title, or a close spelling of it. */
async function findGame(userId: string, said: string): Promise<GameRow> {
  if (isId(said)) {
    const byId = await findGameRow(userId, said);
    if (byId) return byId;
  }
  const library = await userGameRows(userId);
  let matches = matchLibraryTitle(library, said);
  if (matches.length === 0) {
    const close = closestTitle(said, library.map((g) => g.title));
    matches = close ? library.filter((g) => g.title === close) : [];
  }
  if (matches.length === 0) throw new ProblemError(404, "game_not_found", `"${said}" is not in your library.`);
  if (matches.length > 1) {
    const list = matches.slice(0, 8).map((g) => `${g.title} (${g.id})`).join(", ");
    throw conflict("ambiguous_game", `"${said}" could be more than one game: ${list}. Say which one.`);
  }
  return matches[0];
}

/** JSON back to a row: the `...At` columns are dates again. */
const revive = <T>(row: Record<string, unknown>): T =>
  Object.fromEntries(Object.entries(row).map(([key, v]) => [key, key.endsWith("At") && typeof v === "string" ? new Date(v) : v])) as T;

/** Where a game starts from, by the same rule as the Launch button: the person's own path, else an installed store's program. */
export const hasLaunchLocation = (game: Pick<GameRow, "exePath" | "providers">): boolean =>
  Boolean(game.exePath) ||
  Object.values((game.providers ?? {}) as Record<string, { installed?: boolean; executable?: string } | null>).some((p) => p?.installed === true && Boolean(p.executable));

export function createTools(ctx: Pick<ModuleContext, "clock" | "desktop">): Record<string, ToolImplementation> {
  /** Runs one tool step in the caller's workspace, with the services' errors turned into the host's. */
  const inWorkspace = async <T>(workspaceId: string, run: () => Promise<T>): Promise<T> => {
    try {
      return await runInWorkspace(workspaceId, run);
    } catch (error) {
      throw asProblem(error);
    }
  };

  const read = (run: (userId: string, input: any) => ReturnType<ReadTool["run"]>): ReadTool => ({
    effect: "read",
    run: ({ auth, input }) => inWorkspace(auth.workspaceId, () => run(auth.userId, input)),
  });

  /** A write whose proposal left nothing `prepared` changes nothing when confirmed. */
  const write = <P, U>(steps: {
    propose(userId: string, input: any): Promise<{ description: string; prepared?: P }>;
    confirm(userId: string, prepared: P): Promise<{ result: object; token: U }>;
    undo(userId: string, token: U): Promise<void>;
  }): WriteTool => ({
    effect: "write",
    propose: ({ auth, input }) => inWorkspace(auth.workspaceId, () => steps.propose(auth.userId, input)),
    confirm: ({ auth, prepared }) =>
      inWorkspace(auth.workspaceId, async () => {
        if (!prepared) return { result: { changed: false } };
        const { result, token } = await steps.confirm(auth.userId, prepared as P);
        return { result: { changed: true, ...result }, undoToken: JSON.stringify(token) };
      }),
    undo: ({ auth, undoToken }) => inWorkspace(auth.workspaceId, () => steps.undo(auth.userId, JSON.parse(undoToken) as U)),
  });

  const searchGames = read(async (userId, { query, limit = 8 }) => {
    const library = await userGameRows(userId);
    const wanted = normalizeTitle(query);
    const named = new Set(matchLibraryTitle(library, query).map((g) => g.id));
    const owned = library.filter((g) => named.has(g.id) || (wanted !== "" && normalizeTitle(g.title).includes(wanted)));
    let catalog: { igdbId: number; title: string; genres: string[]; inLibrary: boolean }[] = [];
    let catalogAvailable = true;
    try {
      const have = new Set(library.map((g) => g.igdbId));
      catalog = (await igdbService.searchGames(query)).slice(0, limit).map((g: any) => ({ igdbId: g.id, title: g.name, genres: g.genres ?? [], inLibrary: have.has(g.id) }));
    } catch {
      catalogAvailable = false;
    }
    return {
      data: { library: owned.slice(0, limit).map((g) => ({ gameId: g.id, title: g.title, status: g.progressStatus })), catalog, catalogAvailable },
      untrusted: ["library[].title", "catalog[].title", "catalog[].genres"],
    };
  });

  const listGames = read(async (userId, { status, limit = 20, offset = 0 }) => {
    const library = await userGameRows(userId);
    // "backlog" is the app's own idea of it (planned, paused, or playing but left alone), not a stored status.
    const touched = status === "backlog" ? await lastTouched(userId) : new Map<string, Date>();
    const now = ctx.clock();
    const matching = library
      .filter((g) => (status === undefined ? true : status === "backlog" ? isBacklog({ ...g, _id: g.id }, touched, now) : g.progressStatus === status))
      .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
    const page = matching.slice(offset, offset + limit);
    return {
      data: {
        total: matching.length,
        libraryTotal: library.length,
        offset,
        hasMore: offset + page.length < matching.length,
        games: page.map((g) => ({ gameId: g.id, title: g.title, status: g.progressStatus })),
      },
      untrusted: ["games[].title"],
    };
  });

  const recentActivity = read(async (userId, { limit = 10 }) => {
    const rows = await recentActivityRows(userId, limit);
    const games = await gamesByIds(userId, rows.map((r) => r.gameId));
    return {
      data: {
        activity: rows.map((r) => ({ title: (r.gameId ? games.get(r.gameId)?.title : undefined) ?? null, kind: r.type, at: r.createdAt.toISOString(), message: r.message })),
      },
      untrusted: ["activity[].title", "activity[].message"],
    };
  });

  const suggestNext = read(async (userId, { query, limit = 3 }) => {
    const found = await recommendationService.getRecommendations(userId, { type: "backlog", limit, query });
    return {
      data: { picks: found.backlog.map((p) => ({ gameId: p.gameId, title: p.title, status: p.status ?? "none", reason: p.reasons.join(". ") })) },
      untrusted: ["picks[].title", "picks[].reason"],
    };
  });

  interface Addition {
    title: string;
    igdbId?: number;
    tags: string[];
    imageURL?: string;
    status: string;
  }
  const addGame = write<Addition, { gameId: string; status: string }>({
    async propose(userId, { title, igdbId, status = "plan" }) {
      let match: { id: number; name: string; genres?: string[]; imageURL?: string } | undefined;
      try {
        const results: any[] = await igdbService.searchGames(title);
        const best = rankByTitle(title, results)[0];
        match = igdbId !== undefined ? results.find((r) => r.id === igdbId) : best && best.score >= CONFIDENT_SCORE ? (best.item as any) : undefined;
      } catch {
        match = undefined; // the game database is away: the description says it will be the person's own entry
      }
      const addition: Addition = { title: match?.name ?? String(title).trim(), igdbId: match?.id ?? igdbId, tags: match?.genres ?? [], imageURL: match?.imageURL, status };
      if (!addition.title) throw new ProblemError(400, "invalid_input", "A title is required.");
      const wanted = normalizeTitle(addition.title);
      const twin = (await userGameRows(userId)).find((g) => (addition.igdbId !== undefined && g.igdbId === addition.igdbId) || (wanted !== "" && normalizeTitle(g.title) === wanted));
      if (twin) return { description: `${twin.title} is already in your library. Nothing will change.` };
      const custom = addition.igdbId === undefined ? " as your own entry (no match in the game database)" : "";
      return { description: `Add ${addition.title} to your library${custom} as ${LABELS[status]}.`, prepared: addition };
    },
    async confirm(userId, addition) {
      const added: any = await libraryServices.addGameToLibrary(userId, {
        title: addition.title,
        igdbId: addition.igdbId,
        custom: addition.igdbId === undefined,
        tags: addition.tags,
        imageURL: addition.imageURL,
        progressStatus: addition.status,
      });
      return { result: { gameId: added.id, title: added.title, status: addition.status }, token: { gameId: added.id, status: addition.status } };
    },
    async undo(userId, { gameId, status }) {
      const game = await findGameRow(userId, gameId);
      if (!game) return;
      const where = { userId, gameId };
      const used = (await db().note.count({ where })) + (await db().review.count({ where })) + (await db().playSession.count({ where }));
      if (used > 0 || game.progressStatus !== status) throw changedSince();
      // Not `deleteGame`: undoing an add must not mark the game "not interested" or leave a "removed" entry.
      await db().$transaction(async (tx) => {
        await tx.game.deleteMany({ where: { id: gameId, userId } });
        await removeGameFromAllCollections(userId, gameId, tx);
        await tx.activity.deleteMany({ where });
      });
    },
  });

  const setStatus = write<{ gameId: string; to: string }, { gameId: string; from: string; to: string; since: string }>({
    async propose(userId, { game, status }) {
      const found = await findGame(userId, game);
      if (found.progressStatus === status) return { description: `${found.title} is already ${LABELS[status]}. Nothing will change.` };
      return { description: `Change ${found.title} from ${LABELS[found.progressStatus] ?? found.progressStatus} to ${LABELS[status]}.`, prepared: { gameId: found.id, to: status } };
    },
    async confirm(userId, { gameId, to }) {
      const before = await findGame(userId, gameId);
      const since = new Date().toISOString();
      await libraryServices.updateGame(userId, gameId, { progressStatus: to });
      return { result: { gameId, title: before.title, status: to }, token: { gameId, from: before.progressStatus, to, since } };
    },
    async undo(userId, { gameId, from, to, since }) {
      const game = await findGameRow(userId, gameId);
      if (!game || game.progressStatus !== to) throw changedSince();
      await updateGameRow(userId, gameId, { progressStatus: from });
      // The "marked as" entry goes too: the dashboard dates planned games by these.
      await db().activity.deleteMany({ where: { userId, gameId, type: "STATUS_CHANGED", createdAt: { gte: new Date(since) } } });
    },
  });

  const logPlaytime = write<{ gameId: string; minutes: number; startedAt: string; precision: "day" | "month" | "year" }, { gameId: string; sessionId: string }>({
    async propose(userId, { game, minutes, when }) {
      const found = await findGame(userId, game);
      const now = ctx.clock();
      const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      const said: string = when ?? today;
      // `parseWhen` puts a day at noon, which is still ahead on a morning; today is "now".
      const parsed = said === today ? { startedAt: now, precision: "day" as const } : parseWhen(said, now);
      if (!parsed) throw new ProblemError(400, "invalid_input", "when must be a past day (2023-12-25), month (2023-12) or year (2023).");
      return {
        description: `Log ${minutes} minutes of play on ${found.title} for ${said}.`,
        prepared: { gameId: found.id, minutes, startedAt: parsed.startedAt.toISOString(), precision: parsed.precision },
      };
    },
    async confirm(userId, { gameId, minutes, startedAt, precision }) {
      const game = await findGame(userId, gameId);
      const session = await playSessionService.addPastPlay(userId, gameId, minutes, { startedAt: new Date(startedAt), precision });
      return { result: { gameId, title: game.title, minutes }, token: { gameId, sessionId: session._id } };
    },
    async undo(userId, { gameId, sessionId }) {
      await playSessionService.deletePastPlay(userId, gameId, sessionId);
    },
  });

  interface Removed {
    since: string;
    game: Record<string, unknown>;
    review: Record<string, unknown> | null;
    notes: Record<string, unknown>[];
    collectionIds: string[];
    wasDismissed: boolean;
  }
  const removeGame = write<{ gameId: string }, Removed>({
    async propose(userId, { game }) {
      const found = await findGame(userId, game);
      const where = { userId, gameId: found.id };
      const [notes, reviews, collections] = await Promise.all([
        db().note.count({ where }),
        db().review.count({ where }),
        db().collection.count({ where: { userId, gameIds: { has: found.id } } }),
      ]);
      return {
        description: `Remove ${found.title} from your library, deleting ${reviews} review(s) and ${notes} note(s) with it and taking it out of ${collections} collection(s). Play history is kept.`,
        prepared: { gameId: found.id },
      };
    },
    async confirm(userId, { gameId }) {
      const game = await findGame(userId, gameId);
      const where = { userId, gameId };
      const ids = [...(game.igdbId ? [{ igdbId: game.igdbId }] : []), ...(game.rawgId ? [{ rawgId: game.rawgId }] : [])];
      const removed: Removed = {
        since: new Date().toISOString(),
        game: game as unknown as Record<string, unknown>,
        review: (await db().review.findFirst({ where })) as Record<string, unknown> | null,
        notes: (await db().note.findMany({ where })) as unknown as Record<string, unknown>[],
        collectionIds: (await db().collection.findMany({ where: { userId, gameIds: { has: gameId } }, select: { id: true } })).map((c) => c.id),
        wasDismissed: ids.length > 0 && (await db().recommendationFeedback.count({ where: { userId, OR: ids } })) > 0,
      };
      await libraryServices.deleteGame(userId, gameId);
      return { result: { gameId, title: game.title }, token: removed };
    },
    async undo(userId, removed) {
      const game = revive<GameRow>(removed.game);
      if (await findGameRow(userId, game.id)) return;
      if (game.igdbId && (await db().game.count({ where: { userId, igdbId: game.igdbId } })) > 0) throw changedSince();
      await db().$transaction(async (tx) => {
        await tx.game.create({ data: game as never });
        if (removed.review) await tx.review.create({ data: revive(removed.review) });
        for (const note of removed.notes) await tx.note.create({ data: revive(note) });
      });
      await addGameToCollections(userId, removed.collectionIds, game.id);
      if (!removed.wasDismissed) await clearNotInterested(userId, { rawgId: game.rawgId, igdbId: game.igdbId });
      await db().activity.deleteMany({ where: { userId, type: "GAME_REMOVED", message: `Removed ${game.title} from library`, createdAt: { gte: new Date(removed.since) } } });
    },
  });

  /**
   * Starts the game on the person's PC. Hina starts RoninArc's own program with the game's id and RoninArc starts it the way its
   * Launch button does (the saved path and its checks, the question about an unfamiliar program, play tracking). Hina does not hear
   * back, so the result says RoninArc was asked, never that the game started. Without the desktop capability (a remote or
   * development Hina) there is nothing to ask.
   */
  const launchGame: WriteTool = {
    effect: "write",
    propose: ({ auth, input }) =>
      inWorkspace(auth.workspaceId, async () => {
        const desktop = ctx.desktop;
        if (!desktop) throw conflict("desktop_required", "Games can only be started from Hina on your own PC.");
        const found = await findGame(auth.userId, (input as { game: string }).game);
        if (!hasLaunchLocation(found)) throw conflict("no_location", `${found.title} has no location yet. Set its location in RoninArc first.`);
        if (!(await desktop.ready())) throw conflict("app_not_registered", "Open RoninArc once so Hina knows where it is, then ask again.");
        return { description: `Start ${found.title}`, prepared: { gameId: found.id, title: found.title } };
      }),
    confirm: ({ prepared }) =>
      (async () => {
        const desktop = ctx.desktop;
        if (!desktop) throw conflict("desktop_required", "Games can only be started from Hina on your own PC.");
        const { gameId, title } = prepared as { gameId: string; title: string };
        await desktop.open({ launch: gameId });
        return { result: { gameId, title, asked: true, note: `RoninArc was asked to start ${title}. Hina can't tell whether it did.` } };
      })().catch((error) => {
        throw asProblem(error);
      }),
  };

  return {
    "roninarc.list_games": listGames,
    "roninarc.search_games": searchGames,
    "roninarc.recent_activity": recentActivity,
    "roninarc.suggest_next": suggestNext,
    "roninarc.add_game": addGame,
    "roninarc.set_status": setStatus,
    "roninarc.log_playtime": logPlaytime,
    "roninarc.remove_game": removeGame,
    "roninarc.launch_game": launchGame,
  };
}
