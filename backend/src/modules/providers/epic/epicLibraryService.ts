import epicApiService from "./epicApiService";
import { db } from "../../../db/client";
import { newId } from "../../../db/ids";
import { workspaceIdFor } from "../../../db/workspace";
import epicAuthService from "./epicAuthService";
import { profiles } from "../../profile/profileStore";

const METADATA_REQUESTS_AT_ONCE = 6;

/** The columns of the unique index the upsert below names. A database that keeps one copy per workspace adds it. */
let ownershipKey = "user_id, catalog_item_id";
export const useOwnershipKey = (columns: "user_id, catalog_item_id" | "workspace_id, user_id, catalog_item_id") => void (ownershipKey = columns);

/** Rows per INSERT: 8 parameters a row. */
const OWNERSHIP_CHUNK = 500;

/**
 * Saves what Epic says the user owns: one row per catalog item, created or refreshed (batched `INSERT ... ON CONFLICT`,
 * since a big library is hundreds of rows). Never touches the metadata the second pass adds (developer, image, slug).
 */
async function saveOwnership(userId: string, records: any[]): Promise<number> {
  if (records.length === 0) return 0;
  const workspaceId = await workspaceIdFor(userId);
  for (let start = 0; start < records.length; start += OWNERSHIP_CHUNK) {
    const params: unknown[] = [];
    const tuples = records.slice(start, start + OWNERSHIP_CHUNK).map((game) => {
      params.push(newId(), userId, workspaceId, game.productId ?? null, game.catalogItemId ?? null, game.namespace ?? null, game.appName ?? null, game.sandboxName ?? null);
      const at = params.length - 7; // $at is the id, then user, workspace, product, catalog item, namespace, app name, title
      return `($${at}, $${at + 1}, $${at + 2}, $${at + 3}, $${at + 4}, $${at + 5}, $${at + 6}, $${at + 7}, 'epic', true, now(), now())`;
    });
    await db().$executeRawUnsafe(
      `INSERT INTO roninarc.epic_ownerships (id, user_id, workspace_id, product_id, catalog_item_id, namespace, app_name, title, provider, owned, created_at, updated_at)
       VALUES ${tuples.join(", ")}
       ON CONFLICT (${ownershipKey}) DO UPDATE SET
         product_id = EXCLUDED.product_id, namespace = EXCLUDED.namespace, app_name = EXCLUDED.app_name,
         title = EXCLUDED.title, owned = true, provider = 'epic', updated_at = now()`,
      ...params,
    );
  }
  return records.length;
}

const syncLibrary = async (userId: string) => {
  // Reset ownership status before syncing to handle removed/filtered items
  await db().epicOwnership.updateMany({ where: { userId, provider: "epic" }, data: { owned: false } });

  const accessToken = await epicAuthService.getValidAccessToken(userId);

  const uniqueGames = new Map();

  let cursor: string | undefined;

  do {
    const page = await epicApiService.getLibraryItems(accessToken, cursor);

    console.log("Fetched page:", page.records.length);

    for (const record of page.records) {
      if (record.recordType !== "APPLICATION") {
        continue;
      }
      uniqueGames.set(record.catalogItemId, record);
    }

    cursor = page.responseMetadata?.nextCursor;

    console.log("Next Cursor:", cursor);
  } while (cursor);

  console.log("Total Unique Games:", uniqueGames.size);

  let imported = 0;

  try {
    imported = await saveOwnership(userId, [...uniqueGames.values()]);
  } catch (error) {
    // Only the message: a full axios/driver error object can carry request headers and tokens.
    console.error("[SAVE FAILED]", error instanceof Error ? error.message : "unknown error");

    throw error;
  }

  return {
    imported,
    totalGames: uniqueGames.size,
  };
};

const syncMetadata = async (userId: string) => {
  const accessToken = await epicAuthService.getValidAccessToken(userId);

  const games = await db().epicOwnership.findMany({
    where: { userId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });

  let updated = 0;

  const fetchMetadata = async (game: (typeof games)[number]) => {
    try {
      if (!game.namespace || !game.catalogItemId) {
        return;
      }

      const metadata = await epicApiService.getCatalogItem(
        accessToken,
        game.namespace,
        game.catalogItemId,
      );

      const item = metadata[game.catalogItemId];

      if (!item) {
        return;
      }

      const heroImage = item.keyImages?.find(
        (img: any) =>
          img.type === "DieselGameBox" || img.type === "DieselGameBoxTall",
      );

      await db().epicOwnership.update({
        where: { id: game.id },
        data: {
          title: item.title,

          description: item.description,

          developer: item.developer,

          imageUrl: heroImage?.url || null,

          productSlug: item.productSlug || null,
        },
      });

      updated++;
    } catch (error) {
      console.log("[METADATA FAILED]", game.catalogItemId);
    }
  };

  // One at a time, a 265-game library took over a minute.
  const queue = [...games];
  await Promise.all(
    Array.from({ length: METADATA_REQUESTS_AT_ONCE }, async () => {
      for (let game = queue.shift(); game; game = queue.shift()) {
        await fetchMetadata(game);
      }
    }),
  );

  return {
    updated,
  };
};
/** Minutes played by appName. Empty when Epic won't say: time played is a bonus, never a reason to fail a sync. */
const getPlaytimeMinutes = async (userId: string): Promise<Map<string, number>> => {
  try {
    const accessToken = await epicAuthService.getValidAccessToken(userId);
    const accountId = (await profiles().readProviders(userId)).epic?.epicAccountId;
    if (!accountId) return new Map();
    const rows = await epicApiService.getPlaytime(accessToken, accountId);
    return new Map(rows.filter((r) => r.totalTime > 0).map((r) => [r.artifactId, Math.round(r.totalTime / 60)]));
  } catch (error) {
    console.log("[EpicLibraryService] Playtime not available:", error instanceof Error ? error.message : "unknown error");
    return new Map();
  }
};

const debugLibrary = async (userId: string) => {
  const accessToken = await epicAuthService.getValidAccessToken(userId);

  const library = await epicApiService.getLibraryItems(accessToken);

  return {
    records: library.records?.length || 0,
  };
};

export default {
  saveOwnership,
  syncLibrary,
  syncMetadata,
  getPlaytimeMinutes,
  debugLibrary,
};
