import { test, expect } from "../../fixtures/test";
import { byName } from "../../fixtures/catalog.mjs";
import { emulateDesktop, open } from "../../helpers/ui";
import { registerUser } from "../../helpers/api";
import { API_URL } from "../../env";

const titles = (page: any) =>
  page.getByRole("paragraph", { includeHidden: true }).filter({ hasText: /^(Hades|Celeste|Elden Ring|Stardew Valley)$/ }).allInnerTexts();

const panel = (page: any) => page.getByRole("dialog", { name: "Filters" });
const group = (page: any, name: string) => panel(page).getByRole("group", { name, exact: true });
const option = (page: any, groupName: string, label: string) => group(page, groupName).getByRole("checkbox", { name: new RegExp(`^${label} \\(\\d+\\)$`) });
const openFilters = (page: any) => page.getByRole("button", { name: /^Filters/ }).click();
/** Chakra draws its own box over the real checkbox, so tick by the words beside it. */
const tick = (page: any, groupName: string, label: string) => group(page, groupName).getByText(label, { exact: true }).click();
const closeFilters = async (page: any) => {
  await panel(page).getByRole("button", { name: /^Show \d+ games?$/ }).click();
  await expect(panel(page)).toHaveCount(0);
};
const pick = async (page: any, groupName: string, label: string) => {
  await openFilters(page);
  await tick(page, groupName, label);
  await closeFilters(page);
};
const view = (page: any, name: string) => page.getByRole("group", { name: "Saved views" }).getByRole("button", { name, exact: true });
const chips = (page: any) => page.getByRole("list", { name: "Active filters" }).getByRole("listitem");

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
    await pick(page, "Status", "Completed");
    await expect(page.getByText("1 of 3 games", { exact: true })).toBeVisible();
  });

  test("the source filter has From Steam, From Epic and Added by me, with counts, and several can be on @positive", async ({ authedPage: page, api }) => {
    await api.post("/provider/installations/refresh", { installations: { steam: [{ appId: 413150, name: "Stardew Valley", installPath: "C:/Steam/common/Stardew Valley" }] } });
    await open(page, "/library/browse");
    await openFilters(page);
    await expect(group(page, "Source").getByRole("checkbox")).toHaveCount(3);
    await expect(option(page, "Source", "From Steam")).toHaveAccessibleName("From Steam (1)");
    await expect(option(page, "Source", "From Epic")).toHaveAccessibleName("From Epic (0)");
    await expect(option(page, "Source", "Added by me")).toHaveAccessibleName("Added by me (3)");

    await tick(page, "Source", "From Steam");
    await expect.poll(() => titles(page)).toEqual(["Stardew Valley"]);
    await tick(page, "Source", "Added by me");
    await expect.poll(() => titles(page)).toEqual(["Celeste", "Elden Ring", "Hades", "Stardew Valley"]);
    await tick(page, "Source", "From Steam");
    await tick(page, "Source", "Added by me");
    await tick(page, "Source", "From Epic");
    await expect.poll(() => titles(page)).toEqual([]);
    await expect(panel(page).getByRole("button", { name: "Show 0 games" })).toBeVisible();
  });

  test("sorts Z-A @positive", async ({ authedPage: page }) => {
    await open(page, "/library/browse");
    await page.getByRole("combobox", { name: "Sort by" }).selectOption({ label: "Title (Z-A)" });
    await expect.poll(() => titles(page)).toEqual(["Hades", "Elden Ring", "Celeste"]);
  });

  test("filters by progress status @positive", async ({ authedPage: page }) => {
    await open(page, "/library/browse");
    await pick(page, "Status", "Completed");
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
    await pick(page, "Status", "Dropped");
    await expect.poll(() => titles(page)).toEqual([]);
  });

  test("'Installed' only shows provider-installed games (none for manual adds) @negative", async ({ authedPage: page }) => {
    await emulateDesktop(page);
    await open(page, "/library/browse");
    await openFilters(page);
    await tick(page, "On this PC", "Installed");
    await expect.poll(() => titles(page)).toEqual([]);
    await tick(page, "On this PC", "Installed");
    await tick(page, "On this PC", "Not installed");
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

test.describe("Library filters and saved views", () => {
  test.beforeEach(async ({ api }) => {
    const hades = await api.addGame(byName("Hades"), { progressStatus: "playing" });
    const celeste = await api.addGame(byName("Celeste"), { progressStatus: "completed" });
    const elden = await api.addGame(byName("Elden Ring"), { progressStatus: "completed" });
    expect((await api.put(`/review/${elden._id}`, { rating: 8.5 })).status()).toBe(200);
    expect((await api.patch(`/game/${hades._id}`, { priorMinutes: 40 * 60 })).status()).toBe(200);
    const shelf = await api.createCollection("Shelf");
    expect((await api.post(`/collection/${shelf._id}/games`, { gameId: celeste._id })).status()).toBe(200);
  });

  test("status, time played, rating, genre, collection and added filter together, each with a chip @positive", async ({ authedPage: page }) => {
    await open(page, "/library/browse");
    await openFilters(page);
    await tick(page, "Status", "Completed");
    await tick(page, "Status", "Playing");
    await expect.poll(() => titles(page)).toEqual(["Celeste", "Elden Ring", "Hades"]);
    await tick(page, "Time played", "Over 30 h");
    await expect.poll(() => titles(page)).toEqual(["Hades"]);
    await tick(page, "Time played", "Over 30 h");
    await tick(page, "My rating", "7 to 8");
    await expect.poll(() => titles(page)).toEqual(["Elden Ring"]);
    await tick(page, "My rating", "7 to 8");
    await tick(page, "Collection", "Shelf");
    await expect.poll(() => titles(page)).toEqual(["Celeste"]);
    await tick(page, "Collection", "Shelf");
    await tick(page, "Genre", byName("Celeste").genres[0]);
    await expect(option(page, "Genre", byName("Celeste").genres[0])).toBeChecked();
    await tick(page, "Genre", byName("Celeste").genres[0]);
    await tick(page, "Added", "Before this year");
    await expect.poll(() => titles(page)).toEqual([]);
    await tick(page, "Added", "Last 7 days");
    await expect.poll(() => titles(page)).toEqual(["Celeste", "Elden Ring", "Hades"]);
    await closeFilters(page);

    await expect(page.getByRole("button", { name: "Filters (4 on)" })).toBeVisible();
    await expect(chips(page)).toHaveText(["Playing", "Completed", "Last 7 days", "Before this year"]);
    await page.getByRole("button", { name: "Remove filter Playing" }).click();
    await expect.poll(() => titles(page)).toEqual(["Celeste", "Elden Ring"]);
    await page.getByRole("button", { name: "Clear all" }).click();
    await expect.poll(() => titles(page)).toEqual(["Celeste", "Elden Ring", "Hades"]);
    await expect(page.getByRole("list", { name: "Active filters" })).toHaveCount(0);
  });

  test("Added takes a custom From/To range, either end optional @positive", async ({ authedPage: page }) => {
    await open(page, "/library/browse");
    await openFilters(page);
    await panel(page).getByLabel("Added to").fill("2000-01-01");
    await expect.poll(() => titles(page)).toEqual([]);
    await panel(page).getByLabel("Added to").fill("");
    await panel(page).getByLabel("Added from").fill("2000-01-01");
    await expect.poll(() => titles(page)).toEqual(["Celeste", "Elden Ring", "Hades"]);
    await panel(page).getByLabel("Added to").fill("1999-01-01");
    await expect(panel(page).getByText("From is after To, so nothing matches.")).toBeVisible();
    await expect.poll(() => titles(page)).toEqual([]);
    await closeFilters(page);
    await expect(chips(page)).toHaveText(["Added 2000-01-01 to 1999-01-01"]);
    await page.getByRole("button", { name: /^Remove filter Added/ }).click();
    await expect.poll(() => titles(page)).toEqual(["Celeste", "Elden Ring", "Hades"]);
  });

  test("the built-in views set the filters @positive", async ({ authedPage: page }) => {
    await emulateDesktop(page);
    await open(page, "/library/browse");
    await view(page, "Finished unrated").click();
    await expect(view(page, "Finished unrated")).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => titles(page)).toEqual(["Celeste"]);
    await view(page, "Needs a location").click();
    await expect.poll(() => titles(page)).toEqual(["Celeste", "Elden Ring", "Hades"]);
    await view(page, "Ready to play").click();
    await expect.poll(() => titles(page)).toEqual([]);
    await view(page, "Backlog").click();
    await expect.poll(() => titles(page)).toEqual([]);
    await view(page, "All games").click();
    await expect.poll(() => titles(page)).toEqual(["Celeste", "Elden Ring", "Hades"]);
    await expect(view(page, "All games")).toHaveAttribute("aria-pressed", "true");
  });

  test("on the web there is nothing about this PC: no group, no PC views @negative", async ({ authedPage: page }) => {
    await open(page, "/library/browse");
    await expect(view(page, "Backlog")).toBeVisible();
    await expect(view(page, "Ready to play")).toHaveCount(0);
    await expect(view(page, "Needs a location")).toHaveCount(0);
    await openFilters(page);
    await expect(group(page, "Status")).toBeVisible();
    await expect(group(page, "On this PC")).toHaveCount(0);
  });

  test("own views: saved under a name, kept after a reload, deletable, and only for this account @positive", async ({ authedPage: page, request }) => {
    await open(page, "/library/browse");
    await expect(page.getByRole("button", { name: "Save view" })).toHaveCount(0);
    await pick(page, "Status", "Completed");
    await page.getByRole("button", { name: "Save view" }).click();
    await page.getByRole("textbox", { name: "View name" }).fill("Backlog");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("That name is taken by a built-in view.")).toBeVisible();
    await page.getByRole("textbox", { name: "View name" }).fill("Done");
    await page.getByRole("textbox", { name: "View name" }).press("Enter");
    await expect(view(page, "Done")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: "Save view" })).toHaveCount(0);

    await view(page, "All games").click();
    await page.reload();
    await view(page, "Done").click();
    await expect.poll(() => titles(page)).toEqual(["Celeste", "Elden Ring"]);

    // Someone else on the same PC doesn't see it.
    const other = await registerUser(request, API_URL);
    const mine = await page.evaluate((next) => {
      const before = ["roninarc_user", "roninarc_token", "roninarc_refresh_token"].map((k) => [k, localStorage.getItem(k)!] as const);
      localStorage.setItem("roninarc_user", JSON.stringify(next.userdata));
      localStorage.setItem("roninarc_token", next.accessToken);
      localStorage.setItem("roninarc_refresh_token", next.refreshToken);
      return before;
    }, other);
    await page.reload();
    await expect(view(page, "All games")).toBeVisible();
    await expect(view(page, "Done")).toHaveCount(0);
    await expect(view(page, "All games")).toHaveAttribute("aria-pressed", "true");

    await page.evaluate((entries) => entries.forEach(([k, v]) => localStorage.setItem(k, v)), mine);
    await page.reload();
    await page.getByRole("button", { name: "Delete view Done" }).click();
    await expect(view(page, "Done")).toHaveCount(0);
    await page.reload();
    await expect(view(page, "All games")).toBeVisible();
    await expect(view(page, "Done")).toHaveCount(0);
  });

  test("filters are remembered; a link with ?status= shows that status, and Back keeps what you changed it to @positive", async ({ authedPage: page }) => {
    await open(page, "/library/browse");
    await pick(page, "Status", "Completed");
    await page.reload();
    await expect(chips(page)).toHaveText(["Completed"]);

    await open(page, "/dashboard");
    await open(page, "/library/browse?status=playing");
    await expect(chips(page)).toHaveText(["Playing"]);
    await expect.poll(() => titles(page)).toEqual(["Hades"]);

    await pick(page, "Status", "Completed");
    await page.getByText("Celeste", { exact: true }).click();
    await expect(page).toHaveURL(/#\/library\/game\//);
    await page.goBack();
    await expect(chips(page)).toHaveText(["Playing", "Completed"]);
  });

  test("changing a game's status keeps its rating and hours for the filters @positive", async ({ authedPage: page }) => {
    await open(page, "/library/browse");
    await pick(page, "My rating", "7 to 8");
    await page.getByRole("button", { name: "Completed", exact: true }).click();
    await page.getByRole("menuitem", { name: "Dropped" }).click();
    await expect.poll(() => titles(page)).toEqual(["Elden Ring"]);
  });

  test("works from the keyboard: open, tick, close, and focus returns to the button @positive", async ({ authedPage: page }) => {
    await open(page, "/library/browse");
    const button = page.getByRole("button", { name: /^Filters/ });
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(panel(page)).toBeVisible();
    await option(page, "Status", "Completed").focus();
    await page.keyboard.press("Space");
    await expect(option(page, "Status", "Completed")).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);
    await expect(button).toBeFocused();
    await expect.poll(() => titles(page)).toEqual(["Celeste", "Elden Ring"]);
  });

  test("fits a phone-width window @positive", async ({ authedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await emulateDesktop(page);
    await open(page, "/library/browse");
    const fits = async () => {
      const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, window: window.innerWidth }));
      expect(widths.page).toBeLessThanOrEqual(widths.window);
    };
    await expect(page.getByPlaceholder("Search library...")).toBeVisible();
    await fits();
    await pick(page, "Status", "Completed");
    await pick(page, "On this PC", "No location set");
    await expect.poll(() => titles(page)).toEqual(["Celeste", "Elden Ring"]);
    await fits();
  });
});
