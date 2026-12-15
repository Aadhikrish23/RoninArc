import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initDb, db, closeDb } from "../src/db/client";

test("db() before initDb throws", () => {
  assert.throws(() => db(), /Database not initialised: call initDb\(\) first/);
});

test("initDb with no database configured throws", async () => {
  await assert.rejects(initDb({}), /No database configured: set DATABASE_URL or PGLITE_DIR/);
});

test("initDb on PGlite migrates, caches the client, and closeDb clears it", async () => {
  const first = await initDb({ PGLITE_DIR: "memory://" } as NodeJS.ProcessEnv);
  assert.equal(db(), first);
  assert.equal(await initDb({ PGLITE_DIR: "memory://" } as NodeJS.ProcessEnv), first, "second call returns the same client");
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
});

test("many parallel queries on the single PGlite connection all finish", async () => {
  const d = await initDb({ PGLITE_DIR: "memory://" } as NodeJS.ProcessEnv);
  const results = await Promise.all([
    ...Array.from({ length: 40 }, () => d.user.count()),
    ...Array.from({ length: 5 }, () => d.$transaction(async (tx) => tx.user.count())),
  ]);
  assert.equal(results.length, 45);
  await closeDb();
});

test("a PGlite folder keeps its data and its migrations across restarts", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roninarc-pglite-"));
  try {
    const first = await initDb({ PGLITE_DIR: dir } as NodeJS.ProcessEnv);
    await first.user.create({ data: { id: "1".repeat(24), username: "kept", passwordHash: "x" } });
    await closeDb();
    const second = await initDb({ PGLITE_DIR: dir } as NodeJS.ProcessEnv);
    assert.equal(await second.user.count(), 1);
    const rows = await second.$queryRawUnsafe<{ n: number }[]>(`select count(*)::int as n from roninarc._migrations`);
    assert.equal(rows[0].n, 2, "migrations are not applied twice");
    await closeDb();
  } finally {
    await closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
