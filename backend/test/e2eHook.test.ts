import test from "node:test";
import assert from "node:assert/strict";
import { e2eSqlHookEnabled } from "../src/db/e2eHook";

function withEnv(env: Record<string, string | undefined>, run: () => void) {
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    run();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("the test-only SQL route is on only when E2E_SQL_HOOK=1 and the process is not the packaged app", () => {
  withEnv({ E2E_SQL_HOOK: undefined, ELECTRON_EMBEDDED: undefined, CLOUD_MODE: undefined }, () => assert.equal(e2eSqlHookEnabled(), false));
  withEnv({ E2E_SQL_HOOK: "1", ELECTRON_EMBEDDED: undefined, CLOUD_MODE: undefined }, () => assert.equal(e2eSqlHookEnabled(), true));
  withEnv({ E2E_SQL_HOOK: "1", ELECTRON_EMBEDDED: "1" }, () => assert.equal(e2eSqlHookEnabled(), false));
  withEnv({ E2E_SQL_HOOK: "0", ELECTRON_EMBEDDED: undefined }, () => assert.equal(e2eSqlHookEnabled(), false));
  withEnv({ E2E_SQL_HOOK: "1", ELECTRON_EMBEDDED: undefined, CLOUD_MODE: "true" }, () => assert.equal(e2eSqlHookEnabled(), false));
});
