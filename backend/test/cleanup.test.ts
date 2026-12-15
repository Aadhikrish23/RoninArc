import test from "node:test";
import assert from "node:assert/strict";
import { runMigrations } from "../src/db/migrate";
import { purgeExpired, startCleanup } from "../src/db/cleanup";
import { memoryClient, ID } from "./helpers";

const NOW = new Date("2026-12-15T12:00:00.000Z");
const days = (n: number) => new Date(NOW.getTime() + n * 86_400_000);
const base = { userId: ID(1), workspaceId: ID(900) };

async function setup() {
  const m = await memoryClient();
  await runMigrations(m.client);
  return m;
}

test("purgeExpired removes expired tokens, resets and link codes and keeps live ones", async () => {
  const { client, close } = await setup();
  await client.refreshToken.createMany({
    data: [
      { id: ID(1), token: "old", expiresAt: days(-1), ...base },
      { id: ID(2), token: "live", expiresAt: days(1), ...base },
    ],
  });
  await client.passwordReset.createMany({
    data: [
      { id: ID(1), tokenHash: "old", expiresAt: days(-1), ...base },
      { id: ID(2), tokenHash: "live", expiresAt: days(1), ...base },
    ],
  });
  await client.linkCode.createMany({
    data: [
      { id: ID(1), codeHash: "old", expiresAt: days(-1), userId: ID(1), workspaceId: ID(900) },
      { id: ID(2), codeHash: "live", expiresAt: days(1), userId: ID(2), workspaceId: ID(900) },
    ],
  });
  const out = await purgeExpired(client, NOW);
  assert.deepEqual(out, { refresh_tokens: 1, password_resets: 1, link_codes: 1, tombstones: 0 });
  assert.deepEqual((await client.refreshToken.findMany()).map((r) => r.token), ["live"]);
  assert.deepEqual((await client.passwordReset.findMany()).map((r) => r.tokenHash), ["live"]);
  assert.deepEqual((await client.linkCode.findMany()).map((r) => r.codeHash), ["live"]);
  await close();
});

test("purgeExpired removes tombstones older than 90 days and keeps newer ones", async () => {
  const { client, close } = await setup();
  const t = (n: number, age: number) => ({ id: ID(n), coll: "games", docId: ID(100 + n), deletedAt: days(-age), ...base });
  await client.tombstone.createMany({ data: [t(1, 91), t(2, 89)] });
  const out = await purgeExpired(client, NOW);
  assert.equal(out.tombstones, 1);
  assert.deepEqual((await client.tombstone.findMany()).map((r) => r.id), [ID(2)]);
  await close();
});

test("startCleanup purges at once and can be stopped", async () => {
  const { client, close } = await setup();
  await client.refreshToken.create({ data: { id: ID(1), token: "old", expiresAt: new Date(Date.now() - 1000), ...base } });
  const errors: unknown[] = [];
  const timer = startCleanup(client, (e) => errors.push(e));
  try {
    for (let i = 0; i < 100 && (await client.refreshToken.count()) > 0; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(await client.refreshToken.count(), 0);
    await new Promise((r) => setTimeout(r, 500)); // let the rest of the first run finish before the database closes
    assert.deepEqual(errors, []);
  } finally {
    clearInterval(timer);
  }
  await close();
});
