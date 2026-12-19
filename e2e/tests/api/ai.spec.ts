import { test, expect } from "../../fixtures/test";
import { json } from "../../helpers/api";
import { byName } from "../../fixtures/catalog.mjs";

// The backend runs with MOCK_LLM=true: the "LLM" is a deterministic keyword
// matcher (backend/src/modules/ai/clients/OllamaClient.ts). These tests cover
// everything after the model call -- entity resolution, planning, clarification,
// tool execution and the real side effects in the database.
const shelter = byName("Fallout Shelter");

const chat = async (api: any, message: unknown, client?: { canLaunchGames: boolean }) => {
  const res = await api.post("/ai/chat", client ? { message, client } : { message });
  return { status: res.status(), body: await json(res) };
};

test.describe("AI chat API (/ai/chat)", () => {
  test.describe("input validation", () => {
    for (const [label, message] of [
      ["missing", undefined],
      ["empty", ""],
      ["whitespace-only", "    "],
      ["non-string", 42],
    ] as const) {
      test(`rejects a ${label} message with 400 @negative`, async ({ api }) => {
        const { status, body } = await chat(api, message);
        expect(status).toBe(400);
        expect(body).toEqual({ success: false, message: "Please tell me what you'd like to do." });
      });
    }

    test("requires authentication @negative", async ({ anon }) => {
      expect((await anon.post("/ai/chat", { message: "hi" })).status()).toBe(401);
    });
  });

  test.describe("small talk", () => {
    // The suite's "LLM" is unreachable for anything the mock doesn't match, so
    // these prove greetings are answered without calling the model at all.
    for (const [message, expected] of [
      ["hi", "Hello! I am your RoninArc AI assistant."],
      ["Hello!", "Hello! I am your RoninArc AI assistant."],
      ["thanks", "You're welcome!"],
      ["How are you?", "I'm doing great"],
      ["What can you do?", "I can help you manage your gaming library."],
    ] as const) {
      test(`answers "${message}" even when the LLM is offline @positive`, async ({ api }) => {
        const { status, body } = await chat(api, message);
        expect(status).toBe(200);
        expect(body.success).toBe(true);
        expect(body.message).toContain(expected);
      });
    }

    test("a game title containing 'hi' is not mistaken for a greeting @negative", async ({ api }) => {
      await api.addGame(byName("Hitman"));
      const { body } = await chat(api, "Launch Hitman");
      expect(body.message).not.toContain("Hello! I am your RoninArc AI assistant.");
    });
  });

  test.describe("library actions", () => {
    test("'complete <game>' completes it straight away, no follow-up question @positive", async ({ api }) => {
      const game = await api.addGame(shelter, { progressStatus: "playing" });
      const { status, body } = await chat(api, "complete fallout shelter");
      expect(status).toBe(200);
      expect(body).toMatchObject({ success: true, status: "SUCCESS", message: "I've marked Fallout Shelter as Completed. Congrats on finishing it!" });
      expect((await json(await api.get(`/game/${game._id}`))).Data.progressStatus).toBe("completed");
    });

    test("'rate <game>' creates a review with the requested rating @positive", async ({ api }) => {
      const game = await api.addGame(shelter);
      const { body } = await chat(api, "rate fallout shelter 9");
      // A rated game still on Plan to Play gets an offer to mark it Completed.
      expect(body).toMatchObject({ success: true, message: "I've rated Fallout Shelter 9/10. It's still on Plan to Play. Want me to mark Fallout Shelter as Completed?" });
      expect((await json(await api.get(`/review/${game._id}`))).Data).toMatchObject({ rating: 9 });
    });

    test("'launch <game>' from the desktop app hands the launch back as a client action @positive", async ({ api }) => {
      const game = await api.addGame(shelter);
      const { body } = await chat(api, "launch fallout shelter", { canLaunchGames: true });
      expect(body).toMatchObject({ success: true, message: "Launching Fallout Shelter on your PC." });
      expect(body.clientActions).toEqual([{ type: "launch_game", gameId: game._id, title: "Fallout Shelter" }]);
      // The server never starts a game or a play session itself; the app does, through its normal launch flow.
      expect((await json(await api.get("/play-session/recent"))).Data).toEqual([]);
      expect((await json(await api.get("/activity"))).Data.some((a: any) => a.type === "GAME_LAUNCHED")).toBe(false);
    });

    // "i have started playing god of war 2018... so launch it" marked it Playing and silently dropped the launch.
    for (const message of [
      "i have started playing fallout shelter... so launch it",
      "i started playing fallout shelter, launch it",
      "started fallout shelter and launch it",
      "mark fallout shelter as playing and launch it",
      "started fallout shelter. launch it pls",
    ]) {
      test(`"${message}" marks it Playing AND launches it @positive`, async ({ api }) => {
        const game = await api.addGame(shelter);
        const { body } = await chat(api, message, { canLaunchGames: true });
        expect(body.success).toBe(true);
        expect(body.clientActions).toEqual([{ type: "launch_game", gameId: game._id, title: "Fallout Shelter" }]);
        expect((await json(await api.get(`/game/${game._id}`))).Data.progressStatus).toBe("playing");
      });
    }

    test("a status command with chatter after the name still works without the planner @positive", async ({ api }) => {
      const game = await api.addGame(shelter);
      const { body } = await chat(api, "i started playing fallout shelter, its so good");
      expect(body).toMatchObject({ success: true });
      expect(body.clientActions).toBeUndefined();
      expect((await json(await api.get(`/game/${game._id}`))).Data.progressStatus).toBe("playing");
    });

    for (const [label, client] of [["the web build", { canLaunchGames: false }], ["a client that doesn't say", undefined]] as const) {
      test(`'launch <game>' from ${label} explains it needs the desktop app and changes nothing @negative`, async ({ api }) => {
        await api.addGame(shelter);
        const { body } = await chat(api, "launch fallout shelter", client);
        expect(body).toMatchObject({
          success: true,
          message: "You're using RoninArc in the browser, and launching games needs the RoninArc desktop app, so I can't start Fallout Shelter from here.",
        });
        expect(body.clientActions).toBeUndefined();
        expect((await json(await api.get("/play-session/recent"))).Data).toEqual([]);
      });
    }

    test("removing a game that is not in the library changes nothing @negative", async ({ api }) => {
      const other = await api.addGame(byName("Celeste"));
      const { status, body } = await chat(api, "remove fallout shelter");
      expect(status).toBe(200);
      expect(body.message).toContain("isn't in your library");
      expect((await json(await api.get("/game"))).Data.map((g: any) => g.title)).toEqual(["Celeste"]);
      expect((await json(await api.get(`/game/${other._id}`))).Data.progressStatus).toBe("plan");
    });

    test("completing a game you don't have yet adds it, then marks it completed @positive", async ({ api }) => {
      await api.addGame(byName("Celeste"));
      // The mock model leaves out the status, so the assistant adds the game and then asks for it.
      const { body } = await chat(api, "complete fallout shelter");
      expect(body.message).toContain("I've added Fallout Shelter to your library");
      await chat(api, "completed");
      const library = (await json(await api.get("/game"))).Data;
      expect(library.find((g: any) => g.title === "Fallout Shelter")?.progressStatus).toBe("completed");
      expect(library.find((g: any) => g.title === "Celeste")?.progressStatus).toBe("plan");
    });
  });

  test.describe("recommendations", () => {
    test("'what should I play next?' recommends from the backlog with reasons @positive", async ({ api }) => {
      const hk = await api.addGame(byName("Hollow Knight"), { progressStatus: "completed" });
      await api.put(`/review/${hk._id}`, { rating: 9 });
      await api.addGame(byName("Celeste"));

      const { status, body } = await chat(api, "What should I play next?");
      expect(status).toBe(200);
      expect(body.success, body.message).toBe(true);
      expect(body.message).toContain("From your library, I'd play next:\n- **Celeste**");
      expect(body.message).toContain("Same series as Hollow Knight");
    });

    test("'recommend something like <game>' focuses on that game's genres @positive", async ({ api }) => {
      await api.addGame(byName("Hades"), { progressStatus: "completed" });
      await api.addGame(byName("Elden Ring"));
      await api.addGame(byName("Stardew Valley"));
      const { body } = await chat(api, "recommend something like Hades");
      expect(body.success, body.message).toBe(true);
      expect(body.message).toContain("Elden Ring");
      expect(body.message).not.toContain("Stardew Valley");
    });

    test("'anything i could beat this weekend?' is a recommendation and skips long games @positive", async ({ api }) => {
      await api.addGame(byName("Elden Ring"));
      const { body } = await chat(api, "anything i could beat this weekend?");
      expect(body.success, body.message).toBe(true);
      expect(body.message).not.toContain("Elden Ring");
    });

    test("with nothing to go on it says how to get better picks @negative", async ({ api }) => {
      for (const [name, status] of [["Hades", "playing"], ["Celeste", "completed"]] as const) {
        await api.addGame(byName(name), { progressStatus: status });
      }
      const { body } = await chat(api, "suggest a racing game");
      expect(body.success).toBe(true);
      expect(body.message).toContain("I don't have any recommendations matching Racing yet");
    });
  });

  test.describe("collections", () => {
    test("creates a collection and adds a game to it @positive", async ({ api }) => {
      const game = await api.addGame(shelter);
      const created = await chat(api, "create an rpg collection");
      expect(created.body.success, created.body.message).toBe(true);
      let collections = (await json(await api.get("/collection"))).Data;
      expect(collections.map((c: any) => c.name)).toEqual(["RPG Collection"]);

      const added = await chat(api, "add fallout shelter to my rpg collection");
      expect(added.body.success, added.body.message).toBe(true);
      collections = (await json(await api.get("/collection"))).Data;
      expect(collections[0].gameIds.map((g: any) => g._id)).toEqual([game._id]);
    });

    // Reported 2026-11-08: the model planned only the new collection, so nothing went in it.
    test("'create a collection called X and add all the X games' fills it with that series @positive", async ({ api }) => {
      const base = byName("Hades");
      const titles = ["God of War", "God of War II", "God of War III", "God of War Ragnarök"];
      for (const [i, title] of titles.entries()) await api.addGame(base, { title, igdbId: 990000 + i, allowDuplicate: true });
      await api.addGame(byName("Celeste"));
      const { status, body } = await chat(
        api,
        "i have added some god of war so create an collection called god of war and all the god of war games i have in my library to that collection",
      );
      expect(status).toBe(200);
      expect(body.message).toContain('I\'ve created the collection "God of War"');
      expect(body.message).toContain('to your collection "God of War"');
      for (const title of titles) expect(body.message).toContain(title);
      expect(body.message).not.toContain("Celeste");
      const collections = (await json(await api.get("/collection"))).Data;
      expect(collections).toHaveLength(1);
      expect(collections[0].gameIds.map((g: any) => g.title).sort()).toEqual([...titles].sort());
    });

    // Reported 2026-11-09: the user owns God of War (2005) and God of War (2018); only one went in,
    // and the reply said it "wasn't sure which game" although nothing was left out.
    test("'put all my god of war games in X' puts in both games called God of War @positive", async ({ api }) => {
      const base = byName("Hades");
      const titles = ["God of War", "God of War", "God of War II", "God of War III", "God of War Ragnarök"];
      const ids: string[] = [];
      for (const [i, title] of titles.entries()) ids.push((await api.addGame(base, { title, igdbId: 990100 + i, allowDuplicate: true }))._id);
      await api.addGame(byName("Celeste"));
      await api.post("/collection", { name: "God of War" });
      const { status, body } = await chat(api, "put all my god of war games in the god of war collection");
      expect(status).toBe(200);
      expect(body.message).toContain('to your collection "God of War"');
      expect(body.message).not.toMatch(/wasn't sure/i);
      const collections = (await json(await api.get("/collection"))).Data;
      expect(collections[0].gameIds.map((g: any) => g._id).sort()).toEqual([...ids].sort());
    });

    // Reported 2026-11-09: "Batman Arkham City" was taken for the owned River City Girls (one shared
    // word), so it was never added, and the collection steps stopped at "Did you mean Arkham Knight?".
    test("adding a game that shares one word with an owned game still adds it, then fills the new collection @positive", async ({ api }) => {
      await api.addGame(byName("Hades"), { title: "Knight Squad", igdbId: 990200 });
      const { status, body } = await chat(api, "add hollow knight to my library and create a platformers collection and put it in there");
      expect(status).toBe(200);
      expect(body.message).not.toMatch(/did you mean/i);
      const library = (await json(await api.get("/game"))).Data;
      const titles = (library.games ?? library).map((g: any) => g.title);
      expect(titles).toContain("Hollow Knight");
      const collections = (await json(await api.get("/collection"))).Data;
      expect(collections.map((c: any) => c.name)).toEqual(["Platformers"]);
      expect(collections[0].gameIds.map((g: any) => g.title)).toEqual(["Hollow Knight"]);
    });

    // One unclear game used to stop the whole request: not even the collection was made.
    test("an unclear game doesn't stop the clear steps; only it is asked about @positive", async ({ api }) => {
      const base = byName("Hades");
      await api.addGame(base, { title: "Batman: Arkham Asylum", igdbId: 990300 });
      await api.addGame(base, { title: "Batman: Arkham City", igdbId: 990301 });
      const celeste = await api.addGame(byName("Celeste"));

      // "batman arkham" could be either one.
      const ask = await chat(api, "make a collection called mixed bag and put celeste and batman arkham in it");
      expect(ask.status).toBe(200);
      expect(ask.body.status, ask.body.message).toBe("CLARIFICATION_REQUIRED");
      expect(ask.body.message).toContain('I\'ve created the collection "Mixed Bag"');
      expect(ask.body.message).toContain('Celeste to your collection "Mixed Bag"');
      let collections = (await json(await api.get("/collection"))).Data;
      expect(collections.map((c: any) => c.name)).toEqual(["Mixed Bag"]);
      expect(collections[0].gameIds.map((g: any) => g._id)).toEqual([celeste._id]);

      // Answering runs only the unclear part: no second "created", no error about the collection existing.
      const option = ask.body.clarificationRequest.options.find((o: any) => o.label === "Batman: Arkham Asylum") ?? ask.body.clarificationRequest.options[0];
      const answer = await chat(api, option.label);
      expect(answer.body.success, answer.body.message).toBe(true);
      expect(answer.body.message).not.toMatch(/created|already exists/i);
      collections = (await json(await api.get("/collection"))).Data;
      expect(collections).toHaveLength(1);
      expect(collections[0].gameIds).toHaveLength(2);
    });

    test("'all my steam games' is not a series, so nothing extra goes in @negative", async ({ api }) => {
      await api.addGame(byName("Hades"));
      const { body } = await chat(api, "create a collection called favs and add all my steam games to it");
      const collections = (await json(await api.get("/collection"))).Data;
      expect(body.message).toContain('"Favs"');
      expect(collections[0].gameIds).toEqual([]);
    });

    test("'what's in <collection>?' lists its games from the data, no model needed @positive", async ({ api }) => {
      const game = await api.addGame(shelter);
      const col = (await json(await api.post("/collection", { name: "Cozy Nights" }))).Data;
      await api.post(`/collection/${col._id}/games`, { gameId: game._id });
      const { body } = await chat(api, "what's in cozy nights?");
      expect(body).toMatchObject({ success: true, message: "**Cozy Nights** has 1 game:\n- Fallout Shelter" });
    });

    test("'mark all the games in this collection as completed' changes every game in it @positive", async ({ api }) => {
      const col = (await json(await api.post("/collection", { name: "Mixed" }))).Data;
      const a = await api.addGame(shelter);
      const b = await api.addGame(byName("Celeste"));
      await api.addGame(byName("Hitman"));
      await api.post(`/collection/${col._id}/games`, { gameId: a._id });
      await api.post(`/collection/${col._id}/games`, { gameId: b._id });
      await chat(api, "what's in mixed?");
      const { body } = await chat(api, "mark all the games in this collection as completed");
      expect(body.success).toBe(true);
      const games = (await json(await api.get("/game"))).Data;
      const list = games.games ?? games;
      expect(list.filter((g: any) => g.progressStatus === "completed").map((g: any) => g.title).sort()).toEqual([a.title, b.title].sort());
    });

    test("'read me my notes for <game>' reads them and saves nothing @positive", async ({ api }) => {
      const game = await api.addGame(shelter);
      await api.post(`/notes/${game._id}`, { content: "build the power room first" });
      const { body } = await chat(api, "read me my notes for fallout shelter");
      expect(body).toMatchObject({ success: true, message: "Your note on Fallout Shelter:\n- build the power room first" });
      expect((await json(await api.get(`/notes/${game._id}`))).Data).toHaveLength(1);
    });

    test("two questions in one message both get answered @positive", async ({ api }) => {
      const game = await api.addGame(shelter);
      const col = (await json(await api.post("/collection", { name: "Soulslikes" }))).Data;
      await api.post(`/collection/${col._id}/games`, { gameId: game._id });
      const { body } = await chat(api, "whats in my soulslike collection rn? and did i write any notes on fallout shelter");
      expect(body.message).toBe("**Soulslikes** has 1 game:\n- Fallout Shelter\n\nYou haven't written any notes on Fallout Shelter yet.");
    });

    test("an empty collection says so instead of inventing games @negative", async ({ api }) => {
      await api.post("/collection", { name: "Cozy Nights" });
      const { body } = await chat(api, "what's in cozy nights");
      expect(body.message).toBe("**Cozy Nights** is empty right now.");
    });
  });

  test.describe("resilience", () => {
    test("an LLM outage is refused with a clear error and the server keeps serving @negative", async ({ api }) => {
      await api.addGame(shelter);
      // No mock rule matches this, so the client falls through to a "live"
      // Ollama call against an unreachable port.
      const res = await api.post("/ai/chat", { message: "zxqv blorp" });
      expect(res.status()).toBe(503);
      const body = await json(res);
      expect(body).toMatchObject({ success: false, offline: true });
      expect(body.message).toContain("The AI assistant is offline right now");
      expect(body.message).not.toContain("127.0.0.1");

      expect((await api.get("/health")).status()).toBe(200);
      const after = await chat(api, "rate fallout shelter 9");
      expect(after.body.success, after.body.message).toBe(true);
    });

    test("concurrent requests from one user are serialised, not corrupted @positive", async ({ api }) => {
      const a = await api.addGame(shelter);
      const b = await api.addGame(byName("Cyberpunk 2077"));
      const results = await Promise.all(
        ["rate fallout shelter 9", "launch cyberpunk 2077"].map((m) => chat(api, m, { canLaunchGames: true })),
      );
      for (const r of results) expect(r.body.success, r.body.message).toBe(true);
      expect((await json(await api.get(`/review/${a._id}`))).Data.rating).toBe(9);
      expect(results[1].body.clientActions).toEqual([{ type: "launch_game", gameId: b._id, title: "Cyberpunk 2077" }]);
    });
  });
});

// Behaviour added after the gamer playtest (2026-10-15). The mock model maps
// phrases to intents; these check what the app then does with them.
test.describe("AI chat API: everyday requests", () => {
  test("'pause <game>' sets the status to Paused and names the game @positive", async ({ api }) => {
    const game = await api.addGame(shelter, { progressStatus: "playing" });
    const { body } = await chat(api, "pause fallout shelter, taking a break");
    expect(body).toMatchObject({ success: true, message: "I've marked Fallout Shelter as Paused." });
    expect((await json(await api.get(`/game/${game._id}`))).Data.progressStatus).toBe("paused");
  });

  test("library questions are answered from the library, not searched as titles @positive", async ({ api }) => {
    await api.addGame(shelter, { progressStatus: "playing" });
    await api.addGame(byName("Celeste"), { progressStatus: "plan" });
    await api.addGame(byName("Hades"), { progressStatus: "completed" });

    const backlog = await chat(api, "what's in my backlog?");
    expect(backlog.body.success).toBe(true);
    expect(backlog.body.message).toBe("You have 1 game in your backlog:\n\n**Planned** (1)\n- Celeste");

    const counts = await chat(api, "how many games do i have and how many have i finished?");
    expect(counts.body.message).toContain("You have 3 games: 1 playing, 1 plan to play, 1 completed.");
  });

  test("'buy <game>' is refused instead of adding it @negative", async ({ api }) => {
    const { body } = await chat(api, "can u buy hades 2 for me on steam");
    expect(body.success).toBe(true);
    expect(body.message).toContain("I can't buy games");
    expect((await json(await api.get("/game"))).Data).toEqual([]);
  });

  test("a general gaming question gets an answer, not the greeting @positive", async ({ api }) => {
    const { body } = await chat(api, "is elden ring too hard for a beginner?");
    // Real questions get a fresh answer from the model (answer mode).
    expect(body.message).toBe("Mock answer about: is elden ring too hard for a beginner?");
    expect(body.message).not.toContain("Hello! I am your RoninArc AI assistant");
  });

  test("'I finished <game>' for a game not in the library adds it, then marks it completed @positive", async ({ api }) => {
    const { body } = await chat(api, "I finished celeste last night!!");
    expect(body.success, body.message).toBe(true);
    expect(body.message).toContain("Celeste");
    expect(body.message).toContain("Completed");
    const library = (await json(await api.get("/game"))).Data;
    expect(library.map((g: any) => [g.title, g.progressStatus])).toEqual([["Celeste", "completed"]]);
  });

  test("'it' after adding a game means that game, not the one before @positive", async ({ api }) => {
    const shelterGame = await api.addGame(shelter);
    await chat(api, "rate fallout shelter 9");
    await chat(api, "I finished celeste");
    const { body } = await chat(api, "rate it 10");
    expect(body.message).toBe("I've rated Celeste 10/10.");
    expect((await json(await api.get(`/review/${shelterGame._id}`))).Data.rating).toBe(9);
  });

  test("removing a game asks first; 'yes' removes it @positive", async ({ api }) => {
    const game = await api.addGame(shelter);
    const ask = await chat(api, "remove fallout shelter");
    expect(ask.body).toMatchObject({ success: false, status: "CONFIRMATION_REQUIRED" });
    // No review or notes written, so nothing extra to warn about.
    expect(ask.body.message).toBe("Remove Fallout Shelter from your library?");
    expect(ask.body.clarificationRequest.options.map((o: any) => o.label)).toEqual(["Yes, remove it", "No, keep it"]);
    expect((await api.get(`/game/${game._id}`)).status()).toBe(200);

    const yes = await chat(api, "Yes, remove it");
    expect(yes.body.success, yes.body.message).toBe(true);
    expect((await json(await api.get("/game"))).Data).toEqual([]);
  });

  test("'no' keeps the game, and an unrelated reply drops the pending removal @negative", async ({ api }) => {
    const game = await api.addGame(shelter);
    await chat(api, "remove fallout shelter");
    const no = await chat(api, "No, keep it");
    expect(no.body).toMatchObject({ success: true, message: "Okay, I kept Fallout Shelter in your library." });

    await chat(api, "remove fallout shelter");
    await chat(api, "what's in my backlog?");
    const lateYes = await chat(api, "yes");
    expect(lateYes.body.message).not.toContain("removed");
    expect((await api.get(`/game/${game._id}`)).status()).toBe(200);
  });
});

// Round 3 of the gamer playtest: real answers, the right game, every game.
test.describe("AI chat API: questions, targets and multi-game requests", () => {
  test("a general gaming question gets an answer, not a library readout @positive", async ({ api }) => {
    await api.addGame(byName("Hollow Knight"), { progressStatus: "completed" });
    const { body } = await chat(api, "whats the difference between a roguelike and a roguelite");
    expect(body.success).toBe(true);
    expect(body.message).toBe("Mock answer about: whats the difference between a roguelike and a roguelite");
  });

  test("'remove the last game I added' targets the newest game, after confirming @positive", async ({ api }) => {
    await api.addGame(shelter);
    await api.addGame(byName("Celeste"));
    const { body } = await chat(api, "remove the last game i added");
    expect(body.status).toBe("CONFIRMATION_REQUIRED");
    expect(body.message).toContain("Remove Celeste from your library?");
  });
});

// Round 2 of the gamer playtest: the assistant must never change something it
// wasn't asked to change.
test.describe("AI chat API: only changes what the user asked for", () => {
  test("a keyboard mash changes nothing, even if the model guesses a game @negative", async ({ api }) => {
    const game = await api.addGame(byName("Hades"), { progressStatus: "plan" });
    const { body } = await chat(api, "asdfgh");
    expect(body.message).toBe("I'm not sure what you'd like me to change, so I left everything as it is. Could you say it another way?");
    expect((await json(await api.get(`/game/${game._id}`))).Data.progressStatus).toBe("plan");
  });

  test("asking what you rated a game answers it and keeps the review text @positive", async ({ api }) => {
    const game = await api.addGame(byName("Hades"), { progressStatus: "completed" });
    await api.put(`/review/${game._id}`, { rating: 9, reviewText: "Tight combat" });
    const { body } = await chat(api, "what did i rate hades?");
    expect(body.message).toBe('You rated Hades 9/10 -- "Tight combat"');
    expect((await json(await api.get(`/review/${game._id}`))).Data).toMatchObject({ rating: 9, reviewText: "Tight combat" });
  });

  test("rating a game by chat keeps the review text already written @positive", async ({ api }) => {
    const game = await api.addGame(shelter);
    await api.put(`/review/${game._id}`, { rating: 6, reviewText: "Good on the bus" });
    await chat(api, "rate fallout shelter 9");
    expect((await json(await api.get(`/review/${game._id}`))).Data).toMatchObject({ rating: 9, reviewText: "Good on the bus" });
  });
});

// Round 4 of the gamer playtest: "Clear" has to make the assistant forget, too.
test.describe("AI conversation reset (/ai/reset)", () => {
  test("requires authentication @negative", async ({ anon }) => {
    expect((await anon.post("/ai/reset")).status()).toBe(401);
  });

  test("drops a pending removal: 'yes' after Clear removes nothing @negative", async ({ api }) => {
    const game = await api.addGame(shelter);
    expect((await chat(api, "remove fallout shelter")).body.status).toBe("CONFIRMATION_REQUIRED");

    const reset = await api.post("/ai/reset");
    expect(reset.status()).toBe(200);
    expect(await json(reset)).toEqual({ Status: "Success", Message: "Conversation cleared" });

    await chat(api, "Yes, remove it");
    expect((await api.get(`/game/${game._id}`)).status()).toBe(200);
  });

  test("ignores page ids that aren't ids @negative", async ({ api }) => {
    await api.addGame(shelter);
    const res = await api.post("/ai/chat", { message: "hi", client: { pageGameId: "{$ne:1}", pageCollectionId: 42 } });
    expect(res.status()).toBe(200);
  });
});

// Round 6 of the gamer playtest: no silent changes for things the assistant can't do,
// and questions answered from what the app already knows.
test.describe("AI chat API: round 6", () => {
  test("a reminder request changes nothing and says so @negative", async ({ api }) => {
    const game = await api.addGame(shelter, { progressStatus: "plan" });
    const { body } = await chat(api, "remind me on friday to play fallout shelter with the boys");
    expect(body.message).toMatch(/^I can't set reminders yet/);
    expect((await json(await api.get(`/game/${game._id}`))).Data.progressStatus).toBe("plan");
    expect((await json(await api.get("/collection"))).Data).toEqual([]);
  });

  test("'undo' is refused honestly @negative", async ({ api }) => {
    const { body } = await chat(api, "undo the last thing you did");
    expect(body.message).toMatch(/^There's nothing I can undo right now/);
  });

  test("a collection can be deleted from chat, after a yes @positive", async ({ api }) => {
    const game = await api.addGame(shelter);
    const col = (await json(await api.post("/collection", { name: "Outer Wilds" }))).Data;
    await api.post(`/collection/${col._id}/games`, { gameId: game._id });
    const ask = await chat(api, "delete the whole collection called Outer Wilds");
    expect(ask.body).toMatchObject({ status: "CONFIRMATION_REQUIRED", message: 'Delete the collection "Outer Wilds"? The game in it stays in your library.' });
    expect((await json(await api.get("/collection"))).Data).toHaveLength(1);
    const yes = await chat(api, "yes");
    expect(yes.body).toMatchObject({ success: true, message: 'I\'ve deleted the collection "Outer Wilds".' });
    expect((await json(await api.get("/collection"))).Data).toEqual([]);
    expect((await api.get(`/game/${game._id}`)).status()).toBe(200);
  });

  test("'no' keeps the collection @negative", async ({ api }) => {
    await api.post("/collection", { name: "Soulslikes" });
    await chat(api, "delete my soulslikes collection");
    const no = await chat(api, "no");
    expect(no.body.message).toBe('Okay, I kept the collection "Soulslikes".');
    expect((await json(await api.get("/collection"))).Data).toHaveLength(1);
  });

  test("a collection can be renamed from chat @positive", async ({ api }) => {
    await api.post("/collection", { name: "Soulslikes" });
    const { body } = await chat(api, "rename soulslikes to Hard Games");
    expect(body.message).toBe('I\'ve renamed the collection "Soulslikes" to "Hard Games".');
    expect((await json(await api.get("/collection"))).Data[0].name).toBe("Hard Games");
  });

  test("answering 'which collection should I rename?' with a name completes the rename @positive", async ({ api }) => {
    await api.post("/collection", { name: "Arkham" });
    await api.post("/collection", { name: "Batman" });
    const ask = await chat(api, "rename this collection to Batman Arkham");
    expect(ask.body.message).toMatch(/^Which collection should I rename\?/);
    const { body } = await chat(api, "arkham");
    expect(body.message).toBe('I\'ve renamed the collection "Arkham" to "Batman Arkham".');
    expect((await json(await api.get("/collection"))).Data.map((c: any) => c.name).sort()).toEqual(["Batman", "Batman Arkham"]);
  });

  test("'what did i write about gta?' finds the review and notes by shorthand @positive", async ({ api }) => {
    const game = await api.addGame(byName("Grand Theft Auto V"));
    await api.put(`/review/${game._id}`, { rating: 8.5, reviewText: "heists are great" });
    await api.post(`/notes/${game._id}`, { content: "finish the big score" });
    const { body } = await chat(api, "what did i write about gta? any notes?");
    expect(body.message).toBe('Your review of Grand Theft Auto V: 8.5/10 -- "heists are great"\n\nYour note on Grand Theft Auto V:\n- finish the big score');
  });

  test("'how long is <game>' answers with the average playtime @positive", async ({ api }) => {
    await api.addGame(shelter);
    const { body } = await chat(api, "how long is fallout shelter to beat?");
    expect(body.message).toBe("Fallout Shelter takes about 20 hours to finish, going by what players report.");
  });

  test("'any co-op games in my library' reads the games' tags @positive", async ({ api }) => {
    await api.addGame(byName("Stardew Valley"));
    await api.addGame(byName("Elden Ring"));
    await api.addGame(byName("Hollow Knight"));
    const { body } = await chat(api, "yo any coop games in my library i can play w my gf? she's not into hard stuff");
    expect(body.message).toBe("Laid-back games in your library with co-op:\n- Stardew Valley");
  });

  test("'whats my fav game and what am i playing rn' answers both @positive", async ({ api }) => {
    const hk = await api.addGame(byName("Hollow Knight"), { progressStatus: "completed" });
    await api.put(`/review/${hk._id}`, { rating: 10 });
    await api.addGame(byName("Hades"), { progressStatus: "playing" });
    const { body } = await chat(api, "whats my fav game so far and what am i playing rn");
    expect(body.message).toBe("Your favourite so far is Hollow Knight, rated 10/10.\n\nYou're playing Hades.");
  });
});

// Round 7 of the gamer playtest: a question must never change anything.
test.describe("AI chat API: round 7", () => {
  test("'should i play X or Y first' answers and changes nothing @negative", async ({ api }) => {
    const elden = await api.addGame(byName("Elden Ring"), { progressStatus: "plan" });
    const { body } = await chat(api, "should i play elden ring or hollow knight first");
    expect(body.message).toBe("Mock answer about: should i play elden ring or hollow knight first");
    expect((await json(await api.get(`/game/${elden._id}`))).Data.progressStatus).toBe("plan");
  });

  test("'is this one worth it?' on a game page is about that game @positive", async ({ api }) => {
    const game = await api.addGame(byName("Hollow Knight"));
    const res = await api.post("/ai/chat", { message: "is this one worth it?", client: { pageGameId: game._id } });
    expect((await json(res)).message).toBe("Mock answer about: is Hollow Knight worth it?");
  });

  test("'highest rated and how many have i finished' answers both @positive", async ({ api }) => {
    const hk = await api.addGame(byName("Hollow Knight"), { progressStatus: "completed" });
    await api.put(`/review/${hk._id}`, { rating: 9 });
    await api.addGame(byName("Hades"), { progressStatus: "playing" });
    const { body } = await chat(api, "whats my highest rated game and how many have i finished");
    expect(body.message).toBe("Your favourite so far is Hollow Knight, rated 9/10.\n\nYou have 1 game finished, out of 2 games in your library.");
  });
});

// Round 8 of the gamer playtest: never lose what the user wrote.
test.describe("AI chat API: round 8", () => {
  test("re-rating keeps a review the user wrote by hand @negative", async ({ api }) => {
    const game = await api.addGame(shelter, { progressStatus: "completed" });
    await api.put(`/review/${game._id}`, { rating: 8, reviewText: "Got stuck at the raiders, still great" });
    const { body } = await chat(api, "rate fallout shelter 9 it was amazing");
    expect(body.message).toContain("I kept the review you'd already written");
    expect((await json(await api.get(`/review/${game._id}`))).Data).toMatchObject({ rating: 9, reviewText: "Got stuck at the raiders, still great" });
  });

  test("'change my review on it to: ...' replaces the text and keeps the score @positive", async ({ api }) => {
    const game = await api.addGame(shelter, { progressStatus: "completed" });
    await api.put(`/review/${game._id}`, { rating: 9, reviewText: "old text" });
    const { body } = await chat(api, "change my review on fallout shelter to: gorgeous and brutal. keep the 9");
    expect(body.message).toBe('I\'ve updated your review of Fallout Shelter: 9/10 -- "gorgeous and brutal".');
    expect((await json(await api.get(`/review/${game._id}`))).Data).toMatchObject({ rating: 9, reviewText: "gorgeous and brutal" });
  });

  test("rating a game still on Plan to Play offers to mark it Completed; 'yes' does it @positive", async ({ api }) => {
    const game = await api.addGame(shelter, { progressStatus: "plan" });
    const { body } = await chat(api, "rate fallout shelter 9");
    expect(body.message).toContain("Want me to mark Fallout Shelter as Completed?");
    const yes = await chat(api, "yes");
    expect(yes.body.message).toBe("I've marked Fallout Shelter as Completed.");
    expect((await json(await api.get(`/game/${game._id}`))).Data.progressStatus).toBe("completed");
  });

  test("'whats my average rating' is answered from the data @positive", async ({ api }) => {
    const a = await api.addGame(shelter, { progressStatus: "completed" });
    const b = await api.addGame(byName("Hades"), { progressStatus: "completed" });
    await api.put(`/review/${a._id}`, { rating: 6 });
    await api.put(`/review/${b._id}`, { rating: 9 });
    const { body } = await chat(api, "how many games do i have total and whats my average rating");
    expect(body.message).toBe("You have 2 games: 2 completed.\n\nYour average rating is 7.5/10 across 2 rated games.");
  });

  test("removing a game keeps it out of recommendations @negative", async ({ api }) => {
    const game = await api.addGame(byName("Hades"));
    await api.delete(`/game/${game._id}`);
    const recs = (await json(await api.get("/recommendations?type=discover&limit=20"))).Data;
    expect(recs.discover.map((r: any) => r.title)).not.toContain("Hades");
  });
});

// Round 9 of the gamer playtest.
test.describe("AI chat API: round 9", () => {
  test("'yeah do it, and add hades' takes the offer and does the rest @positive", async ({ api }) => {
    await api.addGame(byName("Elden Ring"));
    const made = await chat(api, "create a soulslike collection");
    expect(made.body.message).toContain("Want me to add Elden Ring to it? It fits.");
    const { body } = await chat(api, "yeah do it, and add hades");
    expect(body.message).toContain('I\'ve added Elden Ring to your collection');
    expect(body.message).toContain("Hades");
    const col = (await json(await api.get("/collection"))).Data[0];
    expect(col.gameIds.map((g: any) => g.title)).toEqual(["Elden Ring"]);
    expect((await json(await api.get("/game"))).Data.map((g: any) => g.title)).toContain("Hades");
  });

  test("'what did i rate this one again' on a game page reads the rating @positive", async ({ api }) => {
    const game = await api.addGame(byName("Stardew Valley"), { progressStatus: "playing" });
    await api.put(`/review/${game._id}`, { rating: 9.5, reviewText: "Lost 200 hours" });
    const res = await api.post("/ai/chat", { message: "what did i rate this one again", client: { pageGameId: game._id } });
    expect((await json(res)).message).toBe('You rated Stardew Valley 9.5/10 -- "Lost 200 hours"');
  });
});

// Round 10 of the gamer playtest.
test.describe("AI chat API: round 10", () => {
  test("'yeah do it' accepts the assistant's own offer @positive", async ({ api }) => {
    const game = await api.addGame(shelter, { progressStatus: "plan" });
    await chat(api, "rate fallout shelter 9");
    const { body } = await chat(api, "yeah do it");
    expect(body.message).toBe("I've marked Fallout Shelter as Completed.");
    expect((await json(await api.get(`/game/${game._id}`))).Data.progressStatus).toBe("completed");
  });

  test("'pause <game> im taking a break' needs no model @positive", async ({ api }) => {
    const game = await api.addGame(byName("Hades"), { progressStatus: "playing" });
    const { body } = await chat(api, "pause hades im taking a break from it");
    expect(body.message).toBe("I've marked Hades as Paused.");
    expect((await json(await api.get(`/game/${game._id}`))).Data.progressStatus).toBe("paused");
  });

  test("'rate <game> 9 it was amazing' saves the rating and comment without the model @positive", async ({ api }) => {
    const game = await api.addGame(byName("Hollow Knight"), { progressStatus: "completed" });
    const { body } = await chat(api, "rate hollow knight 9 it was amazing");
    expect(body.success, body.message).toBe(true);
    expect((await json(await api.get(`/review/${game._id}`))).Data).toMatchObject({ rating: 9, reviewText: "it was amazing" });
  });
});

// Round 11 of the gamer playtest: put mistakes right.
test.describe("AI chat API: round 11", () => {
  test("'undo that' puts back the last status and rating @positive", async ({ api }) => {
    const game = await api.addGame(shelter, { progressStatus: "plan" });
    await chat(api, "rate fallout shelter 9");
    await chat(api, "no");
    const { body } = await chat(api, "undo that");
    expect(body.message).toBe("I've undone that. Fallout Shelter: rating removed.");
    expect((await json(await api.get(`/review/${game._id}`))).Data).toBeNull();
  });

  test("'no, i said X not Y' undoes the change on Y @positive", async ({ api }) => {
    await api.addGame(byName("Hades"), { progressStatus: "plan" });
    const wrong = await api.addGame(shelter, { progressStatus: "plan" });
    await chat(api, "pause fallout shelter");
    const { body } = await chat(api, "wtf no, i said hades not fallout shelter");
    expect(body.message).toBe("Sorry about that. I've undone that. Fallout Shelter: status back to Plan to Play. What should I do for Hades?");
    expect((await json(await api.get(`/game/${wrong._id}`))).Data.progressStatus).toBe("plan");
  });

  test("asking about a collection that doesn't exist says so @negative", async ({ api }) => {
    await api.post("/collection", { name: "Soulslikes" });
    const { body } = await chat(api, "whats in my git gud collection");
    expect(body.message).toBe('I couldn\'t find a collection called "git gud". Your collections: "Soulslikes".');
  });
});

// Round 12 of the gamer playtest.
test.describe("AI chat API: round 12", () => {
  test("'save that as a note' saves the assistant's answer, not the command @positive", async ({ api }) => {
    const game = await api.addGame(shelter);
    await chat(api, "whats the difference between a roguelike and a roguelite");
    const { body } = await chat(api, 'save that as a note on fallout shelter but also add "check the vault layout"');
    expect(body.message).toBe("I've added that note to Fallout Shelter.");
    const notes = (await json(await api.get(`/notes/${game._id}`))).Data;
    expect(notes[0].content).toBe("Mock answer about: whats the difference between a roguelike and a roguelite\n\ncheck the vault layout");
  });

  test("a reminder that mentions co-op is still answered as a reminder @negative", async ({ api }) => {
    await api.addGame(byName("Stardew Valley"));
    const { body } = await chat(api, "remind me friday 8pm to play stardew coop with my buddy");
    expect(body.message).toMatch(/^I can't set reminders yet/);
  });

  test("putting a game into a collection it's already in says so @negative", async ({ api }) => {
    const game = await api.addGame(shelter);
    const col = (await json(await api.post("/collection", { name: "RPG Collection" }))).Data;
    await api.post(`/collection/${col._id}/games`, { gameId: game._id });
    const { body } = await chat(api, "add fallout shelter to my rpg collection");
    expect(body.message).toContain('Fallout Shelter was already in your collection "RPG Collection".');
  });
});

// Round 13 of the gamer playtest.
test.describe("AI chat API: round 13", () => {
  test("'where did i leave off in <game>' reads the notes @positive", async ({ api }) => {
    const game = await api.addGame(shelter, { progressStatus: "playing" });
    await api.post(`/notes/${game._id}`, { content: "left off building the nuka-cola plant" });
    const { body } = await chat(api, "where did i leave off in fallout shelter again?");
    expect(body.message).toBe("Your note on Fallout Shelter:\n- left off building the nuka-cola plant");
  });

  test("a question with a command tacked on answers and does the command @positive", async ({ api }) => {
    const game = await api.addGame(shelter, { progressStatus: "paused" });
    const { body } = await chat(api, "how long is fallout shelter? thinking of going back to it, unpause it");
    expect(body.message).toContain("Fallout Shelter takes about 20 hours to finish, going by what players report.");
    expect(body.message).toContain("I've marked Fallout Shelter as Playing.");
    expect((await json(await api.get(`/game/${game._id}`))).Data.progressStatus).toBe("playing");
  });

  test("'eh nvm keep it' at a removal card keeps the game @negative", async ({ api }) => {
    const game = await api.addGame(shelter);
    await chat(api, "remove fallout shelter");
    const { body } = await chat(api, "eh nvm keep it, i might play it");
    expect(body.message).toBe("Okay, I kept Fallout Shelter in your library.");
    expect((await api.get(`/game/${game._id}`)).status()).toBe(200);
  });

  test("'undo the X one' only undoes X @positive", async ({ api }) => {
    const hades = await api.addGame(byName("Hades"), { progressStatus: "plan" });
    const shelterGame = await api.addGame(shelter, { progressStatus: "plan" });
    await chat(api, "pause hades");
    const { body } = await chat(api, "wait undo the hades one");
    expect(body.message).toBe("I've undone that. Hades: status back to Plan to Play.");
    expect((await json(await api.get(`/game/${hades._id}`))).Data.progressStatus).toBe("plan");
    expect((await json(await api.get(`/game/${shelterGame._id}`))).Data.progressStatus).toBe("plan");
  });
});

// Round 14 of the gamer playtest.
test.describe("AI chat API: round 14", () => {
  test("'drop X, ... give it a 4' does both @positive", async ({ api }) => {
    const game = await api.addGame(shelter, { progressStatus: "playing" });
    const { body } = await chat(api, "drop fallout shelter, got boring. give it a 4");
    expect(body.message).toContain("Dropped");
    expect((await json(await api.get(`/game/${game._id}`))).Data.progressStatus).toBe("dropped");
    expect((await json(await api.get(`/review/${game._id}`))).Data).toMatchObject({ rating: 4 });
  });

  test("'where was i stuck in X' reads the notes @positive", async ({ api }) => {
    const game = await api.addGame(shelter, { progressStatus: "playing" });
    await api.post(`/notes/${game._id}`, { content: "stuck on the deathclaw raid" });
    const { body } = await chat(api, "where was i stuck in fallout shelter again?");
    expect(body.message).toBe("Your note on Fallout Shelter:\n- stuck on the deathclaw raid");
  });
});

// Round 15 of the gamer playtest.
test.describe("AI chat API: round 15", () => {
  test("a removed game comes back with 'undo that', review and notes included @positive", async ({ api }) => {
    const game = await api.addGame(shelter, { progressStatus: "dropped" });
    await api.put(`/review/${game._id}`, { rating: 4, reviewText: "meh" });
    await api.post(`/notes/${game._id}`, { content: "vault 3 layout" });
    await chat(api, "remove fallout shelter");
    await chat(api, "Yes, remove it");
    expect((await json(await api.get("/game"))).Data).toEqual([]);
    const { body } = await chat(api, "hmm wait undo that");
    expect(body.message).toBe("I've undone that. Fallout Shelter: back in your library with its review and notes.");
    const back = (await json(await api.get("/game"))).Data[0];
    expect(back).toMatchObject({ title: "Fallout Shelter", progressStatus: "dropped" });
    expect((await json(await api.get(`/review/${back._id}`))).Data).toMatchObject({ rating: 4, reviewText: "meh" });
    expect((await json(await api.get(`/notes/${back._id}`))).Data.map((n: any) => n.content)).toEqual(["vault 3 layout"]);
  });

  test("'add X back' adds X, not a game called 'X back' @positive", async ({ api }) => {
    const { body } = await chat(api, "add hades back");
    expect(body.message).toContain("Hades");
    expect((await json(await api.get("/game"))).Data.map((g: any) => g.title)).toEqual(["Hades"]);
  });
});

test.describe("AI chat: store syncs and folder scans", () => {
  for (const message of ["sync my steam library", "can you resync steam?", "import my steam games"]) {
    test(`"${message}" without Steam connected points to Settings @negative`, async ({ api }) => {
      const { body } = await chat(api, message, { canLaunchGames: true });
      expect(body.message).toContain("no Steam account connected");
      expect(body.message).toContain("Settings → Providers");
    });
  }

  test("'sync steam and epic' with neither connected says so @negative", async ({ api }) => {
    const { body } = await chat(api, "sync steam and epic");
    expect(body.message).toContain("Steam account connected");
  });

  test("'scan my game folders' from the PC app asks the app to scan @positive", async ({ api }) => {
    const { body } = await chat(api, "scan my game folders", { canLaunchGames: true });
    expect(body).toMatchObject({ success: true, clientActions: [{ type: "scan_folders" }] });
  });

  test("'scan my game folders' on the web says it needs the PC app @negative", async ({ api }) => {
    const { body } = await chat(api, "scan my game folders", { canLaunchGames: false });
    expect(body.message).toContain("needs the RoninArc PC app");
    expect(body.clientActions).toBeUndefined();
  });
});
