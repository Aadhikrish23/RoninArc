import { after, before, test, mock } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { db } from "../src/db/client";
import { newId } from "../src/db/ids";
import { runInWorkspace } from "../src/db/workspace";
import type { Person } from "./hinaHarness";
import { person, postgresAvailable, startFakeHina } from "./hinaHarness";
import { profiles } from "../src/modules/profile/profileStore";
import epicLibraryService from "../src/modules/providers/epic/epicLibraryService";
import steamWebApiService from "../src/modules/providers/steam/steamWebApiService";
import type { ReadTool, WriteTool } from "../src/hina/contract";
import { hasLaunchLocation } from "../src/hina/tools";

let hina: Awaited<ReturnType<typeof startFakeHina>> | undefined;
let steam: Server | undefined;
const alice = person();
const bob = person();

before(async () => {
  if (!(await postgresAvailable())) return;
  steam = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ response: { game_count: 2, games: [{ appid: 10, name: "Fake Strike", playtime_forever: 60 }, { appid: 20, name: "Fake Fortress", playtime_forever: 0 }] } }));
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => steam!.once("listening", resolve));
  mock.method(steamWebApiService, "getStoreGames", async () => []);
  hina = await startFakeHina({
    IGDB_BASE_URL: "http://127.0.0.1:9",
    IGDB_API_KEY: "test",
    IGDB_CALL_GAP_MS: "0",
    STEAM_API_KEY: "test",
    STEAM_API_BASE: `http://127.0.0.1:${(steam.address() as AddressInfo).port}`,
  });
});
after(async () => {
  await hina?.stop();
  steam?.close();
});

/** Skips cleanly where no scratch Postgres is running. */
const t = (name: string, fn: (h: NonNullable<typeof hina>) => Promise<void>) =>
  test(name, async (context) => {
    if (!hina) return context.skip("no scratch Postgres (HINA_TEST_DATABASE_URL)");
    await fn(hina);
  });

const ctxOf = (who: Person) => ({ auth: { userId: who.userId, workspaceId: who.workspaceId, roles: [] } });
const readTool = async (who: Person, name: string, input: object = {}) =>
  hina!.as(who, async () => (await (hina!.module.tools[name] as ReadTool).run({ ...ctxOf(who), input } as never)).data as any);
const writeTool = (who: Person, name: string) => {
  const tool = hina!.module.tools[name] as WriteTool;
  return {
    propose: (input: object) => hina!.as(who, () => tool.propose({ ...ctxOf(who), input } as never)),
    async run(input: object) {
      const proposal = await this.propose(input);
      return hina!.as(who, () => tool.confirm({ ...ctxOf(who), input, prepared: JSON.parse(JSON.stringify(proposal.prepared ?? null)) ?? undefined } as never)) as Promise<any>;
    },
    undo: (undoToken: string) => hina!.as(who, () => tool.undo!({ ...ctxOf(who), undoToken } as never)),
  };
};
const titles = async (who: Person): Promise<string[]> => ((await hina!.call(who, "GET", "/game")).body.Data as any[]).map((g) => g.title).sort();

t("every screen's list route answers, and only to a signed-in person", async (h) => {
  for (const route of ["/game", "/dashboard/stats", "/dashboard/overview", "/collection", "/activity", "/play-session/recent", "/play-session/stats", "/recommendations?type=backlog", "/provider/steam/status"]) {
    const res = await h.call(alice, "GET", route);
    assert.equal(res.status, 200, `${route} ${JSON.stringify(res.body)}`);
  }
  const anonymous = await h.call(null, "GET", "/game");
  assert.equal(anonymous.status, 401);
  assert.match(anonymous.type, /problem\+json/);
});

t("the top bar's name is the one Hina has for the person, and empty when Hina has none", async (h) => {
  const named = { ...person(), displayName: " Ada " } as Person;
  assert.deepEqual((await h.call(named, "GET", "/me")).body.Data, { name: "Ada" });
  assert.deepEqual((await h.call(alice, "GET", "/me")).body.Data, { name: "" });
  assert.equal((await h.call(null, "GET", "/me")).status, 401);
});

