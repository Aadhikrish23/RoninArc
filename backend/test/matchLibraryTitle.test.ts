import { test } from "node:test";
import assert from "node:assert/strict";
import { matchLibraryTitle } from "../src/modules/ai/domains/games/context/matchLibraryTitle";

const lib = [{ title: "Trine" }, { title: "Trine 2: Complete Story" }, { title: "Trine 4: The Nightmare Prince" }, { title: "Trinity Fusion" }, { title: "God of War" }];

test("a series name finds every game of it, and not look-alikes", () => {
  assert.deepEqual(matchLibraryTitle(lib, "Trine series").map((g) => g.title), ["Trine", "Trine 2: Complete Story", "Trine 4: The Nightmare Prince"]);
});
test("an exact title wins, in any case", () => {
  assert.deepEqual(matchLibraryTitle(lib, "god of war").map((g) => g.title), ["God of War"]);
});
test("a game that is not owned finds nothing", () => {
  assert.deepEqual(matchLibraryTitle(lib, "Hades"), []);
  assert.deepEqual(matchLibraryTitle(lib, "Trin"), []);
});
