import { ToolRegistry } from "../../../registry/ToolRegistry";

import { UpdateStatusTool } from "../actions/library/UpdateStatusTool";
import { AddGameTool } from "../actions/library/AddGameTool";
import { RemoveGameTool } from "../actions/library/RemoveGameTool";
import { SearchLibraryTool } from "../actions/library/SearchLibraryTool";
import { LibraryQuestionTool } from "../actions/library/LibraryQuestionTool";
import { AddNoteTool } from "../actions/notes/AddNoteTool";
import { RecommendGamesTool } from "../actions/recommendation/RecommendGamesTool";
import { CreateReviewTool } from "../actions/review/CreateReviewTool";
import { UpdateReviewTool } from "../actions/review/UpdateReviewTool";
import { DeleteReviewTool } from "../actions/review/DeleteReviewTool";
import { CreateCollectionTool } from "../actions/collection/CreateCollectionTool";
import { AddToCollectionTool } from "../actions/collection/AddToCollectionTool";
import { RemoveFromCollectionTool } from "../actions/collection/RemoveFromCollectionTool";
import { ConnectEpicTool } from "../actions/provider/ConnectEpicTool";
import { DisconnectEpicTool } from "../actions/provider/DisconnectEpicTool";
import { SyncEpicTool } from "../actions/provider/SyncEpicTool";
import { SyncSteamTool } from "../actions/provider/SyncSteamTool";
import { LaunchGameTool } from "../actions/launcher/LaunchGameTool";
import { SearchGamesTool } from "../actions/gamedb/SearchGamesTool";

export function createToolRegistry(): ToolRegistry {
  const registry = new ToolRegistry();

  // Library Tools
  registry.register(new UpdateStatusTool());
  registry.register(new AddGameTool());
  registry.register(new RemoveGameTool());
  registry.register(new SearchLibraryTool());
  registry.register(new LibraryQuestionTool());
  registry.register(new AddNoteTool());
  registry.register(new RecommendGamesTool());

  // Review Tools
  registry.register(new CreateReviewTool());
  registry.register(new UpdateReviewTool());
  registry.register(new DeleteReviewTool());

  // Collection Tools
  registry.register(new CreateCollectionTool());
  registry.register(new AddToCollectionTool());
  registry.register(new RemoveFromCollectionTool());

  // Provider Tools
  registry.register(new ConnectEpicTool());
  registry.register(new DisconnectEpicTool());
  registry.register(new SyncEpicTool());
  registry.register(new SyncSteamTool());

  // Launcher Tools
  registry.register(new LaunchGameTool());

  // Game database tools
  registry.register(new SearchGamesTool());

  return registry;
}