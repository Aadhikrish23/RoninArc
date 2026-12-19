import { scopedKey } from "../../shared/workspaceContext";
import { db } from "../../db/client";
import { touch } from "../../db/touch";
import { findGameRow, gameJson, userGameRows, type GameRow } from "./gameStore";
import AppError from "../../shared/errors/AppError";
import igdbService, { type GameDetails, type NamedRow } from "../igdb/igdbService";
import { moduleLogger } from "../../shared/logging/logger";

/**
 * Fills in what a game's store doesn't give us (tags, ratings, length, art), a whole library at a
 * time. Imported games arrive with none of it, and recommendations and "which of my games are
 * co-op" have nothing to go on until this has run.
 */
const log = moduleLogger("enrichment");

/** A game IGDB couldn't match is tried again after this, as IGDB adds games all the time. */
const RETRY_FAILED_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

const norm = (title: string) =>
  String(title ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[®™©]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** "Styx: Shards of Darkness - Deluxe Edition" is the game "Styx: Shards of Darkness". */
const EDITION = /\s*[-:–—]?\s*\b(?:(?:game of the year|goty|deluxe|complete|definitive|enhanced|ultimate|gold|special|standard|digital|anniversary|final cut|director'?s cut|midnight)\s+(?:edition|story|cut)|complete story|remastered|the final cut)\s*$/i;
const withoutEdition = (title: string) => title.replace(/[®™©]/g, "").replace(EDITION, "").trim();

const named = (row: NamedRow, title: string) => norm(row.name) === norm(title) || row.alternativeNames.some((alt) => norm(alt) === norm(title));
/** Same-named games ("Doom" 1993 and 2016): the one more people know. Exact title beats alternative name. */
const best = (rows: NamedRow[], title: string) =>
  rows
    .filter((row) => named(row, title))
    .sort((a, b) => Number(norm(b.name) === norm(title)) - Number(norm(a.name) === norm(title)) || b.ratingCount - a.ratingCount)[0];

/**
 * Library games to IGDB ids, in as few calls as possible, and only on an exact name: a wrong match
 * would give a game someone else's tags and art. Order: Steam app id, exact name, alternative name,
 * then one search per leftover.
 */
async function matchGames(games: any[]): Promise<Map<string, number>> {
  const matched = new Map<string, number>();
  const known = (game: any) => matched.has(game.id);
  for (const game of games) if (game.igdbId) matched.set(game.id, game.igdbId);

  const steam = games.filter((g) => !known(g) && g.providers?.steam?.providerGameId);
  if (steam.length > 0) {
    const ids = await igdbService.idsForSteamApps(steam.map((g) => String(g.providers.steam.providerGameId)));
    for (const game of steam) {
      const id = ids.get(String(game.providers.steam.providerGameId));
      if (id) matched.set(game.id, id);
    }
  }

  const passes: { field: "name" | "alternative_names.name"; title: (g: any) => string }[] = [
    { field: "name", title: (g) => g.title },
    { field: "name", title: (g) => withoutEdition(g.title) },
    { field: "alternative_names.name", title: (g) => g.title },
  ];
  for (const pass of passes) {
    const left = games.filter((g) => !known(g));
    if (left.length === 0) break;
    const rows = await igdbService.gamesNamed([...new Set(left.map(pass.title))], pass.field);
    for (const game of left) {
      const hit = best(rows, pass.title(game));
      if (hit) matched.set(game.id, hit.id);
    }
  }

  for (const game of games.filter((g) => !known(g))) {
    const rows = await igdbService.searchNamed(withoutEdition(game.title));
    const hit = best(rows, game.title) ?? best(rows, withoutEdition(game.title));
    if (hit) matched.set(game.id, hit.id);
  }
  return matched;
}

/** Fills gaps only: what a store or the player gave a game stays. `game` is the row as it is right now. */
function fieldsFor(game: GameRow, details: GameDetails) {
  const state = { ...((game.metadataState as Record<string, unknown> | null) ?? {}) };
  delete state.lastError;
  const set: Record<string, unknown> = {
    igdbId: details.id,
    styleTags: details.tags,
    screenshots: details.screenshots,
    trailers: details.trailers,
    communityRating: details.rating,
    criticScore: details.criticScore,
    website: details.website,
    playtime: details.playtime ?? 0,
    publishers: details.publishers,
    series: details.series ?? [],
    metadataState: { ...state, status: "complete", lastSuccess: new Date().toISOString(), lastAttempt: new Date().toISOString() },
  };
  if (!game.developer) set.developers = details.developers;
  // Epic often gives a game's title as its description.
  if (!game.description || norm(game.description) === norm(game.title)) set.description = details.description;
  if (!game.tags?.length) set.tags = details.genres;
  if (details.imageURL) {
    const artwork = (game.artwork ?? {}) as { selectedSource?: string; sources?: Record<string, string> };
    const sources = { ...(artwork.sources ?? {}), igdb: details.imageURL };
    set.artwork = {
      ...artwork,
      sources,
      selectedSource: (artwork.sources ?? {})[artwork.selectedSource as string] ? artwork.selectedSource : "igdb",
    };
  }
  return set;
}

function failedFields(game: GameRow) {
  return {
    metadataState: {
      ...((game.metadataState as Record<string, unknown> | null) ?? {}),
      status: "failed",
      lastAttempt: new Date().toISOString(),
      lastError: "No exact match in the game database",
    },
  };
}

/** Rows per transaction: the lookups are done, so this is only writes. */
const TX = { maxWait: 60_000, timeout: 300_000 };

async function enrich(all: GameRow[]) {
  // Games you added yourself are yours as typed: matching could turn them into some other game.
  const games = all.filter((g) => !g.custom);
  if (!games.length) return;
  const matched = await matchGames(games);
  const details = new Map((await igdbService.detailsFor([...matched.values()])).map((d) => [d.id, d]));
  // The lookups above took a while: write onto the rows as they are now, not as they were when the run began.
  await db().$transaction(async (tx) => {
    const fresh = await tx.game.findMany({ where: { id: { in: games.map((g) => g.id) } } });
    for (const game of fresh) {
      const found = details.get(matched.get(game.id) as number);
      await tx.game.update({ where: { id: game.id }, data: touch(found ? fieldsFor(game, found) : failedFields(game)) as never });
    }
  }, TX);
  return { games: games.length, matched: details.size };
}

const running = new Set<string>();

/** Whether a game is still waiting for its details, or failed a while ago. */
function isWaiting(game: GameRow, now = Date.now()): boolean {
  const state = (game.metadataState as { status?: string | null; lastAttempt?: string } | null) ?? {};
  const status = state.status;
  if (!status || status === "none" || status === "pending" || status === "enriching") return true;
  if (status === "failed") return !state.lastAttempt || new Date(state.lastAttempt).getTime() < now - RETRY_FAILED_AFTER_MS;
  // Enriched before tags were stored (or from the old database).
  if (status === "complete" && game.igdbId == null) return true;
  return false;
}

class MetadataEnrichmentService {
  /** One game, right now, whatever state it's in. */
  public async enrichGame(userId: string, gameId: string) {
    const game = await findGameRow(userId, gameId);
    if (!game) throw new AppError("Game not found", 404);
    try {
      await enrich([game]);
    } catch (err: any) {
      // An outage isn't this game's fault: it stays waiting, for next time.
      log.warn({ err: err?.message }, "Couldn't enrich a game");
    }
    const after = await findGameRow(userId, gameId);
    return after ? gameJson(after) : undefined;
  }

  /** Everything waiting in one library. One run per library at a time. Never throws. */
  public async enrichLibrary(userId: string) {
    const key = scopedKey(userId);
    if (running.has(key)) return;
    running.add(key);
    try {
      const games = (await userGameRows(userId)).filter((game) => isWaiting(game));
      if (games.length === 0) return;
      const started = Date.now();
      const result = await enrich(games);
      log.info({ ...result, ms: Date.now() - started }, "Library enriched");
    } catch (err: any) {
      log.warn({ err: err?.message }, "Library enrichment stopped; it'll try again next time");
    } finally {
      running.delete(key);
    }
  }

  /** At startup: catches up every library on this PC, one after another. */
  public async enrichAllLibraries() {
    const users = await db().$queryRawUnsafe<{ user_id: string }[]>(
      `SELECT DISTINCT user_id FROM roninarc.games WHERE igdb_id IS NULL OR metadata_state ->> 'status' IS DISTINCT FROM 'complete'`,
    );
    for (const { user_id } of users) await this.enrichLibrary(user_id);
  }
}

export default new MetadataEnrichmentService();
