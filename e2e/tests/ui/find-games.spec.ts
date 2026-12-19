import { test, expect } from "../../fixtures/test";
import { byName } from "../../fixtures/catalog.mjs";
import { emulateDesktop, open } from "../../helpers/ui";
import { json } from "../../helpers/api";

const FOUND = [
  { title: "Hades", folder: "D:\\Games\\Hades", exePath: "D:\\Games\\Hades\\Hades.exe" },
  { title: "Dark Room Prototype", folder: "D:\\Games\\Dark Room", exePath: "D:\\Games\\Dark Room\\go.exe" },
  { title: "Celeste", folder: "D:\\Games\\Celeste", exePath: "D:\\Games\\Celeste\\Celeste.exe" },
];

async function emulateScan(page: any, folders: string[] = [], found: unknown[] = FOUND) {
  await emulateDesktop(page);
  await page.addInitScript(([found, folders]: any[]) => {
    const w = window as any;
    w.__folders = folders;
    Object.assign(w.electronAPI, {
      pcScanFolders: async () => w.__folders,
      pcScanAddFolder: async () => (w.__folders = [...w.__folders, "D:\\Games"]),
      pcScanRemoveFolder: async (f: string) => (w.__folders = w.__folders.filter((x: string) => x !== f)),
      pcScanRun: async () => found,
    });
  }, [found, folders]);
}

/** Steam and Epic connected, their sync held back until `release()`. */
async function slowStores(page: any, onRelease: () => Promise<unknown> = async () => {}) {
  const resynced: string[] = [];
  let release!: () => void;
  const released = new Promise<void>((done) => (release = done));
  await page.route(/\/provider\/(epic|steam)\/status$/, (route: any) =>
    route.fulfill({ json: { Data: { connected: true, displayName: "Tarnished", importedGames: 3, lastSync: null } } }),
  );
  await page.route(/\/provider\/(epic|steam)\/resync$/, async (route: any) => {
    resynced.push(route.request().url().split("/").slice(-2, -1)[0]);
    await released;
    await onRelease();
    await route.fulfill({ json: { Status: "Success", Data: {} } });
  });
  return { resynced, release };
}

const openScan = async (page: any) => {
  await page.getByRole("button", { name: "Scan PC games" }).click();
  return page.getByRole("dialog", { name: "Find games on this PC" });
};
const storeLine = (dialog: any, name: string) => dialog.getByRole("list", { name: "Game stores" }).getByRole("listitem").filter({ hasText: name });

test.describe("Find games on this PC", () => {
  test("lists what the scan found, skips what you own, and adds the ticked ones @positive", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Celeste")); // already owned: not offered again
    await emulateScan(page);
    await open(page, "/library");
    await page.getByRole("button", { name: "Scan PC games" }).click();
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
    await expect(page.getByRole("button", { name: "Scan PC games" })).toHaveCount(0);
  });

  test("the folder scan runs and its button works while Steam and Epic are still syncing @positive", async ({ authedPage: page }) => {
    await emulateScan(page, ["D:\\Games"]);
    const stores = await slowStores(page);
    await open(page, "/library");
    const dialog = await openScan(page);

    await expect(storeLine(dialog, "Steam")).toContainText("Syncing your games...");
    await expect(dialog.getByRole("list", { name: "Games found" }).getByRole("listitem")).toHaveCount(3);
    await expect(dialog.getByRole("button", { name: "Add 3 to library" })).toBeEnabled();

    stores.release();
    await expect(storeLine(dialog, "Steam")).toContainText("Synced.");
    await expect(storeLine(dialog, "Epic")).toContainText("Synced.");
  });

  test("closing the popup leaves the sync running, and reopening doesn't start it again @negative", async ({ authedPage: page }) => {
    await emulateScan(page);
    const stores = await slowStores(page);
    await open(page, "/library");
    let dialog = await openScan(page);
    await expect(storeLine(dialog, "Steam")).toContainText("Syncing your games...");
    await dialog.getByRole("button", { name: "Close" }).last().click();
    await expect(dialog).toBeHidden();

    dialog = await openScan(page);
    await expect(storeLine(dialog, "Steam")).toContainText("Syncing your games...");
    stores.release();
    await expect(storeLine(dialog, "Steam")).toContainText("Synced.");
    await expect(storeLine(dialog, "Epic")).toContainText("Synced.");
    expect([...stores.resynced].sort()).toEqual(["epic", "steam"]);
  });

  test("a sync that finishes after the popup was closed still reloads the library @positive", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Celeste"));
    await emulateScan(page);
    let added = false;
    const stores = await slowStores(page, async () => {
      if (!added) {
        added = true;
        await api.addGame(byName("Hades"));
      }
    });
    await open(page, "/library");
    const dialog = await openScan(page);
    await expect(storeLine(dialog, "Steam")).toContainText("Syncing your games...");
    await dialog.getByRole("button", { name: "Close" }).last().click();
    await page.getByRole("button", { name: "Dashboard" }).click();
    await page.goBack();
    await expect(page.getByText("Hades", { exact: true })).toHaveCount(0);
    stores.release();
    await expect(page.getByText("Hades", { exact: true }).first()).toBeVisible();
  });
});
