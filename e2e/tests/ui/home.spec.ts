import { test, expect } from "../../fixtures/test";
import { byName } from "../../fixtures/catalog.mjs";
import { open } from "../../helpers/ui";

test.describe("Home shows what's installed", () => {
  test("only installed games stand on Home @positive", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Hades"), { exePath: "C:\\Games\\hades.exe", progressStatus: "playing" });
    await api.addGame(byName("Celeste"), { exePath: "C:\\Games\\celeste.exe" });
    await api.addGame(byName("Elden Ring"), { progressStatus: "playing" });

    await open(page, "/");
    await expect(page.getByRole("heading", { name: "Hades", level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: "Celeste", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Elden Ring", exact: true })).toHaveCount(0);
  });

  test("says when nothing is installed @negative", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Elden Ring"), { progressStatus: "playing" });
    await open(page, "/");
    await expect(page.getByRole("heading", { name: "No games installed on this PC" })).toBeVisible();
  });
});
