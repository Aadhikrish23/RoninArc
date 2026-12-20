import { BaseTool } from "../../../../sdk/BaseTool";
import { AIToolContext } from "../../../../sdk/AIToolContext";
import { AIToolResult } from "../../../../sdk/AIToolResult";
import steamProvider from "../../../../../providers/steam/steamProvider";

export class SyncSteamTool extends BaseTool<Record<string, never>, { imported: number; totalGames: number }> {
  readonly category = "provider";

  readonly name = "sync_steam";

  readonly description = "Syncs the user's Steam library.";

  async execute(_input: Record<string, never>, context: AIToolContext): Promise<AIToolResult<{ imported: number; totalGames: number }>> {
    const status = await steamProvider.getStatus(context.userId).catch(() => ({ connected: false }));
    if (!status.connected) {
      return this.failure(
        "There's no Steam account connected, so there's nothing to sync. Connect Steam in Settings → Providers in RoninArc on your PC.",
      );
    }

    // What is installed stays as it was: only the app can look at the PC.
    const result = await steamProvider.resync(context.userId, {});
    return this.success(result, "I've synced your Steam library.");
  }
}
