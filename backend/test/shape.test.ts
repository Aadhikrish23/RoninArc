import test from "node:test";
import assert from "node:assert/strict";
import { toApi, gameToApi } from "../src/db/shape";

const A = "a".repeat(24);

test("toApi adds _id, keeps id and drops workspaceId and syncedUpdatedAt", () => {
  assert.deepEqual(
    toApi({ id: A, title: "x", workspaceId: "w", syncedUpdatedAt: new Date(0) }),
    { _id: A, id: A, title: "x" },
  );
});

test("gameToApi sets imageURL from the selected artwork source", () => {
  const out = gameToApi({ id: A, title: "g", workspaceId: "w", artwork: { selectedSource: "igdb", sources: { igdb: "u" } } });
  assert.equal(out.imageURL, "u");
  assert.equal(out._id, A);
  assert.equal("workspaceId" in out, false);
});

test("gameToApi gives an empty imageURL when the source or artwork is missing", () => {
  assert.equal(gameToApi({ id: A, artwork: { selectedSource: "igdb", sources: {} } }).imageURL, "");
  assert.equal(gameToApi({ id: A, artwork: null }).imageURL, "");
  assert.equal(gameToApi({ id: A }).imageURL, "");
});
