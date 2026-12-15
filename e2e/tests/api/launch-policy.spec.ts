import { test, expect } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// desktop/services/launchPolicy.js: what RoninArc refuses to run as a game.
const policy = require("../../../desktop/services/launchPolicy.js");
const opts = { windowsDir: "C:\\Windows", ownDirs: ["C:\\Users\\x\\AppData\\Local\\Programs\\RoninArc"] };
const why = (file: string, extra = {}) => policy.blockedReason(file, { ...opts, ...extra });

test.describe("Launch policy", () => {
  test("ordinary games are allowed @positive", () => {
    for (const p of [
      "D:\\Games\\Hades\\Hades.exe",
      "D:\\Games\\GTAV\\PlayGTAV.exe",
      "D:\\Games\\Uninvited\\Uninvited.exe",
      "D:\\Games\\Rock & Roll\\launcher.exe",
      "E:\\SteamLibrary\\steamapps\\common\\Celeste\\Celeste.exe",
    ]) {
      expect(why(p), p).toBeNull();
    }
  });

  test("uninstallers, installers, helpers and Windows tools are refused @negative", () => {
    for (const p of [
      "C:\\Users\\x\\AppData\\Local\\Programs\\RoninArc\\Uninstall RoninArc.exe",
      "C:\\Users\\x\\AppData\\Local\\Programs\\RoninArc\\RoninArc.exe",
      "D:\\Games\\Hades\\unins000.exe",
      "D:\\Games\\ESO\\zosSteamRemover.exe",
      "D:\\Games\\Hades\\uninstall.exe",
      "D:\\Downloads\\RoninArc-Setup-2.0.8.exe",
      "D:\\Games\\x\\vc_redist.x64.exe",
      "D:\\Games\\x\\UnityCrashHandler64.exe",
      "D:\\tools\\cmd.exe",
      "D:\\tools\\powershell.exe",
      "C:\\Windows\\System32\\notepad.exe",
      "D:\\Games\\Hades.lnk",
      "D:\\Games\\run.bat",
      "\\\\server\\share\\game.exe",
    ]) {
      expect(why(p), p).not.toBeNull();
    }
  });

  test("a renamed uninstaller is caught by its own description @negative", () => {
    expect(why("D:\\Games\\x\\game.exe", { details: { description: "RoninArc Uninstaller" } })).not.toBeNull();
    expect(why("D:\\Games\\x\\game.exe", { details: { description: "Hades", originalName: "Hades.exe" } })).toBeNull();
  });

  test("approvals are remembered, and store libraries don't need one @positive", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ra-ok-")), "approved.json");
    const store = policy.createApprovals(file);
    expect(store.has("D:\\Games\\a.exe")).toBe(false);
    store.add("D:\\Games\\a.exe");
    expect(policy.createApprovals(file).has("d:/games/A.exe")).toBe(true);
    expect(policy.inStoreLibrary("E:\\SteamLibrary\\steamapps\\common\\Celeste\\Celeste.exe")).toBe(true);
    expect(policy.inStoreLibrary("D:\\Downloads\\thing.exe")).toBe(false);
  });
});
