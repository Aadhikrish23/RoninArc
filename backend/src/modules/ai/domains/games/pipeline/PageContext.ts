import { db } from "../../../../../db/client";
import { isId } from "../../../../../db/ids";
import { findCollectionRow } from "../../../../collection/collectionStore";
import type { AIClientCapabilities } from "../../../sdk/AIToolContext";

export interface PageContext {
  gameTitle?: string;
  collectionName?: string;
}

/** Titles for the page the user has open, if it's theirs ("this game" / "this collection"). */
export async function resolvePage(userId: string, client: AIClientCapabilities): Promise<PageContext> {
  const page: PageContext = {};
  try {
    if (client.pageGameId) {
      const id = client.pageGameId;
      const or: any[] = [];
      if (isId(id)) or.push({ id });
      if (/^\d{1,9}$/.test(id)) or.push({ igdbId: Number(id) });
      const game = or.length ? await db().game.findFirst({ where: { userId, OR: or }, select: { title: true } }) : null;
      if (game) page.gameTitle = game.title;
    }
    if (client.pageCollectionId) {
      const col = await findCollectionRow(userId, client.pageCollectionId);
      if (col) page.collectionName = col.name;
    }
  } catch {
    // page context is a hint; never fail the request over it
  }
  return page;
}
