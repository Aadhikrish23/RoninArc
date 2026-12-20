/** What the calling app can do itself. The web build can't start games; the desktop app can. */
export interface AIClientCapabilities {
  canLaunchGames: boolean;
  /** The game page the user has open (library id or IGDB id), for "this game". */
  pageGameId?: string;
  /** The collection page the user has open, for "this collection". */
  pageCollectionId?: string;
}

/**
 * Something a tool asks the calling app to do, because only the app can do it
 * (starting a game process happens on the player's PC, not on the server).
 * Returned to the client as `clientActions` in the chat response.
 */
export type AIClientAction =
  | { type: "launch_game"; gameId: string; title: string }
  /** Open "Find games on this PC" and scan the game folders. */
  | { type: "scan_folders" }
  /** A game named in the reply: the app turns that name into a link to its page. */
  | { type: "game_link"; title: string; id: string };

export interface AIToolContext {
  userId: string;
  requestId?: string;
  client?: AIClientCapabilities;
  /** Collected during execution; tools push here, the runtime returns them. */
  clientActions?: AIClientAction[];
}
