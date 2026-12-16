import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initDb, db, closeDb, pgAdapter, EMBEDDED_POOL_MAX, EMBEDDED_POOL_IDLE_MS } from "../src/db/client";
import pg from "pg";
import { engine, testEnv } from "./helpers";

test("db() before initDb throws", () => {
  assert.throws(() => db(), /Database not initialised: call initDb\(\) first/);
});

test("initDb with no database configured throws", async () => {
  await assert.rejects(initDb({}), /No database configured: set DATABASE_URL or PGLITE_DIR/);
});

test("initDb migrates, caches the client, and closeDb clears it", async () => {
  const { env, cleanup } = await testEnv();
  try {
    const first = await initDb(env);
    assert.equal(db(), first);
    assert.equal(await initDb(env), first, "second call returns the same client");
    const rows = await first.$queryRawUnsafe<{ name: string }[]>(`select name from roninarc._migrations order by name`);
    assert.equal(rows.length, 2);
    // The tombstone extension is on the shared client.
    const ws = { userId: "a".repeat(24), workspaceId: "b".repeat(24) };
    await first.note.create({ data: { id: "1".repeat(24), gameId: "c".repeat(24), content: "x", updatedAt: new Date(), ...ws } });
    await first.note.deleteMany({});
    assert.equal(await first.tombstone.count(), 1);
    await closeDb();
    assert.throws(() => db(), /Database not initialised/);
    await closeDb(); // closing twice is harmless
  } finally {
    await closeDb();
    await cleanup();
  }
});

test("many parallel queries on the shared client all finish", async () => {
  const { env, cleanup } = await testEnv();
  try {
    const d = await initDb(env);
    const results = await Promise.all([
      ...Array.from({ length: 40 }, () => d.user.count()),
      ...Array.from({ length: 5 }, () => d.$transaction(async (tx) => tx.user.count())),
    ]);
    assert.equal(results.length, 45);
  } finally {
    await closeDb();
    await cleanup();
  }
});

test("a database keeps its data and its migrations across restarts", async () => {
  // PGlite: a folder. Postgres: the same database opened again.
  const dir = engine === "pglite" ? fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-pglite-")) : "";
  const fresh = engine === "pglite" ? null : await testEnv();
  const env = fresh ? fresh.env : ({ PGLITE_DIR: dir } as NodeJS.ProcessEnv);
  try {
    const first = await initDb(env);
    await first.user.create({ data: { id: "1".repeat(24), username: "kept", passwordHash: "x" } });
    await closeDb();
    const second = await initDb(env);
    assert.equal(await second.user.count(), 1);
    const rows = await second.$queryRawUnsafe<{ n: number }[]>(`select count(*)::int as n from roninarc._migrations`);
    assert.equal(rows[0].n, 2, "migrations are not applied twice");
    await closeDb();
  } finally {
    await closeDb();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    await fresh?.cleanup();
  }
});

test("timestamps round-trip whatever time zone the Postgres server is set to", { skip: engine === "pglite" && "PGlite has no server time zone" }, async () => {
  const { env, cleanup } = await testEnv();
  const name = new URL(env.DATABASE_URL as string).pathname.slice(1);
  const adminUrl = new URL(env.DATABASE_URL as string);
  adminUrl.pathname = "/postgres";
  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  try {
    await admin.query(`ALTER DATABASE ${name} SET timezone = 'Asia/Kolkata'`);
    const d = await initDb(env);
    const at = new Date("2026-12-15T12:52:10.448Z");
    await d.note.create({ data: { id: "1".repeat(24), userId: "a".repeat(24), workspaceId: "b".repeat(24), gameId: "c".repeat(24), content: "x", updatedAt: at } });
    assert.equal((await d.note.findFirstOrThrow()).updatedAt.toISOString(), at.toISOString());
    // And the instant stored is the right one, as another client (or the importer's raw SQL) sees it.
    const [row] = await d.$queryRawUnsafe<{ iso: string }[]>(`select to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as iso from roninarc.notes`);
    assert.equal(row.iso, at.toISOString());
    // A timestamp written by raw SQL reads back right through Prisma.
    await d.$executeRawUnsafe(`update roninarc.notes set updated_at = $1::timestamptz`, at.toISOString());
    assert.equal((await d.note.findFirstOrThrow()).updatedAt.toISOString(), at.toISOString());
  } finally {
    await closeDb();
    await admin.end();
    await cleanup();
  }
});

test("the packaged PC app keeps a small pool and lets idle connections go; the cloud keeps the driver defaults; the UTC pin stays", () => {
  const configOf = (env: NodeJS.ProcessEnv) => (pgAdapter("postgres://u:p@127.0.0.1:1/db", env) as unknown as { config: { max?: number; idleTimeoutMillis?: number; options?: string } }).config;
  assert.equal(configOf({ ELECTRON_EMBEDDED: "1" }).max, EMBEDDED_POOL_MAX);
  assert.equal(configOf({ ELECTRON_EMBEDDED: "1" }).idleTimeoutMillis, EMBEDDED_POOL_IDLE_MS);
  assert.equal(EMBEDDED_POOL_MAX, 1);
  assert.equal(EMBEDDED_POOL_IDLE_MS, 500);
  for (const env of [{}, { ELECTRON_EMBEDDED: "0" }]) {
    assert.equal(configOf(env).max, undefined);
    assert.equal(configOf(env).idleTimeoutMillis, undefined);
  }
  // The overrides win, on either side.
  assert.equal(configOf({ ELECTRON_EMBEDDED: "1", DB_POOL_MAX: "3", DB_POOL_IDLE_MS: "2000" }).max, 3);
  assert.equal(configOf({ ELECTRON_EMBEDDED: "1", DB_POOL_MAX: "3", DB_POOL_IDLE_MS: "2000" }).idleTimeoutMillis, 2000);
  assert.equal(configOf({ DB_POOL_MAX: "2" }).max, 2);
  for (const env of [{ ELECTRON_EMBEDDED: "1" }, {}]) assert.equal(configOf(env).options, "-c timezone=UTC");
});
