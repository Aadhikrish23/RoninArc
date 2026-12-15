import { test, expect } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// desktop/services/exeFinder.js: picking the game's program out of its folder.
const { findGameExe } = require("../../../desktop/services/exeFinder.js");

function game(files: Record<string, number>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ra-game-"));
  for (const [file, size] of Object.entries(files)) {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, Buffer.alloc(size));
  }
  return root;
}

test.describe("Finding a game's program", () => {
  test.skip(process.platform !== "win32", "Windows paths");

  test("the one named after the game wins, and helpers and uninstallers never do @positive", () => {
    const root = game({ "bin/Hades.exe": 5000, "unins000.exe": 9000, "_redist/setup.exe": 9000, "CrashReporter.exe": 8000 });
    expect(findGameExe(root, "Hades").best).toBe(path.join(root, "bin", "Hades.exe"));
  });

  test("when two look alike you're asked to choose @positive", () => {
    const root = game({ "start_a.exe": 1000, "start_b.exe": 1000 });
    const found = findGameExe(root, "Celeste");
    expect(found.best).toBeNull();
    expect(found.others).toHaveLength(2);
  });

  test("a folder with no programs finds nothing @negative", () => {
    expect(findGameExe(game({ "readme.txt": 10 }), "Celeste")).toEqual({ best: null, others: [] });
  });
});
