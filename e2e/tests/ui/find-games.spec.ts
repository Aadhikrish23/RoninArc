import { test, expect } from "../../fixtures/test";
import { byName } from "../../fixtures/catalog.mjs";
import { emulateDesktop, open } from "../../helpers/ui";
import { json } from "../../helpers/api";

const FOUND = [
  { title: "Hades", folder: "D:\\Games\\Hades", exePath: "D:\\Games\\Hades\\Hades.exe" },
  { title: "Dark Room Prototype", folder: "D:\\Games\\Dark Room", exePath: "D:\\Games\\Dark Room\\go.exe" },
  { title: "Celeste", folder: "D:\\Games\\Celeste", exePath: "D:\\Games\\Celeste\\Celeste.exe" },
];

async function emulateScan(page: any) {
  await emulateDesktop(page);
  await page.addInitScript((found: unknown[]) => {
    const w = window as any;
    w.__folders = [];
    Object.assign(w.electronAPI, {
      pcScanFolders: async () => w.__folders,
      pcScanAddFolder: async () => (w.__folders = [...w.__folders, "D:\\Games"]),
      pcScanRemoveFolder: async (f: string) => (w.__folders = w.__folders.filter((x: string) => x !== f)),
      pcScanRun: async () => found,
    });
  }, FOUND);
}

test.describe("Find games on this PC", () => {
  test("lists what the scan found, skips what you own, and adds the ticked ones @positive", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Celeste")); // already owned: not offered again
    await emulateScan(page);
    await open(page, "/library");
    await page.getByRole("button", { name: "Find games on this PC" }).click();
    const dialog = page.getByRole("dialog", { name: "Find games on this PC" });

    await dialog.getByRole("button", { name: "Add a games folder" }).click();
    await expect(dialog.getByText("D:\\Games", { exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "Scan this PC" }).click();

    const list = dialog.getByRole("list", { name: "Games found" });
    await expect(list.getByRole("listitem")).toHaveCount(2);
    await expect(list.getByRole("listitem").filter({ hasText: "Celeste" })).toHaveCount(0);
    // A game the database knows is named as the database names it; one it doesn't says so.
    await expect(list.getByRole("listitem").filter({ hasText: "Hades" })).toContainText("Installed: Hades.exe");
    await expect(list.getByRole("listitem").filter({ hasText: "Dark Room Prototype" })).toContainText("Not in the database");

    // Leave the unknown one out.
    await list.getByRole("listitem").filter({ hasText: "Dark Room Prototype" }).getByText("Dark Room Prototype", { exact: true }).click();
    await dialog.getByRole("button", { name: "Add 1 to library" }).click();
    await expect(page.getByText("Added 1 game", { exact: true })).toBeVisible();

    const library = (await json(await api.get("/game"))).Data;
    const titles = library.map((g: any) => g.title);
    expect(titles).toContain("Hades");
    expect(titles).not.toContain("Dark Room Prototype");
    const hades = library.find((g: any) => g.title === "Hades");
    expect(hades).toMatchObject({ exePath: "D:\\Games\\Hades\\Hades.exe" });
  });

  test("the button is not offered outside the desktop app @negative", async ({ authedPage: page }) => {
    await open(page, "/library");
    await expect(page.getByRole("button", { name: "Find games on this PC" })).toHaveCount(0);
  });
});
