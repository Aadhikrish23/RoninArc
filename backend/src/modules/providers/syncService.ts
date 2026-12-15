import metadataEnrichmentService from "../library/metadataEnrichmentService";
import { db } from "../../db/client";
import { touch } from "../../db/touch";
import { workspaceIdFor } from "../../db/workspace";
import { insertGames, userGameRows, type GameInsert } from "../library/gameStore";
import Review from "../review/Reviewmodel";
import activityService from "../activity/activityService";
import { normalizeTitle, isNonGame } from "./shared/matcher/matcher";
import { statusFromHours } from "../playSession/playTotal";

export interface SyncGameInput {
  providerGameId: string;
  title: string;
  description?: string;
  imageURL?: string;
  developer?: string;
  tags?: string[];
  installed?: boolean;
  /** Steam only: the minutes its own counter shows. 0 when the profile hides it. */
  playtimeMinutes?: number;
  /** Steam only: when it last saw the game played. */
  lastPlayedAt?: Date;
  installPath?: string;
  manifestId?: string;
  executable?: string;
  launcher?: string;
  /** Epic only: what its launcher needs to open a game's install page. */
  namespace?: string;
  appName?: string;
  productSlug?: string;
}

export interface SyncProviderGamesParams {
  provider: "epic" | "steam" | "gog" | "ea" | "ubisoft" | "xbox";
  userId: string;
  ownerships: SyncGameInput[];
}

/** The writes of one run: no network inside, so they can share one transaction. */
const TX = { maxWait: 60_000, timeout: 300_000 };

/**
 * One import at a time per user. Games have no unique index to stop two runs (a connect and a re-sync, say) from both
 * finding "no such game yet" and both adding it, so the runs queue up instead.
 */
const queues = new Map<string, Promise<unknown>>();
function exclusive<T>(userId: string, run: () => Promise<T>): Promise<T> {
  const result = (queues.get(userId) ?? Promise.resolve()).catch(() => undefined).then(run);
  const tail = result.catch(() => undefined);
  queues.set(userId, tail);
  void tail.then(() => {
    if (queues.get(userId) === tail) queues.delete(userId);
  });
  return result;
}

/** A change to a game that is already in the library: the new values of the columns that change. */
interface Update {
  id: string;
  data: Record<string, unknown>;
}

/** What a run writes: updates to existing games, and new games (one per provider game id). */
class Writes {
  readonly updates: Update[] = [];
  readonly inserts: { providerGameId: string; row: GameInsert; title: string }[] = [];
  private readonly insertAt = new Map<string, number>();

  update(id: string, data: Record<string, unknown>) {
    // JSON columns take plain JSON: the Dates inside `providers` become the ISO strings they are stored as.
    this.updates.push({ id, data: JSON.parse(JSON.stringify(data)) });
  }

  /** A game the library does not have yet. A second one with the same provider game id replaces the first, as the upsert it replaces did. */
  insert(providerGameId: string, row: GameInsert) {
    const at = this.insertAt.get(providerGameId);
    const entry = { providerGameId, row, title: row.title };
    if (at === undefined) {
      this.insertAt.set(providerGameId, this.inserts.length);
      this.inserts.push(entry);
    } else {
      this.inserts[at] = entry;
    }
  }

  get size() {
    return this.updates.length + this.inserts.length;
  }

  /** Applies everything in one transaction. Returns the new games' ids, in the order they were added. */
  async apply(userId: string): Promise<{ id: string; title: string }[]> {
    if (this.size === 0) return [];
    const workspaceId = await workspaceIdFor(userId);
    const ids: string[] = [];
    await db().$transaction(async (tx) => {
      for (const { id, data } of this.updates) await tx.game.update({ where: { id }, data: touch(data) as never });
      ids.push(...(await insertGames(userId, this.inserts.map((i) => i.row), { client: tx, workspaceId })));
    }, TX);
    return ids.map((id, index) => ({ id, title: this.inserts[index].title }));
  }
}

const providersOf = (game: any): Record<string, any> => (game.providers && typeof game.providers === "object" ? game.providers : {});
const withoutProvider = (game: any, provider: string) => {
  const { [provider]: _removed, ...rest } = providersOf(game);
  return rest;
};

/**
 * Generic provider-agnostic synchronization pipeline.
 */
