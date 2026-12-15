import { test, expect } from "../../fixtures/test";
import { byName } from "../../fixtures/catalog.mjs";
import { open } from "../../helpers/ui";
import { insertRaw, PC_DATABASE } from "../../helpers/db";

const daysAgo = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  d.setHours(0, 1, 0, 0);
  return d;
};
const label = (n: number) => daysAgo(n).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });

test.use({ locale: "en-US" });

test.describe("Dashboard playtime by week and day", () => {
  test("a week lists what was played, a day narrows it, and earlier weeks can be opened @positive", async ({ authedPage: page, api }) => {
    const hades = await api.addGame(byName("Hades"));
    const celeste = await api.addGame(byName("Celeste"));
    const play = (g: any, n: number, minutes: number) =>
      insertRaw(PC_DATABASE, "playsessions", { userId: g.userId, gameId: g._id, startedAt: daysAgo(n), endedAt: daysAgo(n), durationMinutes: minutes });
    await play(hades, 0, 60);
    await play(celeste, 1, 30);
    await play(celeste, 9, 45);
    // The response with days in it matches the documented schema (api.get checks it).
    expect((await api.get("/dashboard/overview")).status()).toBe(200);

    await open(page, "/dashboard");
    const panel = page.getByRole("region", { name: "Playtime" });
    const played = panel.getByRole("list", { name: "Played" });
    await expect(panel.getByText("Last 7 days · 1h 30m")).toBeVisible();
    await expect(played.getByRole("listitem")).toHaveText([/Hades.*1h/, /Celeste.*30m/]);
    await expect(panel.getByRole("button", { name: "Next week" })).toBeDisabled();

    const day = panel.getByRole("button", { name: `${label(1)}: 30m` });
    await day.click();
    await expect(panel.getByText(`${label(1)} · 30m`)).toBeVisible();
    await expect(played.getByRole("listitem")).toHaveText([/Celeste.*30m/]);
    await day.click();
    await expect(played.getByRole("listitem")).toHaveCount(2);

    await panel.getByRole("button", { name: "Previous week" }).click();
    await expect(played.getByRole("listitem")).toHaveText([/Celeste.*45m/]);
    await expect(panel.getByRole("button", { name: "Previous week" })).toBeDisabled();
  });
});

test.describe("Dashboard playtime by month and year", () => {
  test("a month, a year, and a jump to any date find old play @positive", async ({ authedPage: page, api }) => {
    const hades = await api.addGame(byName("Hades"));
    const celeste = await api.addGame(byName("Celeste"));
    const playOn = (g: any, y: number, m: number, d: number, minutes: number) => {
      const at = new Date(y, m - 1, d, 12, 0, 0);
      return insertRaw(PC_DATABASE, "playsessions", { userId: g.userId, gameId: g._id, startedAt: at, endedAt: at, durationMinutes: minutes });
    };
    await playOn(hades, 2023, 12, 15, 60);
    await playOn(celeste, 2023, 12, 20, 30);
    await playOn(celeste, 2024, 1, 10, 45);

    await open(page, "/dashboard");
    const panel = page.getByRole("region", { name: "Playtime" });
    const played = panel.getByRole("list", { name: "Played" });

    // Jumping to a date in a month shows that week, and its day.
    await panel.getByLabel("Go to date").fill("2023-12-15");
    await expect(panel.getByText(/Dec 9 – Dec 15, 2023 · 1h/)).toBeVisible();
    await expect(played.getByRole("listitem")).toHaveText([/Hades.*1h/]);

    // The month view totals the whole month, and a day in it narrows the list.
    await panel.getByRole("button", { name: "Month", exact: true }).click();
    await expect(panel.getByText("December 2023 · 1h 30m")).toBeVisible();
    await panel.getByRole("button", { name: /Dec 20, 2023: 30m/ }).click();
    await expect(played.getByRole("listitem")).toHaveText([/Celeste.*30m/]);
    await panel.getByRole("button", { name: "Next month" }).click();
    await expect(panel.getByText("January 2024 · 45m")).toBeVisible();

    // The year view totals the year; a month bar opens that month.
    await panel.getByRole("button", { name: "Year", exact: true }).click();
    await expect(panel.getByText("2024 · 45m")).toBeVisible();
    await panel.getByRole("button", { name: "Previous year" }).click();
    await expect(panel.getByText("2023 · 1h 30m")).toBeVisible();
    await panel.getByRole("button", { name: /December 2023: 1h 30m/ }).click();
    await expect(panel.getByText("December 2023 · 1h 30m")).toBeVisible();
  });
});

test.describe("Search suggestions in a short window", () => {
  test("stay inside the window and scroll to the end @positive", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Hades"));
    await page.setViewportSize({ width: 1280, height: 200 });
    await open(page, "/dashboard");
    await page.getByPlaceholder("Search games...").fill("Hades");
    const list = page.getByRole("group", { name: "Search suggestions" });
    await expect(list).toBeVisible();
    const box = (await list.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(200);
    const all = list.getByRole("button", { name: /View all/ });
    await all.scrollIntoViewIfNeeded();
    await expect(all).toBeInViewport();
  });
});