t("editing the name changes it in RoninArc only, and Hina's name shows until then", async (h) => {
  const who = { ...person(), displayName: "Hina Name" } as Person;
  assert.deepEqual((await h.call(who, "GET", "/me")).body.Data, { name: "Hina Name" });
  const saved = await h.call(who, "PATCH", "/me", { name: "  Ronin  " });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.Data.name, "Ronin");
  assert.deepEqual((await h.call(who, "GET", "/me")).body.Data, { name: "Ronin" });
  // another person is untouched
  assert.deepEqual((await h.call({ ...person(), displayName: "Other" } as Person, "GET", "/me")).body.Data, { name: "Other" });
  for (const bad of ["", "   ", "x".repeat(61)]) assert.equal((await h.call(who, "PATCH", "/me", { name: bad })).status, 400);
  assert.equal((await h.call(who, "PATCH", "/me", {})).status, 400);
  assert.equal((await h.call(null, "PATCH", "/me", { name: "No" })).status, 401);
});

t("rating a game twice keeps one review", async (h) => {
  const who = person();
  const added = await h.call(who, "POST", "/game/add", { title: "Rated Probe", tags: [], custom: true });
  const id = added.body.Data.id ?? added.body.Data._id;
  for (const rating of [3, 5]) {
    const res = await h.call(who, "PUT", `/review/${id}`, { rating, reviewText: "" });
    assert.ok(res.status < 300, `${res.status} ${JSON.stringify(res.body)}`);
  }
  const rows = await h.as(who, () => runInWorkspace(who.workspaceId, async () => await db().review.findMany()));
  assert.deepEqual(rows.map((r) => r.rating), [5]);
});

t("errors are problem+json and keep the message the screens read", async (h) => {
  const res = await h.call(alice, "GET", "/game/000000000000000000000000");
  assert.equal(res.status, 404);
  assert.match(res.type, /problem\+json/);
  assert.equal(res.body.status, 404);
});

t("a game, its rating, note, play time and collection are one workspace's only", async (h) => {
  const added = await h.call(alice, "POST", "/game/add", { title: "Alpha Quest", tags: ["RPG"], custom: true });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  const id = added.body.Data.id ?? added.body.Data._id;
  assert.equal((await h.call(alice, "POST", `/notes/${id}`, { content: "hello" })).status, 201);
  assert.ok((await h.call(alice, "PATCH", `/game/${id}`, { progressStatus: "playing" })).status < 300);
  assert.deepEqual(await titles(alice), ["Alpha Quest"]);
  assert.deepEqual(await titles(bob), []);
  assert.equal((await h.call(bob, "GET", `/game/${id}`)).status, 404);
  // The same account in another workspace sees nothing either.
  assert.deepEqual(await titles({ userId: alice.userId, workspaceId: bob.workspaceId }), []);
});

t("row-level security holds for an unfiltered findMany, an interactive transaction and lookups made at once", async (h) => {
  const inBoth = async <T>(who: Person, fn: () => Promise<T>) => h.as(who, () => runInWorkspace(who.workspaceId, async () => await fn()));
  const bobsId = await inBoth(bob, async () => {
    const id = newId();
    await db().game.create({ data: { id, userId: bob.userId, workspaceId: bob.workspaceId, title: "Bob Only", updatedAt: new Date() } as never });
    return id;
  });
  const alicesRows = await inBoth(alice, () => db().game.findMany());
  assert.ok(alicesRows.length > 0 && alicesRows.every((g) => g.workspaceId === alice.workspaceId));
  const inTransaction = await inBoth(bob, () => db().$transaction(async (tx) => [await tx.game.findMany(), await tx.game.count()] as const));
  assert.deepEqual([inTransaction[0].map((g) => g.title), inTransaction[1]], [["Bob Only"], 1]);
  const aliceId = alicesRows[0].id;
  const found = await Promise.all([
    inBoth(alice, async () => await db().game.findUnique({ where: { id: aliceId } })),
    inBoth(bob, async () => await db().game.findUnique({ where: { id: bobsId } })),
    inBoth(bob, async () => await db().game.findUnique({ where: { id: aliceId } })),
  ]);
  assert.deepEqual(found.map((g) => g?.title ?? null), ["Alpha Quest", "Bob Only", null]);
  // The compound form only `findUnique` takes still answers.
  const compound = await inBoth(alice, async () => await db().review.findUnique({ where: { userId_gameId: { userId: alice.userId, gameId: aliceId } } }));
  assert.equal(compound, null);
});