export function syncProviderGames(params: SyncProviderGamesParams) {
  return exclusive(params.userId, () => runProviderSync(params));
}

async function runProviderSync({
  provider,
  userId,
  ownerships,
}: SyncProviderGamesParams) {
  console.log("Ownerships received:", ownerships.length);

  // Phase 2: Filter Non-Games
  const filteredGames = ownerships.filter((game) => {
    const skip = isNonGame(game.title);
    if (skip) {
      console.log(
        `[SyncService] Filtering out non-game title: "${game.title}"`,
      );
    }
    return !skip;
  });

  console.log("Filtered games:", filteredGames.length);

  // Load existing library once for in-memory matching
  const existingGames: any[] = await userGameRows(userId);

  const matchedDbIds = new Set<string>();

  // Process game sync in memory
  const processedGames = filteredGames.map((game) => {
    const normTitle = normalizeTitle(game.title);

    // Duplicate Handling: Match Priority
    // 1. providers.[provider].providerGameId
    // 2. legacy provider === provider && providerGameId === game.providerGameId
    // 3. normalizedTitle
    // 4. providerTitle
    let matchedGame: any = null;

    // Priority 1: Match by providers.[provider].providerGameId
    let found = existingGames.find(
      (g) => providersOf(g)[provider]?.providerGameId === game.providerGameId,
    );
    if (found && !matchedDbIds.has(found.id)) {
      matchedGame = found;
    }

    // Priority 2: Match by legacy provider fields (for backward compatibility)
    if (!matchedGame) {
      found = existingGames.find(
        (g) =>
          g.provider === provider && g.providerGameId === game.providerGameId,
      );
      if (found && !matchedDbIds.has(found.id)) {
        matchedGame = found;
      }
    }

    // Priority 3: Match by normalizedTitle
    if (!matchedGame) {
      found = existingGames.find((g) => g.normalizedTitle === normTitle);
      if (found && !matchedDbIds.has(found.id)) {
        matchedGame = found;
      }
    }

    // Priority 4: Match by providerTitle
    if (!matchedGame) {
      found = existingGames.find((g) => g.providerTitle === game.title);
      if (found && !matchedDbIds.has(found.id)) {
        matchedGame = found;
      }
    }

    if (matchedGame) {
      matchedDbIds.add(matchedGame.id);
    }

    return {
      game,
      normTitle,
      matchedGame,
    };
  });

  // Prepare the writes
  const writes = new Writes();
  for (const item of processedGames) {
    const { game, normTitle, matchedGame } = item;

    // Gather existing artwork sources
    const artworkSources: Record<string, string> = {
      ...(matchedGame?.artwork?.sources || {}),
    };

    // Save provider image
    if (game.imageURL) {
      artworkSources[provider] = game.imageURL;
    }

    // Determine dynamic selected source: if existing game has a selected source, keep it
    const selectedSource =
      matchedGame?.artwork?.selectedSource ||
      (artworkSources[provider] ? provider : "manual");

    // Preserve existing description/developer/tags or fall back to provider values
    const description = matchedGame?.description || game.description || "";
    const developer = matchedGame?.developer || game.developer || "";
    const tags =
      matchedGame?.tags && matchedGame.tags.length > 0
        ? matchedGame.tags
        : game.tags || [];

    // Preserve existing installation state during online ownership sync if it already exists in the matched game document
    const existingProvider = matchedGame ? providersOf(matchedGame)[provider] : undefined;
    const existingInstalled = existingProvider?.installed ?? false;
    const existingInstallPath = existingProvider?.installPath ?? "";
    const existingExecutable = existingProvider?.executable ?? "";
    const existingLauncher = existingProvider?.launcher ?? provider;
    const existingManifestId = existingProvider?.manifestId ?? "";

    const namespace = game.namespace || existingProvider?.namespace;
    const appName = game.appName || existingProvider?.appName;
    const productSlug = game.productSlug || existingProvider?.productSlug;

    // Steam's counter only grows. Remember when it last moved, so later sessions can be added to it.
    const storedMinutes = existingProvider?.playtimeMinutes ?? 0;
    const moved = (game.playtimeMinutes ?? 0) > storedMinutes;
    const playtime = moved
      ? { playtimeMinutes: game.playtimeMinutes, playtimeSyncedAt: new Date() }
      : storedMinutes
        ? { playtimeMinutes: storedMinutes, playtimeSyncedAt: existingProvider?.playtimeSyncedAt }
        : {};

    const lastPlayed = [game.lastPlayedAt, existingProvider?.lastPlayedAt]
      .filter(Boolean)
      .map((d) => new Date(d as Date))
      .sort((a, b) => b.getTime() - a.getTime())[0];

    const providerOwnershipInfo = {
      ...playtime,
      ...(lastPlayed ? { lastPlayedAt: lastPlayed } : {}),
      ...(namespace ? { namespace } : {}),
      ...(appName ? { appName } : {}),
      ...(productSlug ? { productSlug } : {}),
      providerGameId: game.providerGameId,
      providerTitle: game.title,
      owned: true,
      installed: game.installed || existingInstalled,
      installPath: game.installPath || existingInstallPath,
      launcher: game.launcher || existingLauncher,
      manifestId: game.manifestId || existingManifestId,
      executable: game.executable || existingExecutable,
      syncedAt: new Date(),
    };

    // A game with real hours on it is not "No status": it gets Playing or Paused, once, only if still unset.
    const startedStatus = statusFromHours(
      matchedGame ?? { progressStatus: "none" },
      Math.max((providerOwnershipInfo as any).playtimeMinutes ?? 0, matchedGame?.priorMinutes ?? 0),
      lastPlayed ?? null,
    );

    if (matchedGame) {
      // Update existing game. Never overwrite user-managed fields or existing enrichment data!
      writes.update(matchedGame.id, {
        providers: { ...providersOf(matchedGame), [provider]: providerOwnershipInfo },
        // Sync legacy compatibility fields
        provider,
        providerGameId: game.providerGameId,
        providerTitle: game.title,
        normalizedTitle: normTitle,
        description,
        developer,
        tags,
        artwork: { ...(matchedGame.artwork ?? {}), selectedSource, sources: artworkSources },
        ...(startedStatus ? { progressStatus: startedStatus } : {}),
      });
    } else {
      // New game insertion - default progressStatus to "none"
      writes.insert(game.providerGameId, {
        title: game.title.trim(),
        provider,
        providerGameId: game.providerGameId,
        providerTitle: game.title,
        normalizedTitle: normTitle,
        description,
        developer,
        tags,
        progressStatus: startedStatus ?? "none",
        exePath: "",
        providers: { [provider]: providerOwnershipInfo },
        artwork: {
          selectedSource,
          sources: artworkSources,
        },
      });
    }
  }
  console.log("Writes:", writes.size);
  if (writes.size > 0) {
    console.log("Writing games...");
    const added = await writes.apply(userId);

    // Create Activity logs for newly added games
    for (const { id, title } of added) {
      await activityService.createActivity(
        userId,
        "GAME_ADDED",
        `Imported ${title} from ${provider.toUpperCase()}`,
        id,
      );
    }
  }

  // Phase 4: Clean up games that are no longer owned on this provider
  const allProviderGames = (await userGameRows(userId)).filter(
    (g: any) => providersOf(g)[provider] !== undefined || g.provider === provider,
  );
  const ownedProviderIds = new Set(
    filteredGames.map(g => g.providerGameId)
);

  const missingGames = allProviderGames.filter((g: any) => {
    const providerGameId =
        providersOf(g)[provider]?.providerGameId ??
        g.providerGameId;

    return !ownedProviderIds.has(providerGameId);
});

  if (missingGames.length > 0) {
    // Steam ownership is now sourced from the Steam Web API (full owned
    // library, like Epic), so "missing" genuinely means no longer owned --
    // not "not currently installed" (that's tracked separately, only from a
    // local scan, via syncInstallationsOnly). Every provider is cleaned up
    // the same way.
    console.log(
      `[SyncService] Cleaning up ${missingGames.length} games no longer owned on provider "${provider}"...`,
    );

    for (const game of missingGames) {
      // Check if there are other providers
      const otherProviders = Object.keys(providersOf(game)).filter(
        (p) => p !== provider,
      );

      if (otherProviders.length === 0) {
        // No other providers. If the game has no user modifications (e.g. progressStatus is "none"/"plan", no ratings, no custom play session),
        // we can safely delete it. Otherwise, we just clear the provider fields.
        const reviewExists = await Review.exists({
          userId,
          gameId: game.id,
        });
        if (
          (game.progressStatus === "none" ||
            game.progressStatus === "plan") &&
          !reviewExists &&
          !game.exePath &&
          !game.priorMinutes
        ) {
          await db().game.deleteMany({ where: { id: game.id } });
          console.log(
            `[SyncService] Deleted game document for no-longer-owned game: "${game.title}"`,
          );
        } else {
          // Keep the game but make it a manual game
          await db().game.update({
            where: { id: game.id },
            data: touch({
              providers: withoutProvider(game, provider),
              provider: "manual",
              providerGameId: null,
              providerTitle: null,
            }),
          });
          console.log(
            `[SyncService] Converted game to manual: "${game.title}"`,
          );
        }
      } else {
        // Other providers exist, just remove this provider's ownership info
        await db().game.update({
          where: { id: game.id },
          data: touch({ providers: withoutProvider(game, provider) }),
        });
        console.log(
          `[SyncService] Removed provider "${provider}" from game: "${game.title}"`,
        );
      }
    }
  }

  console.log(`[SyncService] Completed sync run for provider "${provider}".`);

  // Imported games arrive with no tags or ratings: fetch them in the background.
  void metadataEnrichmentService.enrichLibrary(userId);
}
/**
 * Epic Games specific synchronization wrapper.
 */
