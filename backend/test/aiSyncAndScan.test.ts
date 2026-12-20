import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { folderScanAsk, syncAsk, unsupportedReply } from "../src/modules/ai/domains/games/conversation/FollowUps";
import { gameTools } from "../src/modules/ai/domains/games/execution/GameTools";
import { SyncSteamTool } from "../src/modules/ai/domains/games/actions/provider/SyncSteamTool";
import steamProvider from "../src/modules/providers/steam/steamProvider";

test("asking to sync Steam, in the ways people say it", () => {
  for (const message of [
    "sync steam",
    "Sync my Steam library",
    "resync steam",
    "re-sync my steam games please",
    "can you sync steam?",
    "could you refresh my steam account",
    "import my steam games",
    "update my steam library",
    "pull my games from steam",
    "steam sync",
    "hey please sync my games from steam now",
  ]) {
    assert.deepEqual(syncAsk(message), ["steam"], message);
    assert.equal(unsupportedReply(message), undefined, message);
  }
  assert.deepEqual(syncAsk("sync steam and epic"), ["steam", "epic"]);
  assert.deepEqual(syncAsk("sync my epic and steam libraries"), ["epic", "steam"]);
});

test("other talk about Steam is not a sync request", () => {
  for (const message of [
    "did my steam sync work?",
    "how do i sync steam",
    "don't sync steam",
    "sync my epic library",
    "add all my steam games to favs",
    "update my steam review of hades to: great",
    "what did i import from steam",
    "connect my steam account",
    "sync steam and mark hades completed",
  ]) {
    assert.equal(syncAsk(message), undefined, message);
  }
});

test("asking to scan the game folders", () => {
  for (const message of [
    "scan my game folders",
    "scan my games folder",
    "Scan PC games",
    "scan my pc for games",
    "can you scan this pc?",
    "find games on this pc",
    "find games installed on my computer",
    "look for new games in my folders",
    "rescan the folders please",
    "check my game folders",
    "scan for games",
  ]) {
    assert.equal(folderScanAsk(message), true, message);
  }
  for (const message of [
    "how do i scan my game folders",
    "don't scan my pc",
    "find games like hades",
    "find co-op games",
    "scan my library for duplicates",
    "what games are in my folder collection?",
  ]) {
    assert.equal(folderScanAsk(message), false, message);
  }
});

test("a sync planned for Steam runs the Steam tool, any other the Epic one", () => {
  assert.ok(gameTools.multiToolCapabilities["sync-library"]?.includes("sync_steam"));
  const pick = (name: string) => gameTools.chooseTool("sync-library", { targets: [{ type: "Provider", name }], parameters: [] } as never, "sync it");
  assert.equal(pick("steam"), "sync_steam");
  assert.equal(pick("epic"), "sync_epic");
});

test("the Steam sync tool syncs a connected account", async () => {
  mock.method(steamProvider, "getStatus", async () => ({ connected: true }));
  const resync = mock.method(steamProvider, "resync", async () => ({ imported: 3, totalGames: 12 }));
  const result = await new SyncSteamTool().execute({}, { userId: "u1" });
  assert.equal(result.success, true);
  assert.equal(resync.mock.callCount(), 1);
  assert.equal(resync.mock.calls[0].arguments[0], "u1");
  mock.restoreAll();
});

test("with Steam not connected the tool points to Settings and syncs nothing", async () => {
  mock.method(steamProvider, "getStatus", async () => ({ connected: false }));
  const resync = mock.method(steamProvider, "resync", async () => ({ imported: 0, totalGames: 0 }));
  const result = await new SyncSteamTool().execute({}, { userId: "u1" });
  assert.equal(result.success, false);
  assert.match(JSON.stringify(result), /Settings → Providers/);
  assert.equal(resync.mock.callCount(), 0);
  mock.restoreAll();
});