t("add_game: proposing writes nothing, confirming adds once, undo takes it back", async () => {
  const who = person();
  const add = writeTool(who, "roninarc.add_game");
  const proposal = await add.propose({ title: "Hollow Probe" });
  assert.match(proposal.description, /Hollow Probe/);
  assert.deepEqual(await titles(who), []);
  const done = await add.run({ title: "Hollow Probe" });
  assert.deepEqual(await titles(who), ["Hollow Probe"]);
  assert.match((await add.propose({ title: "hollow probe" })).description, /already/);
  assert.deepEqual((await add.run({ title: "Hollow Probe" })).result, { changed: false });
  await add.undo(done.undoToken);
  assert.deepEqual(await titles(who), []);
  assert.deepEqual((await readTool(who, "roninarc.recent_activity")).activity, []);
});

t("set_status, log_playtime and remove_game each undo to what was there", async (h) => {
  const who = person();
  await writeTool(who, "roninarc.add_game").run({ title: "Celeste Probe" });
  const game = async () => ((await h.call(who, "GET", "/game")).body.Data as any[])[0];
  const id = (await game()).id ?? (await game())._id;

  const status = writeTool(who, "roninarc.set_status");
  const marked = await status.run({ game: "celeste probe", status: "completed" });
  assert.equal((await game()).progressStatus, "completed");
  await status.undo(marked.undoToken);
  assert.equal((await game()).progressStatus, "plan");

  const log = writeTool(who, "roninarc.log_playtime");
  const logged = await log.run({ game: id, minutes: 45 });
  const minutes = () => h.as(who, () => runInWorkspace(who.workspaceId, async () => (await db().playSession.findMany()).reduce((n, s) => n + s.durationMinutes, 0)));
  assert.equal(await minutes(), 45);
  await log.undo(logged.undoToken);
  assert.equal(await minutes(), 0);

  await h.call(who, "POST", `/notes/${id}`, { content: "keep me" });
  const made = await h.call(who, "POST", "/collection", { name: "Shelf" });
  assert.ok(made.status < 300, JSON.stringify(made.body));
  const shelf = made.body.Data?._id ?? made.body.Data?.id ?? made.body._id;
  assert.ok((await h.call(who, "POST", `/collection/${shelf}/games`, { gameId: id })).status < 300);
  const snapshot = () =>
    h.as(who, () =>
      runInWorkspace(who.workspaceId, async () => ({
        games: (await db().game.findMany()).map((g) => [g.id, g.title, g.progressStatus, g.createdAt.toISOString()]),
        notes: (await db().note.findMany()).map((n) => [n.id, n.content, n.createdAt.toISOString()]),
        shelves: (await db().collection.findMany()).map((c) => c.gameIds),
        dismissed: await db().recommendationFeedback.count(),
      })),
    );
  const before = await snapshot();
  const remove = writeTool(who, "roninarc.remove_game");
  const removed = await remove.run({ game: "Celeste Probe" });
  assert.deepEqual(await titles(who), []);
  await remove.undo(removed.undoToken);
  assert.deepEqual(await snapshot(), before);
});

