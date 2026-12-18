import { test, expect } from "../../fixtures/test";
import { byName } from "../../fixtures/catalog.mjs";
import { open } from "../../helpers/ui";

test.describe("Keyboard shortcuts", () => {
  test("g h / g l navigate, ? opens help, Esc closes it, / focuses search @positive", async ({ authedPage: page }) => {
    await open(page, "/library");
    await page.keyboard.press("g");
    await page.keyboard.press("h");
    await expect(page).toHaveURL(/#\/$/);
    await page.keyboard.press("g");
    await page.keyboard.press("l");
    await expect(page).toHaveURL(/#\/library$/);
    await page.keyboard.press("Shift+?");
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toHaveCount(0);
    await page.keyboard.press("/");
    await expect(page.getByRole("textbox", { name: "Search games" })).toBeFocused();
  });

  test("shortcuts are ignored while typing @negative", async ({ authedPage: page }) => {
    await open(page, "/library");
    const box = page.getByRole("textbox", { name: "Search games" });
    await box.fill("");
    await box.click();
    await page.keyboard.type("gl?");
    await expect(box).toHaveValue("gl?");
    await expect(page).toHaveURL(/#\/library$/);
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toHaveCount(0);
  });
});

test.describe("Horizontal game rows", () => {
  test("the wheel scrolls a row sideways until its end, then the page @positive", async ({ authedPage: page, api }) => {
    for (const n of ["Hades", "Celeste", "Elden Ring", "Hollow Knight"]) await api.addGame(byName(n), { progressStatus: "playing" });
    await page.setViewportSize({ width: 700, height: 800 });
    await open(page, "/library");
    const row = page.getByRole("region", { name: "Continue playing" });
    await expect(row).toBeVisible();
    const sl = () => row.evaluate((e) => e.scrollLeft);
    expect(await sl()).toBe(0);
    await row.hover();
    await page.mouse.wheel(0, 200);
    await expect.poll(sl).toBeGreaterThan(0);
    await row.focus();
    await page.keyboard.press("ArrowLeft");
    await expect.poll(sl).toBe(0);
    // At the left edge an upward wheel is not captured by the row.
    const before = await sl();
    await page.mouse.wheel(0, -50);
    expect(await sl()).toBe(before);
  });
});
