import test from "node:test";
import assert from "node:assert/strict";
import { get, setConfigSource, resetConfigSource } from "../src/shared/config";
import { isId, isUserId, newId } from "../src/db/ids";
import { initDb, useDb, db, closeDb } from "../src/db/client";
import { runMigrations } from "../src/db/migrate";
import { setSyncHooks } from "../src/db/syncHooks";
import { workspaceIdFor, useWorkspaceProvider, runInWorkspace, contextWorkspaceProvider } from "../src/db/workspace";
import { profiles, useProfileStore } from "../src/modules/profile/profileStore";
import epicAuthService from "../src/modules/providers/epic/epicAuthService";
import authMiddleware, { useAuthenticator } from "../src/modules/auth/authMiddleware";
import { memoryClient, testEnv, ID } from "./helpers";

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

const UUID = "3f2b8c1a-9d4e-4f6a-8b2c-1e5d7a9c0b34";

test("a user id is a 24-hex id or a uuid; an entity id is still only 24-hex", () => {
  assert.ok(isUserId(newId()));
  assert.ok(isUserId(UUID));
  assert.ok(isUserId(UUID.toUpperCase()));
  for (const bad of ["", "abc", `${UUID}x`, undefined, 5]) assert.equal(isUserId(bad), false);
  assert.equal(isId(UUID), false);
});

test("an injected client is used as it is (no migrations, no environment), and sync hooks can be switched off", async () => {
  const m = await memoryClient();
  try {
    await runMigrations(m.client); // the host's migrations, not useDb's
    useDb(m.client);
    const note = (id: string) => ({ id, userId: ID(1), workspaceId: ID(900), gameId: ID(50), content: "n", updatedAt: new Date() });
    await db().note.createMany({ data: [note(ID(1)), note(ID(2)), note(ID(3)), note(ID(4))] });
    setSyncHooks({ tombstones: false });
    await db().note.delete({ where: { id: ID(1) } });
    await db().$transaction((tx) => tx.note.deleteMany({ where: { id: ID(2) } }));
    assert.equal(await db().tombstone.count(), 0);
    setSyncHooks({ tombstones: true });
    await db().note.delete({ where: { id: ID(3) } });
    assert.equal(await db().tombstone.count(), 1);
  } finally {
    setSyncHooks({ tombstones: true });
    await closeDb();
    await m.close();
  }
});

test("useDb on an empty database creates nothing", async () => {
  const m = await memoryClient();
  try {
    useDb(m.client);
    const { rows } = await m.pg.query(`SELECT 1 FROM information_schema.schemata WHERE schema_name = 'roninarc'`);
    assert.equal(rows.length, 0);
  } finally {
    await closeDb();
    await m.close();
  }
});

test("a workspace provider replaces the users-table lookup, per request", async () => {
  useWorkspaceProvider(contextWorkspaceProvider);
  try {
    const later = <T>(value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), 5));
    const both = await Promise.all([
      runInWorkspace("ws-a", async () => (await later(0), workspaceIdFor(UUID))),
      runInWorkspace("ws-b", () => workspaceIdFor(UUID)),
    ]);
    assert.deepEqual(both, ["ws-a", "ws-b"]);
    await assert.rejects(workspaceIdFor(UUID), /workspace/);
  } finally {
    useWorkspaceProvider(null);
  }
});

test("store connections go through the profile store that is in use", async () => {
  const saved = new Map<string, any>();
  useProfileStore({
    readProviders: async (userId) => saved.get(userId) ?? {},
    setProvider: async (userId, key, value) => void saved.set(userId, { [key]: value }),
    patchProvider: async () => undefined,
    clearProvider: async (userId) => void saved.delete(userId),
    displayName: async () => "Hina person",
    setDisplayName: async () => undefined,
  });
  try {
    await epicAuthService.connect(UUID, { epicAccountId: "e1", displayName: "Ronin", refreshToken: "r" });
    assert.equal((await epicAuthService.verifyConnection(UUID)).displayName, "Ronin");
    await epicAuthService.disconnect(UUID);
    assert.equal((await epicAuthService.verifyConnection(UUID)).connected, false);
  } finally {
    useProfileStore(null);
  }
});

test("the users table is the default profile store", async () => {
  const { env, cleanup } = await testEnv();
  try {
    await initDb(env);
    const id = newId();
    await db().user.create({ data: { id, username: "probe", passwordHash: "x" } });
    await profiles().setDisplayName(id, "Ronin");
    await profiles().setProvider(id, "steam", { steamId64: "1", connectedAt: new Date() });
    assert.equal(await profiles().displayName(id), "Ronin");
    assert.ok((await profiles().readProviders(id)).steam?.connectedAt instanceof Date);
  } finally {
    await closeDb();
    await cleanup();
  }
});

test("the routes' sign-in check can be replaced by the host's", () => {
  let passed = 0;
  useAuthenticator((req, _res, next) => ((req.user = { id: UUID, name: "" }), next()));
  try {
    const req = { headers: {} } as any;
    authMiddleware(req, {} as any, () => passed++);
    assert.equal(req.user.id, UUID);
    assert.equal(passed, 1);
  } finally {
    useAuthenticator(null);
  }
  let refused: unknown;
  authMiddleware({ headers: {} } as any, {} as any, (error?: unknown) => (refused = error));
  assert.equal((refused as { statusCode: number }).statusCode, 401);
});
