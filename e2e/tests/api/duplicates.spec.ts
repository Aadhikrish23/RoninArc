import { test, expect } from "../../fixtures/test";
import { json } from "../../helpers/api";
import { byName } from "../../fixtures/catalog.mjs";

const hades = byName("Hades");

test.describe("Same game twice", () => {
  test("a second entry with the same title is refused until you insist @negative", async ({ api }) => {
    await api.addGame(hades);
    const again = { igdbId: 900001, title: "HADES™", tags: [] };
    const refused = await api.post("/game/add", again);
    expect(refused.status()).toBe(409);
    expect((await json(refused)).error).toContain("You already have Hades");
    expect((await api.post("/game/add", { ...again, allowDuplicate: true })).status()).toBe(201);
  });

  test("merging keeps one entry with both entries' notes, time and location @positive", async ({ api }) => {
    const keep = await api.addGame(hades);
    const other = await api.addGame(hades, { igdbId: 900002, allowDuplicate: true, exePath: "D:\\Games\\Hades\\Hades.exe" });
    expect((await api.patch(`/game/${other._id}`, { priorMinutes: 600, progressStatus: "completed" })).status()).toBe(200);

    const merged = await api.post(`/game/${keep._id}/merge`, { otherId: other._id });
    expect(merged.status(), await merged.text()).toBe(200);
    expect((await json(merged)).Data).toMatchObject({ exePath: "D:\\Games\\Hades\\Hades.exe", priorMinutes: 600, progressStatus: "completed" });
    const library = (await json(await api.get("/game"))).Data;
    expect(library.map((g: any) => g._id)).toEqual([keep._id]);
  });

  test("a game can't be merged with itself, or with one that isn't yours @negative", async ({ api }) => {
    const g = await api.addGame(hades);
    expect((await api.post(`/game/${g._id}/merge`, { otherId: g._id })).status()).toBe(400);
    expect((await api.post(`/game/${g._id}/merge`, { otherId: "665f1c2ab1e4a3d2c0f00001" })).status()).toBe(404);
  });
});
