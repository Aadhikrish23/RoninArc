import { test, expect } from "@playwright/test";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// desktop/services/updates.js is plain CommonJS; the real electron-updater is replaced by an emitter.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { setupUpdates } = require("../../../desktop/services/updates");

function fake() {
  const updater: any = new EventEmitter();
  updater.checks = 0;
  updater.setFeedURL = () => {};
  updater.checkForUpdates = async () => {
    updater.checks++;
    updater.emit("checking-for-update");
    if (updater.fail) throw new Error("net::ERR_INTERNET_DISCONNECTED");
    if (updater.newer) updater.emit("update-available", { version: "9.9.9" });
    else updater.emit("update-not-available");
  };
  updater.quitAndInstall = () => (updater.installed = true);
  return updater;
}

const releaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-updates-"));
fs.writeFileSync(path.join(releaseDir, "release.json"), JSON.stringify({ github: { owner: "x", repo: "y" } }));

const start = (updater: any) =>
  setupUpdates({
    app: { isPackaged: true, getVersion: () => "1.0.0" },
    dir: releaseDir,
    updaterImpl: updater,
  });

test.describe("desktop updater state", () => {
  test("a newer version makes the update required and it stays required through download to ready @positive", async () => {
    const u = fake();
    u.newer = true;
    const updates = start(u);
    await updates.check();
    expect((await updates.status()).required).toBe(true);
    u.emit("download-progress", { percent: 41.6 });
    expect(await updates.status()).toMatchObject({ state: "downloading", percent: 42, required: true });
    u.emit("update-downloaded", { version: "9.9.9" });
    expect(await updates.status()).toMatchObject({ state: "ready", version: "9.9.9", required: true });
    expect(updates.install()).toBe(true);
    expect(u.installed).toBe(true);
  });

  test("an error after a newer version was found stays required, and checking again retries @negative", async () => {
    const u = fake();
    u.newer = true;
    const updates = start(u);
    await updates.check();
    u.emit("error", new Error("download failed"));
    expect(await updates.status()).toMatchObject({ state: "error", required: true });
    await updates.check();
    expect(u.checks).toBe(2);
  });

  test("up to date, or offline with nothing known, is never required @negative", async () => {
    const a = fake();
    const upToDate = start(a);
    await upToDate.check();
    expect(await upToDate.status()).toMatchObject({ state: "up-to-date", required: false });

    const b = fake();
    b.fail = true;
    const offline = start(b);
    await offline.check();
    expect(await offline.status()).toMatchObject({ state: "error", required: false });
    expect(offline.install()).toBe(false);
  });

  test("bringing the window to the front looks for an update, at most every 5 minutes @positive", async () => {
    const u = fake();
    const app: any = new EventEmitter();
    app.isPackaged = true;
    app.getVersion = () => "1.0.0";
    const before = Date.now;
    let now = before();
    Date.now = () => now;
    try {
      setupUpdates({ app, dir: releaseDir, updaterImpl: u });
      app.emit("browser-window-focus");
      await new Promise((r) => setTimeout(r, 20));
      expect(u.checks).toBe(1);
      app.emit("browser-window-focus"); // right after: not again
      await new Promise((r) => setTimeout(r, 20));
      expect(u.checks).toBe(1);
      now += 6 * 60 * 1000;
      app.emit("browser-window-focus");
      await new Promise((r) => setTimeout(r, 20));
      expect(u.checks).toBe(2);
    } finally {
      Date.now = before;
    }
  });
});
