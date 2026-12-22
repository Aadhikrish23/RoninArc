import { test, expect } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// desktop/services/sessionWatch.js + gameTracker.js: a launched game's session must end even when
// RoninArc is closed in between, the save fails, or a crash reporter stays behind.
const tracker = require("../../../desktop/services/gameTracker.js");
const { createSessionWatch, RESEND_MS } = require("../../../desktop/services/sessionWatch.js");

const EXE = "D:\\Games\\Saga\\Saga.exe";
const proc = (file: string) => ({ name: path.win32.basename(file).toLowerCase(), path: file.toLowerCase() });
const running = [proc(EXE)];

function setup() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ra-watch-")), "watched-games.json");
  const clock = { at: 1_000_000 };
  const lines: string[] = [];
  const open = () => createSessionWatch({ file, now: () => clock.at, log: (...a: unknown[]) => lines.push(a.join(" ")) });
  const launch = (watch: any) => watch.start("g1", tracker.createTracking(EXE, [], clock.at));
  const tick = (watch: any, processes: unknown, seconds = 5) => {
    clock.at += seconds * 1000;
    return watch.check(processes);
  };
  return { file, clock, lines, open, launch, tick };
}
const iso = (ms: number) => new Date(ms).toISOString();

test.describe("Watching a launched game", () => {
  test.skip(process.platform !== "win32", "Windows paths");

  test("reports the end once, at the time the game was last seen @positive", () => {
    const { clock, open, launch, tick } = setup();
    const watch = open();
    launch(watch);
    expect(tick(watch, running)).toEqual([]);
    const lastSeen = clock.at;
    expect(tick(watch, [])).toEqual([]);
    expect(tick(watch, [])).toEqual([{ gameId: "g1", endedAt: iso(lastSeen) }]);
    expect(watch.status()).toEqual({ running: [], ended: [{ gameId: "g1", endedAt: iso(lastSeen) }] });
  });

  test("an end that was not saved is sent again until it is, even after a restart @negative", () => {
    const { clock, open, launch, tick } = setup();
    let watch = open();
    launch(watch);
    tick(watch, running);
    const endedAt = iso(clock.at);
    tick(watch, []);
    tick(watch, []);
    expect(tick(watch, [], 5)).toEqual([]);
    expect(tick(watch, [], RESEND_MS / 1000)).toEqual([{ gameId: "g1", endedAt }]);
    watch = open();
    expect(tick(watch, [])).toEqual([{ gameId: "g1", endedAt }]);
    watch.saved("g1", endedAt);
    expect(watch.status()).toEqual({ running: [], ended: [] });
    expect(open().status()).toEqual({ running: [], ended: [] });
  });

  test("RoninArc closed and reopened: a game still running is still watched @positive", () => {
    const { open, launch, tick } = setup();
    launch(open());
    const before = open();
    tick(before, running);
    const after = open();
    expect(tick(after, running, 600)).toEqual([]);
    expect(after.status()).toEqual({ running: ["g1"], ended: [] });
  });

  test("RoninArc closed and reopened after the game: the session ends when it was last seen @positive", () => {
    const { clock, open, launch, tick } = setup();
    const before = open();
    launch(before);
    tick(before, running, 3000);
    const lastSeen = clock.at;
    const after = open();
    tick(after, [], 3600);
    expect(tick(after, [])).toEqual([{ gameId: "g1", endedAt: iso(lastSeen) }]);
  });

  test("a damaged watch file is ignored @negative", () => {
    const { file, open } = setup();
    fs.writeFileSync(file, "{not json");
    expect(open().status()).toEqual({ running: [], ended: [] });
  });

  test("a crash reporter left in the game's folder does not keep the session open @negative", () => {
    const { open, launch, tick } = setup();
    for (const helper of ["exec\\crs-handler.exe", "exec\\crs-uploader.exe", "UnityCrashHandler64.exe", "CrashReportClient.exe", "crashpad_handler.exe"]) {
      const watch = open();
      launch(watch);
      tick(watch, running);
      const left = [proc(`D:\\Games\\Saga\\${helper}`)];
      tick(watch, left);
      expect(tick(watch, left), helper).toHaveLength(1);
    }
  });

  test("a game with Crash in its name still counts @positive", () => {
    const tracking = tracker.createTracking("D:\\Games\\Crash\\CrashBandicoot.exe", []);
    expect(tracker.check(tracking, [proc("D:\\Games\\Crash\\CrashBandicoot.exe")])).toBe("running");
  });

  test("End session ends a watched game now @positive", () => {
    const { clock, open, launch, tick } = setup();
    const watch = open();
    launch(watch);
    tick(watch, running);
    expect(watch.finish("g1")).toEqual({ gameId: "g1", endedAt: iso(clock.at) });
    expect(watch.status().running).toEqual([]);
    expect(watch.finish("nope")).toBeNull();
  });

  test("logs which programs keep a session open, and a list that can't be read @positive", () => {
    const { lines, open, launch, tick } = setup();
    const watch = open();
    launch(watch);
    tick(watch, running);
    tick(watch, running);
    tick(watch, null);
    tick(watch, null);
    expect(lines.filter((l) => l.includes("running: saga.exe"))).toHaveLength(1);
    expect(lines.filter((l) => l.includes("couldn't read the running programs"))).toHaveLength(1);
  });

  test("reading the running programs has a time limit @negative", async () => {
    let options: any;
    const result = await tracker.listProcesses((_file: string, _args: string[], opts: any, done: Function) => {
      options = opts;
      done(new Error("timed out"), "");
    });
    expect(result).toBeNull();
    expect(options.timeout).toBeGreaterThan(0);
  });

  test("starting a game again: one that closed while RoninArc was shut ends at once, one that runs is left alone @negative", () => {
    const { clock, open, launch, tick } = setup();
    let watch = open();
    launch(watch);
    tick(watch, running);
    // RoninArc is closed; the next start reads the file back
    clock.at += 600_000;
    watch = open();
    expect(watch.has("g1")).toBe(true);
    expect(watch.releaseIfGone("g1", running)).toBeNull(); // still running: nothing changes
    const lastSeen = clock.at; // ...and seen just now
    clock.at += 60_000; // then the game is closed
    expect(watch.releaseIfGone("g1", null)).toBeNull(); // list unreadable: nothing changes
    expect(watch.status().running).toEqual(["g1"]);
    expect(watch.releaseIfGone("g1", [])).toEqual({ gameId: "g1", endedAt: iso(lastSeen) });
    expect(watch.status()).toEqual({ running: [], ended: [{ gameId: "g1", endedAt: iso(lastSeen) }] });
    expect(watch.releaseIfGone("g1", [])).toBeNull(); // already ended
    expect(watch.releaseIfGone("nope", [])).toBeNull();
  });

  test("a game started a moment ago and not yet seen is not released @negative", () => {
    const { open, launch, tick } = setup();
    const watch = open();
    launch(watch);
    tick(watch, [], 1);
    expect(watch.releaseIfGone("g1", [])).toBeNull();
    expect(watch.status().running).toEqual(["g1"]);
  });
});
