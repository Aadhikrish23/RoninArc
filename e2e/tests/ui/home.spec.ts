import { test, expect } from "../../fixtures/test";
import { byName } from "../../fixtures/catalog.mjs";
import { open } from "../../helpers/ui";

test.describe("Home shows what's installed", () => {
  test("only installed games stand on Home @positive", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Hades"), { exePath: "C:\\Games\\hades.exe", progressStatus: "playing" });
    await api.addGame(byName("Celeste"), { exePath: "C:\\Games\\celeste.exe", progressStatus: "playing" });
    await api.addGame(byName("Elden Ring"), { progressStatus: "playing" });
    // Installed, but finished, dropped or only planned: not on Home.
    await api.addGame(byName("Stardew Valley"), { exePath: "C:\\Games\\stardew.exe", progressStatus: "completed" });
    await api.addGame(byName("Hitman"), { exePath: "C:\\Games\\hitman.exe", progressStatus: "dropped" });
    await api.addGame(byName("Hollow Knight"), { exePath: "C:\\Games\\hk.exe", progressStatus: "plan" });

    await open(page, "/");
    await expect(page.getByRole("heading", { name: "Celeste", level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: "Hades", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Elden Ring", exact: true })).toHaveCount(0);
    for (const name of ["Stardew Valley", "Hitman", "Hollow Knight"]) {
      await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
    }
  });

  test("with nothing installed, shows the library instead of a dead end @negative", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Elden Ring"), { progressStatus: "playing" });
    await open(page, "/");
    await expect(page.getByRole("heading", { name: "Nothing playing right now", level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: /Elden Ring/ })).toBeVisible();
    await page.getByRole("button", { name: "Open library" }).click();
    await expect(page).toHaveURL(/#\/library$/);
  });

  test("the back of the card holds everything with no scrollbar, at any window size @positive", async ({ authedPage: page, api }) => {
    const g = await api.addGame(byName("Hades"), { exePath: "C:\\Games\\hades.exe", progressStatus: "playing" });
    await api.post(`/notes/${g._id}`, { content: "A long note about this run. ".repeat(12) }).catch(() => undefined);
    for (const [width, height] of [[1920, 1080], [1366, 768], [1100, 700]]) {
      await page.setViewportSize({ width, height });
      await open(page, "/");
      await expect(page.getByRole("heading", { name: "Hades", level: 1 })).toBeVisible();
      await page.getByRole("button", { name: /^Flip .* card$/ }).evaluate((el) => (el as HTMLElement).click());
      const back = page.locator(".hh-rear .hh-inner");
      await expect(back).toContainText("Next rank");
      const { scroll, client } = await back.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }));
      expect(scroll, `${width}x${height}`).toBeLessThanOrEqual(client + 1);
    }
  });
});
