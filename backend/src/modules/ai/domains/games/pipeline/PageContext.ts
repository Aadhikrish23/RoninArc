import { Types } from "mongoose";
import { db } from "../../../../../db/client";
import { isId } from "../../../../../db/ids";
import CollectionModel from "../../../../collection/CollectionModel";
import type { AIClientCapabilities } from "../../../sdk/AIToolContext";

export interface PageContext {
  gameTitle?: string;
  collectionName?: string;
}

/** Titles for the page the user has open, if it's theirs ("this game" / "this collection"). */
export async function resolvePage(userId: string, client: AIClientCapabilities): Promise<PageContext> {
  const page: PageContext = {};
  try {
    const uid = new Types.ObjectId(userId);
    if (client.pageGameId) {
      const id = client.pageGameId;
      const or: any[] = [];
      if (isId(id)) or.push({ id });
      if (/^\d{1,9}$/.test(id)) or.push({ igdbId: Number(id) });
      const game = or.length ? await db().game.findFirst({ where: { userId, OR: or }, select: { title: true } }) : null;
      if (game) page.gameTitle = game.title;
    }
    if (client.pageCollectionId && Types.ObjectId.isValid(client.pageCollectionId)) {
      const col = await CollectionModel.findOne({ _id: client.pageCollectionId, userId: uid }).select("name").lean();
      if (col) page.collectionName = (col as any).name;
    }
  } catch {
    // page context is a hint; never fail the request over it
  }
  return page;
}
