import { test, expect } from "../../fixtures/test";
import { CLOUD_URL, API_URL } from "../../env";
import { CATALOG } from "../../fixtures/catalog.mjs";
import { cloudSql, pcSql } from "../../helpers/sql";

// The backend runs PostgreSQL next to Mongo while the modules move over (plan Task 3): the PC app on PGlite in a
// folder, RoninArc Cloud on a real PostgreSQL server. Nothing reads from it yet; this proves the harness.

test.describe("Database engines", () => {
  test("the PC backend runs on PGlite with the roninarc schema migrated @positive", async () => {
    const rows = await pcSql(`select name from roninarc._migrations`);
    expect(rows.map((r) => r.name)).toContain("0001_init");
  });

  test("the cloud backend runs on Postgres with the roninarc schema migrated @positive", async () => {
    expect((await cloudSql(`select name from roninarc._migrations`)).map((r) => r.name)).toContain("0001_init");
  });

  test("the PC backend's SQL route runs parameterised statements and returns plain JSON rows @positive", async () => {
    const rows = await pcSql(`select $1::text as word, count(*) as n from roninarc._migrations`, ["hello"]);
    expect(rows).toEqual([{ word: "hello", n: expect.any(Number) }]);
  });

  // Passes trivially while Mongo still serves the data; it becomes the real single-connection check from Task 5 on
  // and is part of Gate B.
  test("30 parallel requests while sync and enrichment run all answer within 10 s @negative", async ({ api, user, request }) => {
    test.setTimeout(120_000);
    // A new account is linked to the cloud from sign-up. Twenty games (enrichment starts on each), a note, a collection.
    const games: { _id: string }[] = [];
    for (let i = 0; i < 20; i++) {
      const base = CATALOG[i % CATALOG.length];
      games.push(await api.addGame(base, { igdbId: 700_000 + i, title: `${base.name} ${i}` }));
    }
    await api.post(`/notes/${games[0]._id}`, { content: "parallel" });
    const collection = await api.createCollection("Parallel");
    await api.post(`/collection/${collection._id}/games`, { gameId: games[0]._id });

    const headers = { Authorization: `Bearer ${user.accessToken}` };
    const paths = [`/game`, `/dashboard/overview`, `/collection`, `/notes/${games[0]._id}`];
    const started = Date.now();
    const calls = [
      // The sync cycle runs while the reads come in.
      request.post(`${API_URL}/sync/now`, { headers, timeout: 15_000 }),
      ...Array.from({ length: 30 }, (_, i) => request.get(`${API_URL}${paths[i % paths.length]}`, { headers, timeout: 15_000 })),
    ];
    const responses = await Promise.all(calls);
    const elapsed = Date.now() - started;

    for (const res of responses) expect(res.status(), `${res.url()} -> ${await res.text()}`).toBeLessThan(500);
    expect(elapsed).toBeLessThan(10_000);
  });

  test("the SQL hook does not exist on the cloud backend @negative", async ({ request }) => {
    expect((await request.post(`${CLOUD_URL}/__e2e/sql`, { data: { sql: "select 1" } })).status()).toBe(404);
  });
});
