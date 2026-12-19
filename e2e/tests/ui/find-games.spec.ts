import { test, expect } from "../../fixtures/test";
import { byName } from "../../fixtures/catalog.mjs";
import { assistant, assistantButton, emulateDesktop, open } from "../../helpers/ui";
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

test.describe("Find games on this PC: games you own that have no location", () => {
  const at = (folder: string, title: string, exe = "game.exe") => ({ title, folder: `D:\\Games\\${folder}`, exePath: `D:\\Games\\${folder}\\${exe}` });
  const unlocated = (dialog: any) => dialog.getByRole("list", { name: "Games without a location" }).getByRole("listitem");
  const newOnes = (dialog: any) => dialog.getByRole("list", { name: "Games found" }).getByRole("listitem");
  const library = async (api: any) => (await json(await api.get("/game"))).Data as any[];

  async function scanFor(page: any, found: unknown[]) {
    await emulateScan(page, ["D:\\Games"], found);
    await open(page, "/library");
    return openScan(page);
  }

  test("'Set location' sets only the location of the game you already have @positive", async ({ authedPage: page, api }) => {
    const owned = await api.addGame(byName("Elden Ring"), { progressStatus: "completed" });
    await api.patch(`/game/${owned._id}`, { priorMinutes: 4200, tags: ["mine"] });
    const dialog = await scanFor(page, [at("ELDEN RING", "ELDEN RING", "eldenring.exe")]);

    await expect(unlocated(dialog)).toHaveCount(1);
    await expect(unlocated(dialog)).toContainText("Elden Ring");
    await expect(unlocated(dialog)).toContainText("eldenring.exe");
    await unlocated(dialog).getByRole("button", { name: "Set location" }).click();

    await expect(page.getByText("Location set for Elden Ring", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("list", { name: "Games without a location" })).toHaveCount(0);
    const games = await library(api);
    expect(games).toHaveLength(1);
    expect(games[0]).toMatchObject({ exePath: "D:\\Games\\ELDEN RING\\eldenring.exe", progressStatus: "completed", priorMinutes: 4200, tags: ["mine"] });
  });

  test("every owned game without a location is offered; ones with a location stay out @positive", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Celeste"));
    await api.addGame(byName("Hollow Knight"));
    await api.addGame(byName("Hades"), { exePath: "E:\\Other\\Hades.exe" });
    // Your own copy goes by another name: the game database says which game the folder is.
    await api.addGame(byName("Stardew Valley"), { title: "Farm time" });
    const dialog = await scanFor(page, [at("Celeste", "Celeste"), at("Hollow Knight", "Hollow Knight"), at("Hades", "Hades"), at("Stardew Valley", "Stardew Valley")]);

    await expect(unlocated(dialog)).toHaveCount(3);
    await expect(unlocated(dialog).filter({ hasText: "Farm time" })).toHaveCount(1);
    await expect(unlocated(dialog).filter({ hasText: "Hades" })).toHaveCount(0);
    await expect(dialog.getByText("Nothing new found.")).toHaveCount(0);
    await expect(dialog.getByRole("list", { name: "Games found" })).toHaveCount(0);
  });

  test("a folder that may be another version of your game is not attached to it @negative", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Celeste"), { igdbId: 990001 }); // same name, another entry in the database
    await api.addGame(byName("Hades"));
    const dialog = await scanFor(page, [at("Celeste", "Celeste"), at("Hades Definitive Edition", "Hades")]);

    await expect(unlocated(dialog)).toHaveCount(2);
    await expect(unlocated(dialog).filter({ hasText: "may be a different version" })).toHaveCount(2);
    await expect(dialog.getByRole("button", { name: "Set location" })).toHaveCount(0);
    expect((await library(api)).every((g) => !g.exePath)).toBe(true);
  });

  test("a game the sync brings in after the scan moves out of the new ones @positive", async ({ authedPage: page, api }) => {
    await emulateScan(page, ["D:\\Games"], [at("Hades", "Hades"), at("Celeste", "Celeste")]);
    const stores = await slowStores(page, async () => {
      if ((await library(api)).length === 0) await api.addGame(byName("Hades"));
    });
    await open(page, "/library");
    const dialog = await openScan(page);
    await expect(newOnes(dialog)).toHaveCount(2);
    stores.release();
    await expect(unlocated(dialog).filter({ hasText: "Hades" })).toHaveCount(1);
    await expect(newOnes(dialog)).toHaveCount(1);
    await expect(dialog.getByRole("button", { name: "Add 1 to library" })).toBeEnabled();
  });
});

test.describe("Find games on this PC from the assistant", () => {
  test("asking Ronin to scan the game folders opens the popup and scans @positive", async ({ authedPage: page }) => {
    await emulateScan(page, ["D:\\Games"]);
    await open(page, "/dashboard");
    await assistantButton(page).click();
    await assistant(page).getByPlaceholder("Type a message...").fill("scan my game folders");
    await assistant(page).getByPlaceholder("Type a message...").press("Enter");

    const dialog = page.getByRole("dialog", { name: "Find games on this PC" });
    await expect(dialog.getByRole("list", { name: "Games found" }).getByRole("listitem")).toHaveCount(3);
  });
});
