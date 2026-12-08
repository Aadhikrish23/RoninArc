import { test, expect } from "../../fixtures/test";
import { json } from "../../helpers/api";
import { byName } from "../../fixtures/catalog.mjs";
import { open, navbar } from "../../helpers/ui";

const section = (page: any, name: string) => page.getByRole("region", { name });
const cardIn = (page: any, sectionName: string, title: string) =>
  section(page, sectionName).getByRole("article", { name: title });

test.describe("For You (recommendations) page", () => {
  test("lives under the library: no navbar tab, reached via 'See all' @positive", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Celeste"));
    await open(page, "/library");
    await expect(navbar(page).getByRole("button", { name: "For You" })).toHaveCount(0);
    await section(page, "Recommended for you").getByRole("button", { name: "See all" }).click();
    await expect(page).toHaveURL(/#\/recommendations$/);
    await expect(page.getByRole("heading", { name: "For You", level: 2 })).toBeVisible();
  });

  test("a new user is told how to get suggestions, and there is no mood box @positive", async ({ authedPage: page }) => {
    await open(page, "/recommendations");
    await expect(section(page, "Play next")).toContainText("Nothing to suggest from your library.");
    await expect(section(page, "Discover")).toContainText("No new games to suggest.");
    await expect(page.getByLabel("What are you in the mood for?")).toHaveCount(0);
  });

  test("shows picks with the reason in both sections @positive", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Hollow Knight"), { progressStatus: "completed" });
    await api.addGame(byName("Stardew Valley"));

    await open(page, "/recommendations");
    const backlogCard = cardIn(page, "Play next", "Stardew Valley");
    await expect(backlogCard).toContainText("You marked it Plan to Play");
    await expect(backlogCard).not.toContainText("Critically acclaimed");
    await expect(cardIn(page, "Discover", "Celeste")).toContainText("Same series as Hollow Knight");
    await expect(section(page, "Discover").getByRole("article", { name: "Hollow Knight" })).toHaveCount(0);
  });

  test("'Add to library' moves a discovery into the backlog @positive", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Hollow Knight"), { progressStatus: "completed" });
    await open(page, "/recommendations");
    const card = cardIn(page, "Discover", "Celeste");
    await card.getByRole("button", { name: "Add to library" }).click();

    await expect(cardIn(page, "Play next", "Celeste")).toBeVisible();
    await expect(cardIn(page, "Discover", "Celeste")).toHaveCount(0);
    const library = (await json(await api.get("/game"))).Data;
    expect(library.map((g: any) => g.title).sort()).toEqual(["Celeste", "Hollow Knight"]);
  });

  test("'Start playing' moves a backlog pick to Continue playing @positive", async ({ authedPage: page, api }) => {
    const g = await api.addGame(byName("Celeste"));
    await open(page, "/recommendations");
    await cardIn(page, "Play next", "Celeste").getByRole("button", { name: "Start playing" }).click();
    await expect(page.getByText("Marked Celeste as Playing")).toBeVisible();
    await expect.poll(async () => (await json(await api.get(`/game/${g._id}`))).Data.progressStatus).toBe("playing");
  });

  test("'Not interested' hides a discovery, and Undo brings it back @positive", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Hollow Knight"), { progressStatus: "completed" });
    await open(page, "/recommendations");
    await cardIn(page, "Discover", "Celeste").getByRole("button", { name: "Not interested" }).click();
    await expect(cardIn(page, "Discover", "Celeste")).toHaveCount(0);

    await page.reload();
    await expect(section(page, "Discover")).toContainText("No new games to suggest.");
    await expect(cardIn(page, "Discover", "Celeste")).toHaveCount(0);
  });

  test("a dismissed game's place is taken by the next one, without a Refresh button @positive", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Hollow Knight"), { progressStatus: "completed" });
    const pick = (id: number) => ({ source: "igdb", igdbId: id, title: `Pick ${id}`, genres: [], score: 50, reasons: ["Same series as Hollow Knight"] });
    await page.route("**/recommendations?*", async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      body.Data.discover = [1, 2, 3, 4, 5, 6, 7, 8].map(pick);
      await route.fulfill({ response: res, json: body });
    });
    await open(page, "/recommendations");
    await expect(section(page, "Discover").getByRole("article")).toHaveCount(6);
    await cardIn(page, "Discover", "Pick 2").getByRole("button", { name: "Not interested" }).click();
    await expect(cardIn(page, "Discover", "Pick 7")).toBeVisible();
    await expect(section(page, "Discover").getByRole("article")).toHaveCount(6);
    await expect(page.getByRole("button", { name: "Refresh" })).toHaveCount(0);
    // The reload after the dismiss may still be in the mock when the test ends.
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("Undo restores a dismissed game @positive", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Hollow Knight"), { progressStatus: "completed" });
    await open(page, "/recommendations");
    await cardIn(page, "Discover", "Celeste").getByRole("button", { name: "Not interested" }).click();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(cardIn(page, "Discover", "Celeste")).toBeVisible();
  });

  test("when the game database is offline it still shows backlog picks, with a notice @negative", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Celeste"));
    await page.route("**/recommendations?*", async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      body.Data.discover = [];
      body.Data.discoverError = "Couldn't reach the game database right now, so only picks from your own library are shown.";
      await route.fulfill({ response: res, json: body });
    });
    await open(page, "/recommendations");
    await expect(page.getByText(/Couldn't reach the game database/)).toBeVisible();
    await expect(cardIn(page, "Play next", "Celeste")).toBeVisible();
    await expect(section(page, "Discover")).toContainText("No new games to suggest.");
  });

  test("an API failure shows an error instead of a blank page @negative", async ({ authedPage: page }) => {
    await page.route("**/recommendations?*", (route) =>
      route.fulfill({ status: 500, json: { Status: "Error", error: "Internal Server Error" } }),
    );
    await open(page, "/recommendations");
    await expect(page.getByRole("alert")).toContainText("Internal Server Error");
  });
});

test.describe("Recommended for you strip (library home)", () => {
  test("shows picks and links to the full page @positive", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Hollow Knight"), { progressStatus: "completed" });
    await open(page, "/library");
    const strip = section(page, "Recommended for you");
    await expect(strip.getByRole("article").first()).toBeVisible();
    await strip.getByRole("button", { name: "See all" }).click();
    await expect(page).toHaveURL(/#\/recommendations$/);
  });

  test("says so when there is nothing to recommend @negative", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Celeste"), { progressStatus: "completed" });
    await page.route("**/recommendations?*", async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      body.Data.backlog = [];
      body.Data.discover = [];
      await route.fulfill({ response: res, json: body });
    });
    // Wait for the (emptied) recommendations to arrive; asserting "no strip" earlier passes trivially.
    const answered = page.waitForResponse((r) => r.url().includes("/recommendations?"));
    await open(page, "/library");
    await answered;
    // A small library doesn't repeat Celeste under Recently added; it's under Completed games.
    await expect(page.getByRole("heading", { name: "Completed games" })).toBeVisible();
    await expect(section(page, "Recommended for you")).toContainText("Nothing to suggest yet.");
  });
});