t("the read tools answer from the library, and without the game database", async () => {
  const who = person();
  await writeTool(who, "roninarc.add_game").run({ title: "Tunic Probe" });
  const found = await readTool(who, "roninarc.search_games", { query: "tunic" });
  assert.deepEqual([found.library.map((g: any) => g.title), found.catalogAvailable], [["Tunic Probe"], false]);
  assert.equal((await readTool(who, "roninarc.suggest_next")).picks[0].title, "Tunic Probe");
  const [latest] = (await readTool(who, "roninarc.recent_activity")).activity;
  assert.deepEqual([latest.title, latest.kind], ["Tunic Probe", "GAME_ADDED"]);
  await assert.rejects(writeTool(who, "roninarc.launch_game").propose({ game: "Tunic Probe" }), /location/);
  await assert.rejects(writeTool(who, "roninarc.set_status").propose({ game: "Nothing Like It", status: "playing" }), /not in your library/);
});

t("list_games lists the library with a status filter, a page limit and the total", async () => {
  const who = person();
  const add = writeTool(who, "roninarc.add_game");
  for (const [title, status] of [["Beta Probe", "playing"], ["Alpha Probe", "plan"], ["Gamma Probe", "completed"], ["Delta Probe", "paused"], ["Epsilon Probe", "plan"]]) {
    await add.run({ title, status });
  }
  const all = await readTool(who, "roninarc.list_games");
  assert.deepEqual([all.total, all.libraryTotal, all.hasMore], [5, 5, false]);
  assert.deepEqual(all.games.map((g: any) => g.title), ["Alpha Probe", "Beta Probe", "Delta Probe", "Epsilon Probe", "Gamma Probe"]);
  assert.deepEqual(Object.keys(all.games[0]).sort(), ["gameId", "status", "title"]);

  const planned = await readTool(who, "roninarc.list_games", { status: "plan" });
  assert.deepEqual([planned.total, planned.libraryTotal, planned.games.map((g: any) => g.title)], [2, 5, ["Alpha Probe", "Epsilon Probe"]]);

  // a page of the library: the total still counts every match
  const first = await readTool(who, "roninarc.list_games", { limit: 2 });
  assert.deepEqual([first.total, first.hasMore, first.games.map((g: any) => g.title)], [5, true, ["Alpha Probe", "Beta Probe"]]);
  const last = await readTool(who, "roninarc.list_games", { limit: 2, offset: 4 });
  assert.deepEqual([last.hasMore, last.games.map((g: any) => g.title)], [false, ["Gamma Probe"]]);

  // the backlog is the app's own: planned and paused games, not the one being played or the finished one
  const backlog = await readTool(who, "roninarc.list_games", { status: "backlog" });
  assert.deepEqual(backlog.games.map((g: any) => g.title), ["Alpha Probe", "Delta Probe", "Epsilon Probe"]);
  assert.equal(backlog.total, 3);

  assert.deepEqual((await readTool(who, "roninarc.list_games", { status: "dropped" })).games, []);
});

t("list_games shows only the caller's own library", async () => {
  const mine = person();
  const theirs = person();
  await writeTool(mine, "roninarc.add_game").run({ title: "Mine Probe" });
  await writeTool(theirs, "roninarc.add_game").run({ title: "Theirs Probe" });
  const listed = await readTool(mine, "roninarc.list_games");
  assert.deepEqual([listed.total, listed.games.map((g: any) => g.title)], [1, ["Mine Probe"]]);
  assert.equal((await readTool(person(), "roninarc.list_games")).total, 0);
});

test("a game has a location when it has its own path or an installed store program", () => {
  assert.equal(hasLaunchLocation({ exePath: "D:\\g\\a.exe", providers: {} }), true);
  assert.equal(hasLaunchLocation({ exePath: "", providers: { steam: { installed: true, executable: "steam://rungameid/10" } } }), true);
  assert.equal(hasLaunchLocation({ exePath: "", providers: { steam: { installed: true } } }), false);
  assert.equal(hasLaunchLocation({ exePath: "", providers: { epic: { installed: false, executable: "x" } } }), false);
  assert.equal(hasLaunchLocation({ exePath: "", providers: {} }), false);
  assert.equal(hasLaunchLocation({ exePath: "", providers: null as never }), false);
});

