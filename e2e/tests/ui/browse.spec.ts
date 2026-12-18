import { test, expect } from "../../fixtures/test";
import { byName } from "../../fixtures/catalog.mjs";
import { open } from "../../helpers/ui";

const titles = (page: any) =>
  page.getByRole("paragraph").filter({ hasText: /^(Hades|Celeste|Elden Ring|Stardew Valley)$/ }).allInnerTexts();

test.describe("Browse all games page", () => {
  test.beforeEach(async ({ api }) => {
    await api.addGame(byName("Hades"), { progressStatus: "playing" });
    await api.addGame(byName("Celeste"), { progressStatus: "completed" });
    await api.addGame(byName("Elden Ring"));
  });

  test("lists every game, sorted A-Z by default @positive", async ({ authedPage: page }) => {
    await open(page, "/library/browse");
    await expect(page.getByRole("heading", { name: "All Games" })).toBeVisible();
    await expect.poll(() => titles(page)).toEqual(["Celeste", "Elden Ring", "Hades"]);
  });

  test("shows how many games are listed, and how many a filter leaves @positive", async ({ authedPage: page }) => {
    await open(page, "/library/browse");
    await expect(page.getByText("3 games", { exact: true })).toBeVisible();
    await page.getByRole("combobox").first().selectOption({ label: "Completed" });
    await expect(page.getByText("1 of 3 games", { exact: true })).toBeVisible();
  });

  test("the source filter has All sources, From Steam, From Epic and Added by me, and filters by them @positive", async ({ authedPage: page, api }) => {
    await api.post("/provider/installations/refresh", { installations: { steam: [{ appId: 413150, name: "Stardew Valley", installPath: "C:/Steam/common/Stardew Valley" }] } });
    await open(page, "/library/browse");
    await page.getByRole("button", { name: "More filters" }).click();
    const source = page.getByRole("combobox", { name: "Ownership" });
    await expect(source.locator("option")).toHaveText(["All sources", "From Steam", "From Epic", "Added by me"]);

    await source.selectOption({ label: "From Steam" });
    await expect.poll(() => titles(page)).toEqual(["Stardew Valley"]);
    await source.selectOption({ label: "From Epic" });
    await expect.poll(() => titles(page)).toEqual([]);
    await source.selectOption({ label: "Added by me" });
    await expect.poll(() => titles(page)).toEqual(["Celeste", "Elden Ring", "Hades"]);
  });

  test("sorts Z-A @positive", async ({ authedPage: page }) => {
    await open(page, "/library/browse");
    await page.getByRole("combobox").nth(1).selectOption({ label: "Title (Z-A)" });
    await expect.poll(() => titles(page)).toEqual(["Hades", "Elden Ring", "Celeste"]);
  });

  test("filters by progress status @positive", async ({ authedPage: page }) => {
    await open(page, "/library/browse");
    await page.getByRole("combobox").first().selectOption({ label: "Completed" });
    await expect.poll(() => titles(page)).toEqual(["Celeste"]);
  });

  test("searches by title @positive", async ({ authedPage: page }) => {
    await open(page, "/library/browse");
    await page.getByPlaceholder("Search library...").fill("eld");
    await expect.poll(() => titles(page)).toEqual(["Elden Ring"]);
  });

  test("a search with no matches shows no games @negative", async ({ authedPage: page }) => {
    await open(page, "/library/browse");
    await page.getByPlaceholder("Search library...").fill("zzzz");
    await expect.poll(() => titles(page)).toEqual([]);
  });

  test("a filter with no matches shows no games @negative", async ({ authedPage: page }) => {
    await open(page, "/library/browse");
    await page.getByRole("combobox").first().selectOption({ label: "Dropped" });
    await expect.poll(() => titles(page)).toEqual([]);
  });

  test("'Installed' only shows provider-installed games (none for manual adds) @negative", async ({ authedPage: page }) => {
    await open(page, "/library/browse");
    await page.getByRole("button", { name: "More filters" }).click();
    await page.getByRole("combobox", { name: "Installation" }).selectOption({ label: "Installed" });
    await expect.poll(() => titles(page)).toEqual([]);
    await page.getByRole("combobox", { name: "Installation" }).selectOption({ label: "Not installed" });
    await expect.poll(() => titles(page)).toEqual(["Celeste", "Elden Ring", "Hades"]);
  });

  test("switches between grid and list views @positive", async ({ authedPage: page }) => {
    await open(page, "/library/browse");
    await page.getByRole("button", { name: "List View" }).click();
    await expect.poll(() => titles(page)).toEqual(["Celeste", "Elden Ring", "Hades"]);
    await page.getByRole("button", { name: "Grid View" }).click();
    await expect.poll(() => titles(page)).toEqual(["Celeste", "Elden Ring", "Hades"]);
  });

  test("more games load by themselves on scrolling, and Back returns to the same place @positive", async ({ authedPage: page, api }) => {
    for (let i = 0; i < 50; i++) {
      await api.post("/game/add", { title: `Filler ${String(i).padStart(2, "0")}`, custom: true, description: "", imageURL: "", exePath: "", tags: [], progressStatus: "plan", allowDuplicate: true });
    }
    await open(page, "/library/browse");
    await expect(page.getByRole("button", { name: /load more/i })).toHaveCount(0);
    const rows = () => page.getByText(/^Filler \d\d$/).count();
    await expect.poll(rows).toBe(22); // 24 shown: 2 of them are the other games
    await expect
      .poll(async () => {
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        return page.getByText(/^Filler \d\d$/).count();
      }, { timeout: 20000 })
      .toBe(50);
    // Open one far down the list, then go Back.
    const last = page.getByText(/^Filler \d\d$/).last();
    await last.scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => window.scrollY);
    expect(before).toBeGreaterThan(500);
    await last.click();
    await expect(page).toHaveURL(/#\/library\/game\//);
    await page.goBack();
    await expect(page).toHaveURL(/#\/library\/browse/);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before - 300);
    expect(await page.getByText(/^Filler \d\d$/).count()).toBe(50);
  });
});
