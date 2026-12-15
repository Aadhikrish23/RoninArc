import { test, expect } from "../../fixtures/test";
import { json } from "../../helpers/api";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// desktop/services/pcScan.js: finding games on this PC from folders and save data.
const { scanPc, cleanTitle } = require("../../../desktop/services/pcScan.js");

function tree(files: Record<string, number>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ra-scan-"));
  for (const [file, size] of Object.entries(files)) {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, Buffer.alloc(size));
  }
  return root;
}

test.describe("Names of game folders", () => {
  test("release and save-folder words are dropped @positive", () => {
    expect(cleanTitle("Elden Ring [DODI Repack]")).toBe("Elden Ring");
    expect(cleanTitle("The.Forest.v1.12")).toBe("The Forest");
    expect(cleanTitle("Palworld-Portable-by-seleZen")).toBe("Palworld");
    expect(cleanTitle("GTA San Andreas User Files")).toBe("GTA San Andreas");
    expect(cleanTitle("PICO_PARK_ONLINE")).toBe("PICO PARK ONLINE");
  });
});

test.describe("Scanning this PC", () => {
  test.skip(process.platform !== "win32", "Windows paths");

  test("finds the games in a games folder, and a Steam library inside it @positive", async () => {
    const games = tree({
      "Hades [DODI Repack]/Hades.exe": 5000,
      "Hades [DODI Repack]/unins000.exe": 9000,
      "just docs/readme.txt": 10,
      "steamapps/common/Celeste/Celeste.exe": 7000,
    });
    const found = await scanPc({ gameFolders: [games] });
    expect(found.map((c: any) => c.title)).toEqual(["Celeste", "Hades"]);
    expect(found[1]).toMatchObject({ folder: path.join(games, "Hades [DODI Repack]"), exePath: path.join(games, "Hades [DODI Repack]", "Hades.exe") });
  });

  test("launchers and tools are not offered as games @positive", async () => {
    const games = tree({ "Epic Games/EpicGamesLauncher.exe": 5000, "RoninArc/RoninArc.exe": 5000, "Celeste/Celeste.exe": 5000 });
    expect((await scanPc({ gameFolders: [games] })).map((c: any) => c.title)).toEqual(["Celeste"]);
  });

  test("no folders, or missing ones, find nothing without an error @negative", async () => {
    expect(await scanPc({ gameFolders: [] })).toEqual([]);
    expect(await scanPc({ gameFolders: ["Z:\\nope"] })).toEqual([]);
  });
});

test.describe("Matching names found on the PC", () => {
  test("a known game gets its database match and nonsense gets none @positive", async ({ api }) => {
    const res = await api.post("/game/match-titles", { titles: ["Hades", "Qwzx Nonexistent Prototype"] });
    expect(res.status(), await res.text()).toBe(200);
    const { Data } = await json(res);
    expect(Data[0]).toMatchObject({ title: "Hades", match: { igdbId: 274755, name: "Hades" } });
    expect(Data[1]).toEqual({ title: "Qwzx Nonexistent Prototype", match: null });
  });

  test("an empty list, too many names, or a non-name is refused @negative", async ({ api }) => {
    expect((await api.post("/game/match-titles", { titles: [] })).status()).toBe(400);
    expect((await api.post("/game/match-titles", { titles: Array.from({ length: 61 }, (_, i) => `Game ${i}`) })).status()).toBe(400);
    expect((await api.post("/game/match-titles", { titles: [42] })).status()).toBe(400);
  });
});

test.describe("A game found outside the stores", () => {
  test("keeps when it was last played, which shows on the dashboard @positive", async ({ api }) => {
    const lastPlayedAt = "2026-10-10T00:18:26.000Z";
    const res = await api.post("/game/add", { custom: true, title: "Elden Ring Offline", tags: [], progressStatus: "paused", lastPlayedAt });
    expect(res.status(), await res.text()).toBe(201);
    const { Data } = await json(await api.get("/dashboard/overview"));
    expect(Data.continuePlaying[0]).toMatchObject({ game: { title: "Elden Ring Offline" }, lastPlayed: lastPlayedAt });
  });

  test("a last-played date that isn't a past date is refused @negative", async ({ api }) => {
    expect((await api.post("/game/add", { custom: true, title: "A", tags: [], lastPlayedAt: "yesterday-ish" })).status()).toBe(400);
    expect((await api.post("/game/add", { custom: true, title: "B", tags: [], lastPlayedAt: "2999-01-01T00:00:00Z" })).status()).toBe(400);
  });
});
