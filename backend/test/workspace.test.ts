import test from "node:test";
import assert from "node:assert/strict";
import { initDb, db, closeDb } from "../src/db/client";
import { isId, newId } from "../src/db/ids";
import { createPersonalWorkspace, workspaceIdFor, clearWorkspaceCache } from "../src/db/workspace";
import { testEnv } from "./helpers";

async function withDb(run: () => Promise<void>) {
  const { env, cleanup } = await testEnv();
  try {
    await initDb(env);
    await run();
  } finally {
    await closeDb();
    await cleanup();
  }
}

const makeUser = (id = newId(), extra: Record<string, unknown> = {}) =>
  db().user.create({ data: { id, username: `u-${id}`, passwordHash: "x", ...extra } });

test("createPersonalWorkspace makes one workspace owned by the user and points the user at it", () =>
  withDb(async () => {
    const user = await makeUser();
    const id = await db().$transaction((tx) => createPersonalWorkspace(tx, user.id, "Ronin"));
    assert.ok(isId(id));
    const workspaces = await db().workspace.findMany({ where: { ownerUserId: user.id } });
    assert.equal(workspaces.length, 1);
    assert.equal(workspaces[0].id, id);
    assert.equal(workspaces[0].name, "Ronin");
    assert.equal((await db().user.findUniqueOrThrow({ where: { id: user.id } })).personalWorkspaceId, id);
  }));

test("workspaceIdFor returns the user's personal workspace", () =>
  withDb(async () => {
    const user = await makeUser();
    const id = await db().$transaction((tx) => createPersonalWorkspace(tx, user.id, "Ronin"));
    assert.equal(await workspaceIdFor(user.id), id);
    assert.equal(await workspaceIdFor(user.id), id, "second call (cached) gives the same id");
  }));

test("a user with no workspace gets one on the first call, and only one however many ask at once", () =>
  withDb(async () => {
    const user = await makeUser(newId(), { displayName: "Old Account" });
    const ids = await Promise.all(Array.from({ length: 8 }, () => workspaceIdFor(user.id)));
    assert.equal(new Set(ids).size, 1);
    const workspaces = await db().workspace.findMany({ where: { ownerUserId: user.id } });
    assert.equal(workspaces.length, 1);
    assert.equal(workspaces[0].id, ids[0]);
    assert.equal(workspaces[0].name, "Old Account");
    assert.equal((await db().user.findUniqueOrThrow({ where: { id: user.id } })).personalWorkspaceId, ids[0]);
  }));

test("workspaceIdFor for a user that does not exist throws and creates nothing", () =>
  withDb(async () => {
    await assert.rejects(workspaceIdFor(newId()), /User not found/);
    assert.equal(await db().workspace.count(), 0);
  }));

test("the cache can be cleared, and closeDb clears it", () =>
  withDb(async () => {
    const user = await makeUser();
    const first = await workspaceIdFor(user.id);
    // Behind the cache's back: the user now points at another workspace.
    const other = newId();
    await db().workspace.create({ data: { id: other, name: "Other", ownerUserId: user.id } });
    await db().user.update({ where: { id: user.id }, data: { personalWorkspaceId: other } });
    assert.equal(await workspaceIdFor(user.id), first, "still cached");
    clearWorkspaceCache();
    assert.equal(await workspaceIdFor(user.id), other);
  }));

test("a closed and reopened database does not serve a stale cached workspace", async () => {
  const { env, cleanup } = await testEnv();
  try {
    await initDb(env);
    const user = await makeUser("a".repeat(24));
    const first = await workspaceIdFor(user.id);
    await closeDb();
    await cleanup();
    const next = await testEnv();
    try {
      await initDb(next.env);
      await makeUser("a".repeat(24));
      const second = await workspaceIdFor("a".repeat(24));
      assert.notEqual(second, first, "a different database has a different workspace for the same user id");
    } finally {
      await closeDb();
      await next.cleanup();
    }
  } finally {
    await closeDb();
  }
});
