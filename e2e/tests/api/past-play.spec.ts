import { test, expect } from "../../fixtures/test";
import { json } from "../../helpers/api";

// Hours played before RoninArc, dated to a day, month or year by the user.
async function newGame(api: any, title: string, extra: Record<string, unknown> = {}) {
  const res = await api.post("/game/add", { custom: true, title, tags: [], ...extra });
  expect(res.status(), await res.text()).toBe(201);
  return (await json(res)).Data._id as string;
}
const overview = async (api: any) => (await json(await api.get("/dashboard/overview"))).Data.playtime;

test.describe("Dated earlier play", () => {
  test("a day, month and year entry land where the user put them @positive", async ({ api }) => {
    const id = await newGame(api, "Green Hell Test");
    for (const [minutes, when] of [[600, "2023-09-25"], [1200, "2023-12"], [300, "2022"]] as const) {
      const res = await api.post(`/play-session/past/${id}`, { minutes, when });
      expect(res.status(), await res.text()).toBe(201);
    }
    const p = await overview(api);
    // The day is in history on the right date; month and year are "loose".
    expect(p.history.find((d: any) => d.date === "2023-09-25")?.games[0]).toMatchObject({ minutes: 600 });
    expect(p.loose.map((l: any) => [l.period, l.precision, l.games[0].minutes])).toEqual([
      ["2022", "year", 300],
      ["2023-12", "month", 1200],
    ]);
    // None of it is recent, and all of it is in the game's total, so nothing is "before RoninArc".
    expect(p.last30DaysMinutes).toBe(0);
    expect(p.totalMinutes).toBe(2100);
    expect(p.undated.find((u: any) => u.game.title === "Green Hell Test")).toBeUndefined();
  });

  test("hours with no date show under before RoninArc @positive", async ({ api }) => {
    const id = await newGame(api, "Undated Game");
    expect((await api.patch(`/game/${id}`, { priorMinutes: 3000 })).status()).toBe(200);
    await api.post(`/play-session/past/${id}`, { minutes: 600, when: "2024-01" });
    const p = await overview(api);
    expect(p.undated.find((u: any) => u.game.title === "Undated Game")).toMatchObject({ minutes: 3000 });
  });

  test("a month or year entry is not when the game was last played @positive", async ({ api }) => {
    const id = await newGame(api, "Vague Game");
    await api.post(`/play-session/past/${id}`, { minutes: 120, when: "2023" });
    const res = await json(await api.get(`/play-session/game/${id}`));
    expect(res.Data.lastPlayed).toBeNull();
  });

  test("entries can be listed and removed @positive", async ({ api }) => {
    const id = await newGame(api, "Removable");
    const added = await json(await api.post(`/play-session/past/${id}`, { minutes: 90, when: "2024-02-03" }));
    const list = await json(await api.get(`/play-session/past/${id}`));
    expect(list.Data).toHaveLength(1);
    expect((await api.delete(`/play-session/past/${id}/${added.Data._id}`)).status()).toBe(200);
    expect((await json(await api.get(`/play-session/past/${id}`))).Data).toHaveLength(0);
    expect((await api.delete(`/play-session/past/${id}/${added.Data._id}`)).status()).toBe(404);
  });

  test("bad minutes or dates are refused @negative", async ({ api }) => {
    const id = await newGame(api, "Strict");
    for (const body of [
      { minutes: 0, when: "2023" },
      { minutes: 1.5, when: "2023" },
      { minutes: 60, when: "2999-01-01" },
      { minutes: 60, when: "2023-13" },
      { minutes: 60, when: "2023-02-31" },
      { minutes: 60, when: "1850" },
      { minutes: 60, when: "last summer" },
      { minutes: 60 },
    ]) {
      expect((await api.post(`/play-session/past/${id}`, body)).status(), JSON.stringify(body)).toBe(400);
    }
    expect((await api.post(`/play-session/past/notanid`, { minutes: 60, when: "2023" })).status()).toBe(400);
  });

  test("a game that isn't yours is refused @negative", async ({ api }) => {
    expect((await api.post(`/play-session/past/64b000000000000000000000`, { minutes: 60, when: "2023" })).status()).toBe(404);
  });
});