export async function syncEpicGames(userId: string, localGames: any[] = [], playtime = new Map<string, number>()) {
  const epicGames = await db().epicOwnership.findMany({
    where: { userId, owned: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  console.log("Epic games found:", epicGames.length);

  const gamesInput: SyncGameInput[] = epicGames.map((g) => {

    // Match local scanned installed games by catalogItemId
    const local = localGames.find((l) => l.catalogItemId === g.catalogItemId);

    return {
      providerGameId: (g.catalogItemId || g.productId) as string,
      title: g.title || "",
      description: g.description || undefined,
      imageURL: g.imageUrl || undefined,
      developer: g.developer || undefined,
      tags: [],
      installed: !!local,
      installPath: local?.installPath || undefined,
      manifestId: local?.epicId || undefined,
      executable: local?.executable || undefined,
      launcher: "epic",
      playtimeMinutes: playtime.get(g.appName ?? ""),
      namespace: g.namespace || undefined,
      appName: g.appName || undefined,
      productSlug: g.productSlug || undefined,
    };
  });
  console.log("Games Input:", gamesInput.length);
  await syncProviderGames({
    provider: "epic",
    userId,
    ownerships: gamesInput,
  });
}

/**
 * Clean up provider ownership fields when disconnecting a provider.
 */
export function disconnectProviderGames(userId: string, provider: string) {
  return exclusive(userId, () => runDisconnect(userId, provider));
}

async function runDisconnect(userId: string, provider: string) {
  console.log(
    `[SyncService] Disconnecting provider "${provider}" for user ${userId}`,
  );
  const games = (await userGameRows(userId)).filter(
    (g: any) => providersOf(g)[provider] !== undefined || g.provider === provider,
  );

  for (const game of games) {
    const otherProviders = Object.keys(providersOf(game)).filter(
      (p) => p !== provider,
    );

    if (otherProviders.length === 0) {
      const reviewExists = await Review.exists({ userId, gameId: game.id });
      if (
        (game.progressStatus === "none" || game.progressStatus === "plan") &&
        !reviewExists &&
        !game.exePath
      ) {
        await db().game.deleteMany({ where: { id: game.id } });
        console.log(
          `[SyncService] Deleted game document during disconnect: "${game.title}"`,
        );
      } else {
        await db().game.update({
          where: { id: game.id },
          data: touch({
            providers: withoutProvider(game, provider),
            provider: "manual",
            providerGameId: null,
            providerTitle: null,
          }),
        });
      }
    } else {
      await db().game.update({
        where: { id: game.id },
        data: touch({ providers: withoutProvider(game, provider) }),
      });
    }
  }
}

export function syncInstallationsOnly(
  userId: string,
  provider: string,
  localGames: SyncGameInput[],
) {
  return exclusive(userId, () => runInstallationsOnly(userId, provider, localGames));
}

async function runInstallationsOnly(
  userId: string,
  provider: string,
  localGames: SyncGameInput[],
) {
  console.log(
    `[SyncService] Starting installation-only sync for user ${userId} on provider "${provider}" with ${localGames.length} scanned games.`,
  );

  // 1. Get all library games for this user that currently have this provider defined
  const existingGames: any[] = (await userGameRows(userId)).filter(
    (g: any) => providersOf(g)[provider] !== undefined || g.provider === provider,
  );

  const matchedDbIds = new Set<string>();
  const writes = new Writes();
  let updated = 0;
  let installedCount = 0;
  let removedCount = 0;

  // 2. Map scanned games and look for matches in the existing library
  for (const game of localGames) {
    const normTitle = normalizeTitle(game.title);
    let matchedGame: any = null;

    let found = existingGames.find(
      (g) => providersOf(g)[provider]?.providerGameId === game.providerGameId,
    );
    if (found && !matchedDbIds.has(found.id)) {
      matchedGame = found;
    }

    if (!matchedGame) {
      found = existingGames.find(
        (g) =>
          g.provider === provider && g.providerGameId === game.providerGameId,
      );
      if (found && !matchedDbIds.has(found.id)) {
        matchedGame = found;
      }
    }

    if (!matchedGame) {
      found = existingGames.find((g) => g.normalizedTitle === normTitle);
      if (found && !matchedDbIds.has(found.id)) {
        matchedGame = found;
      }
    }

    if (!matchedGame) {
      found = existingGames.find((g) => g.providerTitle === game.title);
      if (found && !matchedDbIds.has(found.id)) {
        matchedGame = found;
      }
    }

    if (matchedGame) {
      matchedDbIds.add(matchedGame.id);
      installedCount++;

      const current = providersOf(matchedGame)[provider] || {};
      const hasChanged =
        current.installed !== true ||
        current.installPath !== game.installPath ||
        current.executable !== game.executable ||
        current.launcher !== (game.launcher || provider) ||
        current.manifestId !== game.manifestId;

      if (hasChanged) {
        updated++;
      }

      writes.update(matchedGame.id, {
        providers: {
          ...providersOf(matchedGame),
          [provider]: {
            ...current,
            installed: true,
            installPath: game.installPath || "",
            executable: game.executable || "",
            launcher: game.launcher || provider,
            manifestId: game.manifestId || "",
            syncedAt: new Date(),
          },
        },
      });
    } else {
      // If provider is Steam, we MUST insert it because Steam only supports installed games and has no online import!
      if (provider === "steam") {
        installedCount++;
        updated++;
        const artworkSources: Record<string, string> = {};
        if (game.imageURL) {
          artworkSources[provider] = game.imageURL;
        }
        const selectedSource = game.imageURL ? provider : "manual";

        writes.insert(game.providerGameId, {
          title: game.title.trim(),
          progressStatus: "none",
          exePath: "",
          provider,
          providerGameId: game.providerGameId,
          providerTitle: game.title,
          normalizedTitle: normTitle,
          description: "",
          developer: "",
          tags: [],
          providers: {
            [provider]: {
              providerGameId: game.providerGameId,
              providerTitle: game.title,
              owned: true,
              installed: true,
              installPath: game.installPath || "",
              launcher: game.launcher || provider,
              manifestId: game.manifestId || "",
              executable: game.executable || "",
              syncedAt: new Date(),
            },
          },
          artwork: {
            selectedSource,
            sources: artworkSources,
          },
        });
      }
    }
  }

  // 3. Mark games missing from scan as uninstalled
  const missingGames = existingGames.filter(
    (g) => !matchedDbIds.has(g.id),
  );
  for (const game of missingGames) {
    const current = providersOf(game)[provider] || {};
    if (current.installed) {
      removedCount++;
      updated++;
      writes.update(game.id, {
        providers: { ...providersOf(game), [provider]: { ...current, installed: false } },
      });
    }
  }

  if (writes.size > 0) {
    await writes.apply(userId);
  }

  return {
    scanned: localGames.length,
    updated,
    installed: installedCount,
    removed: removedCount,
  };
}

export default {
  syncProviderGames,
  syncEpicGames,
  disconnectProviderGames,
  syncInstallationsOnly,
};
