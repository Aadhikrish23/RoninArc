import { test, expect } from "../../fixtures/test";
import { Api, MISSING_ID, json, registerUser } from "../../helpers/api";
import { byName } from "../../fixtures/catalog.mjs";
import { API_URL } from "../../env";
import { pcSql } from "../../helpers/sql";

const hades = byName("Hades");

test.describe("Review API (/review)", () => {
  test("creates a review, trimming the text, and logs REVIEW_CREATED @positive", async ({ api }) => {
    const game = await api.addGame(hades);
    const res = await api.put(`/review/${game._id}`, { rating: 9, reviewText: "  Fantastic loop  " });
    expect(res.status()).toBe(200);
    expect((await json(res)).Data).toMatchObject({ gameId: game._id, rating: 9, reviewText: "Fantastic loop" });

    const activity = await json(await api.get("/activity"));
    expect(activity.Data.some((a: any) => a.type === "REVIEW_CREATED" && /^Rated .+ 9\/10$/.test(a.message))).toBe(true);
  });

  test("reads back the review for a game @positive", async ({ api }) => {
    const game = await api.addGame(hades);
    await api.put(`/review/${game._id}`, { rating: 7, reviewText: "Good" });
    const res = await api.get(`/review/${game._id}`);
    expect(res.status()).toBe(200);
    expect((await json(res)).Data).toMatchObject({ rating: 7, reviewText: "Good" });
  });

  test("returns null data for a game with no review @positive", async ({ api }) => {
    const game = await api.addGame(hades);
    const res = await api.get(`/review/${game._id}`);
    expect(res.status()).toBe(200);
    expect((await json(res)).Data).toBeNull();
  });

  test("updating keeps a single review and logs REVIEW_UPDATED @positive", async ({ api }) => {
    const game = await api.addGame(hades);
    await api.put(`/review/${game._id}`, { rating: 6 });
    const res = await api.put(`/review/${game._id}`, { rating: 10, reviewText: "Grew on me" });
    expect((await json(res)).Data).toMatchObject({ rating: 10, reviewText: "Grew on me" });

    const activity = (await json(await api.get("/activity"))).Data;
    expect(activity.filter((a: any) => a.type === "REVIEW_CREATED")).toHaveLength(1);
    expect(activity.filter((a: any) => a.type === "REVIEW_UPDATED")).toHaveLength(1);
  });

  test("a second review of one game by one user updates the one review; two users may review the same game @negative", async ({ api, request }) => {
    const game = await api.addGame(hades);
    const first = (await json(await api.put(`/review/${game._id}`, { rating: 4, reviewText: "Meh" }))).Data;
    const again = (await json(await api.put(`/review/${game._id}`, { rating: 9, reviewText: "Better" }))).Data;
    expect(again._id).toBe(first._id);
    const rows = await pcSql(`select id, user_id, workspace_id from roninarc.reviews where game_id = $1`, [game._id]);
    expect(rows).toHaveLength(1);

    // The table itself refuses a second row for the same user and game.
    await expect(
      pcSql(`insert into roninarc.reviews (id, user_id, workspace_id, game_id, rating, created_at, updated_at) values ('0000000000000000000000f2', $1, $2, $3, 5, now(), now())`, [rows[0].user_id, rows[0].workspace_id, game._id]),
    ).rejects.toThrow(/unique|duplicate/i);

    // Another user can rate their own copy of the same title.
    const other = new Api(request, API_URL, (await registerUser(request, API_URL)).accessToken);
    const theirGame = await other.addGame(hades);
    expect((await other.put(`/review/${theirGame._id}`, { rating: 3 })).status()).toBe(200);
    expect((await json(await api.get(`/review/${game._id}`))).Data.rating).toBe(9);
  });

  test("re-saving an identical review does not log another activity @positive", async ({ api }) => {
    const game = await api.addGame(hades);
    await api.put(`/review/${game._id}`, { rating: 8, reviewText: "Same" });
    await api.put(`/review/${game._id}`, { rating: 8, reviewText: "Same" });
    const activity = (await json(await api.get("/activity"))).Data;
    expect(activity.filter((a: any) => a.type.startsWith("REVIEW_"))).toHaveLength(1);
  });

  test("the rating shows up on the library listing @positive", async ({ api }) => {
    const game = await api.addGame(hades);
    await api.put(`/review/${game._id}`, { rating: 5 });
    const lib = (await json(await api.get("/game"))).Data;
    expect(lib[0].rating).toBe(5);
  });

  test("deletes a review and logs REVIEW_DELETED @positive", async ({ api }) => {
    const game = await api.addGame(hades);
    await api.put(`/review/${game._id}`, { rating: 4 });
    const res = await api.delete(`/review/${game._id}`);
    expect(res.status()).toBe(200);
    expect((await json(res)).Message).toBe("Review deleted");
    expect((await json(await api.get(`/review/${game._id}`))).Data).toBeNull();
    const activity = (await json(await api.get("/activity"))).Data;
    expect(activity.some((a: any) => a.type === "REVIEW_DELETED")).toBe(true);
  });

  test("deleting a non-existent review is a 404, not a false success @negative", async ({ api }) => {
    const res = await api.delete(`/review/${MISSING_ID}`);
    expect(res.status()).toBe(404);
    expect((await json(res)).Message).toBe("Review not found");
    const activity = (await json(await api.get("/activity"))).Data;
    expect(activity.some((a: any) => a.type === "REVIEW_DELETED")).toBe(false);
  });

  test("deleting another user's review by its gameId is a 404, not a false success @negative", async ({ api, request }) => {
    const owner = new Api(request, API_URL, (await registerUser(request, API_URL)).accessToken);
    const game = await owner.addGame(hades);
    await owner.put(`/review/${game._id}`, { rating: 5 });
    const res = await api.delete(`/review/${game._id}`);
    expect(res.status()).toBe(404);
    expect((await json(res)).Message).toBe("Review not found");
    // The real owner's review is untouched.
    expect((await json(await owner.get(`/review/${game._id}`))).Data.rating).toBe(5);
  });

  test("a malformed game id is rejected with 400 @negative", async ({ api }) => {
    for (const res of [await api.get("/review/not-an-id"), await api.put("/review/not-an-id", { rating: 5 }), await api.delete("/review/not-an-id")]) {
      expect(res.status()).toBe(400);
      expect((await json(res)).Message).toBe("Invalid game id");
    }
  });

  test("users cannot read each other's reviews @negative", async ({ api, request }) => {
    const game = await api.addGame(hades);
    await api.put(`/review/${game._id}`, { rating: 9, reviewText: "Private thoughts" });
    const intruder = new Api(request, API_URL, (await registerUser(request, API_URL)).accessToken);
    expect((await json(await intruder.get(`/review/${game._id}`))).Data).toBeNull();
  });

  test("rejects a rating above 10 @negative", async ({ api }) => {
    const game = await api.addGame(hades);
    const res = await api.put(`/review/${game._id}`, { rating: 99 });
    expect(res.status()).toBe(400);
    expect((await json(res)).Message).toBe("Rating must be from 1 to 10, in steps of 0.5");
    expect((await json(await api.get(`/review/${game._id}`))).Data).toBeNull();
  });

  test("rejects a rating below 1 @negative", async ({ api }) => {
    const game = await api.addGame(hades);
    const res = await api.put(`/review/${game._id}`, { rating: 0 });
    expect(res.status()).toBe(400);
  });

  test("accepts a half-point rating @positive", async ({ api }) => {
    const game = await api.addGame(hades);
    const res = await api.put(`/review/${game._id}`, { rating: 8.5, reviewText: "Great" });
    expect(res.status()).toBe(200);
    expect((await json(await api.get(`/review/${game._id}`))).Data.rating).toBe(8.5);
  });

  test("rating without text keeps the existing review text @positive", async ({ api }) => {
    const game = await api.addGame(hades);
    await api.put(`/review/${game._id}`, { rating: 8, reviewText: "Tight combat" });
    await api.put(`/review/${game._id}`, { rating: 9 });
    expect((await json(await api.get(`/review/${game._id}`))).Data).toMatchObject({ rating: 9, reviewText: "Tight combat" });
  });

  for (const [label, rating] of [["fractional (not a half)", 7.3], ["string", "8"], ["missing", undefined]] as const) {
    test(`rejects a ${label} rating @negative`, async ({ api }) => {
      const game = await api.addGame(hades);
      const res = await api.put(`/review/${game._id}`, { rating, reviewText: "x" });
      expect(res.status()).toBe(400);
    });
  }

  test("rejects non-text review text @negative", async ({ api }) => {
    const game = await api.addGame(hades);
    const res = await api.put(`/review/${game._id}`, { rating: 5, reviewText: { evil: true } });
    expect(res.status()).toBe(400);
  });

  test("rejects reviewing a game that is not in the user's library @negative", async ({ api, request }) => {
    const other = new Api(request, API_URL, (await registerUser(request, API_URL)).accessToken);
    const foreignGame = await other.addGame(hades);
    const res = await api.put(`/review/${foreignGame._id}`, { rating: 1, reviewText: "drive-by" });
    expect(res.status()).toBe(404);
    expect((await json(res)).Message).toBe("Game not found in your library");
    expect((await json(await other.get("/game"))).Data[0].rating).toBeNull();
  });

  test("requires authentication @negative", async ({ anon }) => {
    expect((await anon.get(`/review/${MISSING_ID}`)).status()).toBe(401);
    expect((await anon.put(`/review/${MISSING_ID}`, { rating: 5 })).status()).toBe(401);
    expect((await anon.delete(`/review/${MISSING_ID}`)).status()).toBe(401);
  });
});
