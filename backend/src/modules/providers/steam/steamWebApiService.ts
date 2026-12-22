import axios from "axios";
import AppError from "../../../shared/errors/AppError";
import { get } from "../../../shared/config";

// Overridable so the packaged app can go through the keygate proxy instead of holding a Steam key.
const steamApiBase = () => (get("STEAM_API_BASE") || "https://api.steampowered.com").replace(/\/+$/, "");

export interface SteamOwnedGame {
  appid: number;
  name: string;
  playtime_forever: number;
  /** Unix seconds Steam last saw it played; 0 or missing when unknown. */
  rtime_last_played?: number;
  /** Set for games found through the store; newer apps keep their art under hashed paths. */
  imageURL?: string;
}

export interface SteamPlayerSummary {
  steamid: string;
  personaname: string;
  avatarfull?: string;
}

function getApiKey(): string {
  const key = get("STEAM_API_KEY");
  if (!key) {
    throw new AppError(
      "Steam sync is not configured: STEAM_API_KEY is missing from the backend environment. Get a free key at https://steamcommunity.com/dev/apikey",
      500,
    );
  }
  return key;
}

/**
 * Fetches every game the account owns -- installed or not. Steam's Web API
 * still respects the account's own "Game details" privacy setting even
 * though the caller has already proven ownership via OpenID, so a private
 * profile legitimately returns zero games; callers should surface that as
 * a distinct, actionable error rather than "no games found."
 */
const getOwnedGames = async (steamId64: string): Promise<SteamOwnedGame[]> => {
  const response = await axios.get(`${steamApiBase()}/IPlayerService/GetOwnedGames/v1/`, {
    params: {
      key: getApiKey(),
      steamid: steamId64,
      format: "json",
      include_appinfo: true,
      include_played_free_games: true,
      include_free_sub: true,
      // Steam hides apps it hasn't "vetted" (often newer indie games) unless this is false.
      skip_unvetted_apps: false,
    },
  });

  const data = response.data?.response;
  if (!data || typeof data.game_count !== "number") {
    throw new AppError(
      "Steam returned no library data. This usually means the account's \"Game details\" privacy setting is not Public.",
      400,
    );
  }

  return data.games || [];
};

const getPlayerSummary = async (steamId64: string): Promise<SteamPlayerSummary | null> => {
  const response = await axios.get(`${steamApiBase()}/ISteamUser/GetPlayerSummaries/v2/`, {
    params: {
      key: getApiKey(),
      steamids: steamId64,
    },
  });

  const players = response.data?.response?.players;
  return players && players.length > 0 ? players[0] : null;
};

/** Public store lookup (no key, so it never goes through keygate). */
const STORE_BROWSE_URL = "https://api.steampowered.com/IStoreBrowseService/GetItems/v1/";
const STORE_CHUNK = 100;

/** Cover art URL from the store's asset list (newer apps use hashed paths the plain URL doesn't reach). */
const storeArtUrl = (appid: number, assets: any): string | undefined => {
  const file = assets?.library_capsule_2x ?? assets?.library_capsule ?? assets?.header;
  if (typeof file !== "string" || !file) return undefined;
  return `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appid}/${file}`;
};

/**
 * Names the given app ids and keeps only the games (not DLC, soundtracks, tools).
 * GetOwnedGames never lists free games, demos or playtests the account was never
 * charged for; the desktop app finds those ids in the signed-in store session, and
 * this turns the ids into titles. An id Steam can't name is dropped.
 */
const getStoreGames = async (appIds: number[]): Promise<{ appid: number; name: string; imageURL?: string }[]> => {
  const found: { appid: number; name: string; imageURL?: string }[] = [];
  for (let i = 0; i < appIds.length; i += STORE_CHUNK) {
    const chunk = appIds.slice(i, i + STORE_CHUNK);
    const input = { ids: chunk.map((appid) => ({ appid })), context: { language: "english", country_code: "US" }, data_request: { include_assets: true } };
    try {
      const response = await axios.get(STORE_BROWSE_URL, { params: { input_json: JSON.stringify(input) }, timeout: 15_000 });
      for (const item of response.data?.response?.store_items ?? []) {
        // type 0 is a game; 4 is DLC, 6 music, 1 software and so on.
        if (item?.success === 1 && item.type === 0 && typeof item.name === "string" && item.name.trim()) {
          found.push({ appid: item.appid, name: item.name.trim(), imageURL: storeArtUrl(item.appid, item.assets) });
        }
      }
    } catch (error) {
      console.warn("[steam] store lookup failed for a batch of app ids:", error instanceof Error ? error.message : error);
    }
  }
  return found;
};

export default {
  getOwnedGames,
  getPlayerSummary,
  getStoreGames,
};
