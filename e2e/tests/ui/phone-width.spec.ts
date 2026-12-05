import { test, expect } from "../../fixtures/test";
import { fillLogin, open } from "../../helpers/ui";

// The desktop app also gets opened in narrow windows; the top bar used to push every page 128px sideways at 390px.
test.describe("Narrow windows", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("no page scrolls sideways at 390px wide @positive", async ({ page, user }) => {
    await open(page, "/login");
    await fillLogin(page, user.email, user.password);
    await expect(page).toHaveURL(/#\/$/);
    await page.getByRole("dialog", { name: "Welcome to RoninArc" }).getByRole("button", { name: "Skip" }).click();
    for (const path of ["/", "/dashboard", "/settings", "/recommendations"]) {
      await open(page, path);
      await expect(page.getByRole("banner").first()).toBeVisible();
      const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, window: window.innerWidth }));
      expect(widths.page, `${path} is wider than the window`).toBeLessThanOrEqual(widths.window);
    }
  });

  test("the three tabs and the avatar stay on screen @positive", async ({ page, user }) => {
    await open(page, "/login");
    await fillLogin(page, user.email, user.password);
    await page.getByRole("dialog", { name: "Welcome to RoninArc" }).getByRole("button", { name: "Skip" }).click();
    for (const name of ["Home", "Dashboard", "Library", "Account menu"]) {
      const box = await page.getByRole("button", { name, exact: true }).first().boundingBox();
      expect(box, name).not.toBeNull();
      expect(box!.x + box!.width, `${name} runs off the right edge`).toBeLessThanOrEqual(390);
    }
  });
});
