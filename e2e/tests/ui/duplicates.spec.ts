import { test, expect } from "../../fixtures/test";
import { byName } from "../../fixtures/catalog.mjs";
import { open } from "../../helpers/ui";

const hades = byName("Hades");

test.describe("Same game twice", () => {
  test("the game page offers to merge two entries of one title @positive", async ({ authedPage: page, api }) => {
    await api.addGame(hades);
    await api.addGame(hades, { igdbId: undefined, custom: true, allowDuplicate: true });
    await open(page, `/library/game/${hades.id}`);
    await expect(page.getByText("You have this game twice.")).toBeVisible();
    await page.getByRole("button", { name: "Merge the two" }).click();
    await page.getByRole("button", { name: "Merge", exact: true }).click();
    await expect(page.getByText(`Merged into one ${hades.name}`).first()).toBeVisible();
    expect(((await (await api.get("/game")).json()).Data as unknown[]).length).toBe(1);
  });

  test("two different games with one title (different database entries) are not offered as a merge @negative", async ({ authedPage: page, api }) => {
    await api.addGame(hades);
    await api.addGame(hades, { igdbId: 900003, allowDuplicate: true });
    await open(page, `/library/game/${hades.id}`);
    await expect(page.getByRole("heading", { name: hades.name, level: 1 })).toBeVisible();
    await expect(page.getByText("You have this game twice.")).toHaveCount(0);
  });
});

test.describe("A game the database doesn't have", () => {
  test("is added by name, without an IGDB id, and gets a page of its own @positive", async ({ authedPage: page, api }) => {
    await open(page, "/library");
    await page.getByPlaceholder(/search/i).first().fill("Zzyzx Homebrew");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Add it yourself" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Add to library" }).click();
    await expect(page.getByText("Added Zzyzx Homebrew to your library").first()).toBeVisible();
    const [game] = (await (await api.get("/game")).json()).Data;
    expect(game).toMatchObject({ title: "Zzyzx Homebrew", custom: true });
    expect(game.igdbId ?? null).toBeNull();
    await open(page, `/library/game/${game._id}`);
    await expect(page.getByRole("heading", { name: "Zzyzx Homebrew" }).first()).toBeVisible();
  });
});