t("launch_game: proposing starts nothing, a yes asks RoninArc once, and it says only that it asked", async (h) => {
  const who = person();
  const launch = writeTool(who, "roninarc.launch_game");
  await writeTool(who, "roninarc.add_game").run({ title: "Launch Probe" });
  const gameId: string = (await h.call(who, "GET", "/game")).body.Data[0]._id;
  const give = async (exePath: string) => assert.equal((await h.call(who, "PATCH", `/game/${gameId}`, { exePath })).status, 200);
  Object.assign(h.desktop, { present: true, ready: true, failWith: undefined, opened: [] });

  // no location: refused, with what to do
  await assert.rejects(launch.propose({ game: "Launch Probe" }), /Set its location in RoninArc first/);

  await give("D:\\Games\\Probe\\probe.exe");
  const proposal = await launch.propose({ game: "Launch Probe" });
  assert.equal(proposal.description, "Start Launch Probe");
  assert.deepEqual(h.desktop.opened, [], "proposing must not start anything");

  const done = await launch.run({ game: "Launch Probe" });
  assert.deepEqual(h.desktop.opened, [gameId], "RoninArc is asked with the game's id and nothing else");
  assert.equal(done.result.asked, true);
  assert.match(done.result.note, /asked to start Launch Probe/);
  assert.equal(done.undoToken, undefined, "a started game cannot be undone");

  // RoninArc has never told Hina where it is
  h.desktop.ready = false;
  await assert.rejects(launch.propose({ game: "Launch Probe" }), /Open RoninArc once/);
  h.desktop.ready = true;

  // a game that is not there
  await assert.rejects(launch.propose({ game: "Nothing Like It" }), /not in your library/);

  // a Hina that is not the installed one has no desktop at all
  h.desktop.present = false;
  await assert.rejects(launch.propose({ game: "Launch Probe" }), /own PC/);
  h.desktop.present = true;

  // Hina failing to start the app is an error, not "asked"
  h.desktop.failWith = new Error("spawn failed");
  await assert.rejects(launch.run({ game: "Launch Probe" }));
  h.desktop.failWith = undefined;
  assert.equal(h.desktop.opened.length, 1);
});

t("launch_game only reaches the caller's own games", async (h) => {
  const mine = person();
  const theirs = person();
  await writeTool(theirs, "roninarc.add_game").run({ title: "Theirs Launch Probe" });
  Object.assign(h.desktop, { present: true, ready: true });
  await assert.rejects(writeTool(mine, "roninarc.launch_game").propose({ game: "Theirs Launch Probe" }), /not in your library/);
});

t("a linked store resyncs as a job, and running it twice adds nothing twice", async (h) => {
  const who = person();
  assert.equal((await h.call(who, "POST", "/provider/steam/resync", {})).status, 400);
  await h.as(who, () => runInWorkspace(who.workspaceId, () => profiles().setProvider(who.userId, "steam", { steamId64: "76561190000000000" })));
  for (const run of [1, 2]) {
    const queued = await h.call(who, "POST", "/provider/steam/resync", {});
    assert.equal(queued.status, 202, `run ${run} ${JSON.stringify(queued.body)}`);
  }
  await h.jobs();
  assert.deepEqual(h.failures, []);
  assert.deepEqual(await titles(who), ["Fake Fortress", "Fake Strike"]);
});

t("one person can hold the same Epic item in two workspaces", async (h) => {
  const first = person();
  const second = { userId: first.userId, workspaceId: person().workspaceId };
  const record = [{ catalogItemId: "item-1", appName: "app", sandboxName: "Epic Probe" }];
  for (const who of [first, second, first]) {
    await h.as(who, () => runInWorkspace(who.workspaceId, () => epicLibraryService.saveOwnership(who.userId, record)));
  }
  assert.equal(await h.as(first, () => runInWorkspace(first.workspaceId, async () => await db().epicOwnership.count())), 1);
});

t("health reports the database", async (h) => {
  assert.deepEqual(await h.module.health(), { ok: true });
});
