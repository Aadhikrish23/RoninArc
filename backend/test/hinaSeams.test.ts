import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { runInWorkspace, scopedKey } from "../src/db/workspace";
import recentExchanges from "../src/modules/ai/conversation/RecentExchanges";

const SRC = path.resolve(__dirname, "..", "src");

/** Every source file the module entry pulls in, by following its relative imports. */
function reachable(entry: string): string[] {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const [, spec] of readFileSync(file, "utf8").matchAll(/^(?:import|export)\s(?!type\s)[^;]*?["'](\.[^"']+)["']/gm)) {
      const base = path.resolve(path.dirname(file), spec);
      const found = [`${base}.ts`, path.join(base, "index.ts")].find((f) => existsSync(f));
      if (found) queue.push(found);
    }
  }
  return [...seen].map((f) => path.relative(SRC, f).replace(/\\/g, "/")).filter((f) => !f.startsWith("generated/"));
}

/** A file without its comments, which may mention the environment. */
const code = (file: string) => readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");

/** Read the environment on purpose: the default configuration source, and settings that only tune the standalone server. */
const MAY_READ_ENV = ["shared/config.ts", "shared/offline.ts", "shared/rateLimit.ts", "db/e2eHook.ts"];

test("what the module loads reads its settings from the configuration source, not process.env", () => {
  const offenders = reachable(path.join(SRC, "hina.ts")).filter((f) => !MAY_READ_ENV.includes(f) && /process\.env\b/.test(code(path.join(SRC, f))));
  assert.deepEqual(offenders, []);
});

test("what the assistant remembers of one workspace does not show in another", () => {
  assert.equal(scopedKey("u"), "u");
  runInWorkspace("one", () => recentExchanges.add("u", "hi", "hello"));
  assert.deepEqual(runInWorkspace("two", () => recentExchanges.get("u")), []);
  assert.equal(runInWorkspace("one", () => recentExchanges.get("u")).length, 1);
  assert.deepEqual(recentExchanges.get("u"), []);
});
