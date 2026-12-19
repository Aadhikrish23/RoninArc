import test from "node:test";
import assert from "node:assert/strict";
import { get, setConfigSource, resetConfigSource } from "../src/shared/config";

async function withConfig(values: Record<string, string>, run: () => unknown) {
  setConfigSource((key) => values[key]);
  try {
    await run();
  } finally {
    resetConfigSource();
  }
}

test("config reads the environment at call time, and a replaced source has no environment fallback", async () => {
  process.env.SEAM_PROBE = "from-env";
  assert.equal(get("SEAM_PROBE"), "from-env");
  await withConfig({ OTHER: "x" }, () => {
    assert.equal(get("SEAM_PROBE"), undefined);
    assert.equal(get("OTHER"), "x");
  });
  process.env.SEAM_PROBE = "changed";
  assert.equal(get("SEAM_PROBE"), "changed");
  delete process.env.SEAM_PROBE;
});

test("AI settings follow the configuration source set after the files were imported", async () => {
  const { AIConfig } = await import("../src/modules/ai/config/AIConfig");
  await withConfig({ AI_PROVIDER: "nvidia", NVIDIA_MODEL: "m1", NVIDIA_TIMEOUT: "5" }, () => {
    assert.equal(AIConfig.aiProvider, "nvidia");
    assert.equal(AIConfig.nvidiaModel, "m1");
    assert.equal(AIConfig.nvidiaTimeout, 5);
    assert.ok(AIConfig.nvidiaFallbackModels.length > 0);
  });
});

test("loggers made at import time write to the host logger once one is given", async () => {
  const { moduleLogger, useHostLogger } = await import("../src/shared/logging/logger");
  const log = moduleLogger("probe");
  const lines: unknown[] = [];
  const host = (bindings: object): any => ({
    info: (message: string, fields?: object) => lines.push(["info", message, { ...bindings, ...fields }]),
    warn: (message: string) => lines.push(["warn", message]),
    error: (message: string, fields?: object) => lines.push(["error", message, fields]),
    child: (more: object) => host({ ...bindings, ...more }),
  });
  useHostLogger(host({}));
  log.debug("dropped");
  log.info({ count: 2 }, "hello");
  log.error({ err: new Error("token=abc123") }, "failed");
  assert.deepEqual(lines, [
    ["info", "hello", { module: "probe", count: 2 }],
    ["error", "failed", { error: "token=[REDACTED]" }],
  ]);
});
