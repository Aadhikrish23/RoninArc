import test from "node:test";
import assert from "node:assert/strict";
import { requestLogLevel } from "../src/shared/logging/requestLogger";

test("the health check and the window's change poll are debug lines, so they do not fill the daily log; everything else keeps its level", () => {
  for (const path of ["/health", "/sync/changes"]) {
    assert.equal(requestLogLevel(path, 200), "debug");
    assert.equal(requestLogLevel(path, 401), "debug", "a stale session's poll is no news either");
    assert.equal(requestLogLevel(path, 503), "error", "a server error is still an error");
  }
  assert.equal(requestLogLevel("/game", 200), "info");
  assert.equal(requestLogLevel("/sync/now", 200), "info");
  assert.equal(requestLogLevel("/game", 404), "warn");
  assert.equal(requestLogLevel("/game", 500), "error");
});
