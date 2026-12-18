import test from "node:test";
import assert from "node:assert/strict";
import { buildPlayHistory, buildTasteProfile, rankBacklog, type LibrarySignalGame } from "../src/modules/recommendation/recommendationEngine";

const NOW = Date.UTC(2026, 11, 18, 20, 0, 0);
const HOUR = 3600 * 1000;

const game = (title: string, extra: Partial<LibrarySignalGame> = {}): LibrarySignalGame => ({
  _id: title,
  title,
  tags: ["Action", "RPG"],
  styles: [],
  series: [],
  developers: [],
  progressStatus: "none",
  rating: null,
  playMinutes: 0,
  ...extra,
});

const rank = (library: LibrarySignalGame[], extra: Record<string, unknown> = {}) =>
  rankBacklog(library, buildTasteProfile(library), { limit: 3, now: NOW, history: buildPlayHistory(library), ...extra } as any);

const souls = (title: string, extra: Partial<LibrarySignalGame> = {}) =>
  game(title, { developers: ["FromSoftware"], styles: ["souls-like"], ...extra });

// A Souls fan with three unplayed Souls games and one unplayed cozy game.
const soulsFan = () => [
  souls("Dark Souls Remastered", { progressStatus: "completed", playMinutes: 120 * 60, series: ["Dark Souls"] }),
  souls("Elden Ring", { progressStatus: "completed", playMinutes: 80 * 60 }),
  souls("Bloodborne", { progressStatus: "plan" }),
  souls("Dark Souls II", { progressStatus: "plan", series: ["Dark Souls"] }),
  souls("Dark Souls III", { progressStatus: "plan", series: ["Dark Souls"] }),
  game("It Takes Two", { tags: ["Adventure", "Casual"], styles: ["cozy", "co-op"], progressStatus: "plan" }),
];

test("reasons quote the user's own hours, not 'you marked it Plan to Play'", () => {
  const picks = rank(soulsFan());
  const text = picks.flatMap((p) => p.reasons).join(" | ");
  assert.match(text, /You've put 200h into Souls-like games and finished 2/);
  assert.doesNotMatch(text, /marked it Plan to Play/);
});

test("three picks are not three games hanging off the same favourite", () => {
  const picks = rank(soulsFan());
  const darkSouls = picks.filter((p) => /^Dark Souls/.test(p.title));
  assert.ok(darkSouls.length <= 1, `got ${picks.map((p) => p.title).join(", ")}`);
  assert.equal(picks.length, 3);
});

test("a different history gives different picks and different reasons", () => {
  const cozyFan = [
    game("Stardew Valley", { tags: ["Simulation", "Casual"], styles: ["farming", "cozy"], progressStatus: "playing", playMinutes: 90 * 60, lastPlayedAt: NOW - 3 * 24 * HOUR }),
    game("Unpacking", { tags: ["Puzzle", "Casual"], styles: ["cozy"], progressStatus: "completed", playMinutes: 6 * 60 }),
    game("Spiritfarer", { tags: ["Simulation", "Casual"], styles: ["cozy"], progressStatus: "plan" }),
    souls("Bloodborne", { progressStatus: "plan" }),
    souls("Dark Souls III", { progressStatus: "plan" }),
  ];
  const a = rank(soulsFan());
  const b = rank(cozyFan);
  assert.notDeepEqual(a.map((p) => p.title), b.map((p) => p.title));
  assert.equal(b[0].title, "Stardew Valley");
  assert.match(b[0].reasons[0], /You're 90h in, last played 3 days ago/);
  assert.notDeepEqual(a[0].reasons, b[0].reasons);
});

test("the same state always gives the same answer", () => {
  assert.deepEqual(rank(soulsFan()), rank(soulsFan()));
});

test("a game you just played drops out of 'what next'", () => {
  const library = soulsFan().concat(
    game("Hades", { tags: ["Action", "Indie"], styles: ["roguelite"], progressStatus: "playing", playMinutes: 30 * 60, lastPlayedAt: NOW - 2 * HOUR }),
    game("Celeste", { tags: ["Platformer", "Indie"], progressStatus: "playing", playMinutes: 10 * 60, lastPlayedAt: NOW - 5 * 24 * HOUR }),
  );
  const before = rank(library, { session: true });
  const after = rank(library.map((g) => (g.title === "Celeste" ? { ...g, lastPlayedAt: NOW - HOUR } : g)), { session: true });
  assert.ok(before.map((p) => p.title).includes("Celeste"));
  assert.ok(before.findIndex((p) => p.title === "Celeste") < before.findIndex((p) => p.title === "Hades"));
  assert.ok(after.findIndex((p) => p.title === "Celeste") > before.findIndex((p) => p.title === "Celeste") || !after.some((p) => p.title === "Celeste"));
});

test("completed and dropped games are never suggested, unless a replay is asked for", () => {
  const library = [
    game("Finished One", { progressStatus: "completed", playMinutes: 20 * 60 }),
    game("Dropped One", { progressStatus: "dropped", playMinutes: 3 * 60 }),
    game("Next One", { progressStatus: "plan" }),
  ];
  assert.deepEqual(rank(library).map((p) => p.title), ["Next One"]);
  const replay = rank(library, { replay: true });
  assert.ok(replay.some((p) => p.title === "Finished One"));
  assert.ok(!replay.some((p) => p.title === "Dropped One"));
  assert.match(replay.find((p) => p.title === "Finished One")!.reasons[0], /finished it after 20h/);
});

test("a cozy mood picks the library's cozy game and names the contrast with the history", () => {
  const library = soulsFan();
  const history = buildPlayHistory(library);
  assert.equal(history.heavy?.label, "Souls-like");
  const picks = rank(library.filter((g) => g.styles.includes("cozy")), { mood: [{ slug: "cozy", label: "Cozy" }], contrast: true, history });
  assert.equal(picks[0].title, "It Takes Two");
  assert.equal(picks[0].reasons[0], "Cozy, like you asked");
  assert.equal(picks[0].reasons[1], "A change of pace after 200h of Souls-like");
});

test("mood with nothing cozy in the library returns nothing to stretch", () => {
  const library = soulsFan().filter((g) => !g.styles.includes("cozy"));
  const picks = rank(library.filter((g) => g.styles.includes("cozy")), { mood: [{ slug: "cozy", label: "Cozy" }] });
  assert.deepEqual(picks, []);
});

test("with no history, picks fall back to honest status text and invent no numbers", () => {
  const library = [game("Alpha", { progressStatus: "plan" }), game("Beta", { progressStatus: "plan", tags: ["Puzzle"] })];
  const picks = rank(library);
  assert.equal(picks.length, 2);
  for (const p of picks) {
    assert.deepEqual(p.reasons, ["You marked it Plan to Play"]);
    assert.doesNotMatch(p.reasons.join(), /\d+h/);
  }
  assert.deepEqual(rank([]), []);
});
