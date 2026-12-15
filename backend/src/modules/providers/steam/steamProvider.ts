import { GameProvider } from "../shared/GameProvider";
import syncService from "../syncService";
import User from "../../auth/models/User";
import gameLibrarymodel from "../../library/LibraryGame";
import steamOpenIdService from "./steamOpenIdService";
import steamWebApiService, { SteamOwnedGame } from "./steamWebApiService";
import AppError from "../../../shared/errors/AppError";

const STEAM_RETURN_URL =
  process.env.STEAM_RETURN_URL ||
  `http://localhost:${process.env.PORT || 5000}/provider/steam/oauth/return`;

function formatLocalGames(localGames: any[]) {
  return localGames.map((l: any) => ({
    providerGameId: String(l.appId),
    title: l.name,
    imageURL: `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${l.appId}/library_600x900_2x.jpg`,
    installed: true,
    installPath: l.installPath,
    manifestId: l.appId,
    executable: l.executable || "",
    launcher: "steam",
  }));
}

async function applyOwnedLibrary(userId: string, owned: SteamOwnedGame[]) {
  const ownerships = owned.map((g) => ({
    providerGameId: String(g.appid),
    title: g.name,
    imageURL: g.imageURL ?? `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${g.appid}/library_600x900_2x.jpg`,
    installed: false,
    playtimeMinutes: g.playtime_forever,
    lastPlayedAt: g.rtime_last_played ? new Date(g.rtime_last_played * 1000) : undefined,
    tags: [],
    launcher: "steam",
  }));

  await syncService.syncProviderGames({ provider: "steam", userId, ownerships });

  return owned.length;
}

/** The ids the desktop app read from the signed-in Steam store: whole numbers only, a sane number of them. */
function cleanAppIds(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const ids = value.filter((v): v is number => Number.isInteger(v) && v > 0 && v < 2_000_000_000);
  return [...new Set(ids)].slice(0, 5000);
}

/**
 * Everything the account owns. GetOwnedGames leaves out free games, demos and playtests that were
 * never bought; the desktop app reads those ids from the signed-in store session and sends them
 * along (`extraAppIds`). When it sends none (signed out of the store, or a browser), the last list
 * it did send is reused, so a resync never drops those games.
 */
async function collectOwned(owned: SteamOwnedGame[], sent: unknown, stored: number[] | undefined) {
  const fresh = cleanAppIds(sent);
  const wanted = fresh.length > 0 ? fresh : cleanAppIds(stored);
  const have = new Set(owned.map((g) => g.appid));
  const missing = wanted.filter((id) => !have.has(id));
  const extra = missing.length > 0 ? await steamWebApiService.getStoreGames(missing) : [];
  const games: SteamOwnedGame[] = [...owned, ...extra.map((g) => ({ appid: g.appid, name: g.name, playtime_forever: 0, imageURL: g.imageURL }))];
  // Newer apps keep their art under hashed paths; ask the store for the real URL of every game.
  const art = new Map((await steamWebApiService.getStoreGames(games.map((g) => g.appid))).map((g) => [g.appid, g.imageURL]));
  for (const game of games) game.imageURL = game.imageURL ?? art.get(game.appid);
  // Remember what resolved, but only when the desktop really sent a list this time.
  return { games, extraAppIds: fresh.length > 0 ? extra.map((g) => g.appid) : undefined, extraCount: extra.length };
}

async function syncOwnedLibrary(userId: string, steamId64: string, sent: unknown, stored: number[] | undefined) {
  const owned = await steamWebApiService.getOwnedGames(steamId64);
  const all = await collectOwned(owned, sent, stored);
  await applyOwnedLibrary(userId, all.games);
  return all;
}

class SteamProvider implements GameProvider {
  async getStatus(userId: string) {
    const user = await User.findById(userId);
    const count = user?.providers?.steam
      ? await gameLibrarymodel.countDocuments({ userId, "providers.steam": { $exists: true } })
      : 0;

    return {
      connected: !!user?.providers?.steam,
      displayName: user?.providers?.steam?.displayName || null,
      connectedAt: user?.providers?.steam?.connectedAt || null,
      importedGames: count,
      lastSync: user?.providers?.steam?.lastSyncAt || null,
    };
  }

  async getLoginUrl() {
    return steamOpenIdService.getLoginUrl(STEAM_RETURN_URL);
  }

  async connect(userId: string, body: any) {
    const { openIdParams, localGames = [], extraAppIds } = body;
    if (!openIdParams) {
      throw new AppError("Missing Steam sign-in response. Please try connecting again.", 400);
    }

    const steamId64 = await steamOpenIdService.verifyAssertion(openIdParams);
    if (!steamId64) {
      throw new AppError("Steam sign-in could not be verified. Please try again.", 401);
    }

    // Fetch BEFORE writing anything -- a missing STEAM_API_KEY or a private
    // profile must fail the whole connect, not leave the account marked
    // connected with an empty library (getStatus has no other way to tell
    // "connected with 0 games" apart from "connected but sync failed").
    const ownedByApi = await steamWebApiService.getOwnedGames(steamId64);
    const all = await collectOwned(ownedByApi, extraAppIds, undefined);
    const summary = await steamWebApiService.getPlayerSummary(steamId64).catch(() => null);
    const displayName = summary?.personaname || "Steam User";

    await User.findByIdAndUpdate(userId, {
      $set: {
        "providers.steam": {
          steamId64,
          displayName,
          connectedAt: new Date(),
          lastSyncAt: new Date(),
          ...(all.extraAppIds ? { extraAppIds: all.extraAppIds } : {}),
        },
      },
    });

    await applyOwnedLibrary(userId, all.games);

    if (localGames.length > 0) {
      await syncService.syncInstallationsOnly(userId, "steam", formatLocalGames(localGames));
    }

    const count = await gameLibrarymodel.countDocuments({ userId, "providers.steam": { $exists: true } });

    return {
      connected: true,
      displayName,
      totalGames: count,
    };
  }

  async disconnect(userId: string) {
    await User.findByIdAndUpdate(userId, {
      $unset: {
        "providers.steam": "",
      },
    });

    await syncService.disconnectProviderGames(userId, "steam");
  }

  async resync(userId: string, body: any) {
    const { localGames = [], extraAppIds } = body;

    const user = await User.findById(userId);
    const steamId64 = user?.providers?.steam?.steamId64;
    if (!steamId64) {
      throw new AppError("Steam account is not connected. Please reconnect.", 400);
    }

    const synced = await syncOwnedLibrary(userId, steamId64, extraAppIds, user?.providers?.steam?.extraAppIds);
    const imported = synced.games.length;

    if (localGames.length > 0) {
      await syncService.syncInstallationsOnly(userId, "steam", formatLocalGames(localGames));
    }

    await User.findByIdAndUpdate(userId, {
      $set: {
        "providers.steam.lastSyncAt": new Date(),
        ...(synced.extraAppIds ? { "providers.steam.extraAppIds": synced.extraAppIds } : {}),
      },
    });

    const count = await gameLibrarymodel.countDocuments({ userId, "providers.steam": { $exists: true } });

    return {
      imported,
      totalGames: count,
    };
  }

  async refreshInstallations(userId: string, localGames: any[]) {
    return await syncService.syncInstallationsOnly(userId, "steam", formatLocalGames(localGames));
  }
}

export default new SteamProvider();
