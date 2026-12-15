import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { initDb, db, closeDb } from "../src/db/client";
import { isId, newId } from "../src/db/ids";
import { workspaceIdFor } from "../src/db/workspace";
import * as auth from "../src/modules/auth/authService";
import { resetPassword } from "../src/modules/auth/passwordReset";
import { cutOffTokens, tokensValidAfter } from "../src/modules/auth/tokenCutoff";
import { clearProvider, deleteAccountRows, findUserByEmail, patchProvider, readProviders, setProvider } from "../src/modules/auth/userStore";
import { testEnv } from "./helpers";

process.env.JWT_SECRET ||= "unit-test-secret";
delete process.env.CLOUD_API_URL;

/** `cloud`: runs as RoninArc Cloud, where nothing talks to the Mongo-backed sync links (not connected in unit tests). */
async function withDb(run: () => Promise<void>, { cloud = false } = {}) {
  const { env, cleanup } = await testEnv();
  const before = process.env.CLOUD_MODE;
  if (cloud) process.env.CLOUD_MODE = "true";
  try {
    await initDb(env);
    await run();
  } finally {
    if (before === undefined) delete process.env.CLOUD_MODE;
    else process.env.CLOUD_MODE = before;
    await closeDb();
    await cleanup();
  }
}

const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const PASSWORD = "correct horse battery";
const signUp = (email: string, password = PASSWORD, name = "Ronin") => auth.registerUser(name, password, email);
const statusOf = (error: unknown) => (error as { statusCode?: number }).statusCode;

test("sign-up creates the account, its personal workspace and a hashed refresh token together", () =>
  withDb(async () => {
    const result = await signUp("New.Person@Example.com");
    assert.equal(result.userdata.email, "new.person@example.com");
    const user = await db().user.findFirstOrThrow({ where: { email: "new.person@example.com" } });
    assert.ok(isId(user.id));
    assert.ok(user.personalWorkspaceId && isId(user.personalWorkspaceId));
    const workspace = await db().workspace.findUniqueOrThrow({ where: { id: user.personalWorkspaceId } });
    assert.equal(workspace.ownerUserId, user.id);
    assert.equal(await db().workspace.count(), 1);
    const [token] = await db().refreshToken.findMany({ where: { userId: user.id } });
    assert.equal(token.token, sha256(result.refreshToken));
    assert.equal(token.workspaceId, user.personalWorkspaceId);
    assert.equal(await workspaceIdFor(user.id), user.personalWorkspaceId);
  }));

test("an email already used is a 409 whatever its letter case, and no half-made account is left behind", () =>
  withDb(async () => {
    await signUp("dup@example.com");
    await assert.rejects(signUp("DUP@Example.com", "another password"), (e) => statusOf(e) === 409);
    assert.equal(await db().user.count(), 1);
    assert.equal(await db().workspace.count(), 1);
    assert.equal((await findUserByEmail("DUP@EXAMPLE.COM"))?.email, "dup@example.com");
  }));

test("six simultaneous sign-ups for one email make exactly one account", () =>
  withDb(async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, (_, i) => signUp(i % 2 ? "Race@Example.com" : "race@example.com", `${PASSWORD} ${i}`, `Racer ${i}`)),
    );
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    for (const r of results) if (r.status === "rejected") assert.equal(statusOf(r.reason), 409);
    assert.equal(await db().user.count(), 1);
    assert.equal(await db().workspace.count(), 1);
  }));

test("the same fresh sign-up sent twice signs in the second time", () =>
  withDb(async () => {
    const first = await signUp("twice@example.com");
    const second = await signUp("twice@example.com");
    assert.equal(first.userdata.email, second.userdata.email);
    assert.equal(await db().user.count(), 1);
    assert.equal(await db().refreshToken.count(), 2);
  }));

test("accounts with an empty or no email do not block each other or a real email", () =>
  withDb(async () => {
    for (const [i, email] of ["", "", null, null].entries()) {
      await db().user.create({ data: { id: newId(), username: `legacy-${i}`, email, passwordHash: "x" } });
    }
    const result = await signUp("real@example.com");
    assert.equal(result.userdata.email, "real@example.com");
    assert.equal(await db().user.count(), 5);
  }));

test("a PC sign-up can name the account's id, once", () =>
  withDb(async () => {
    const id = newId();
    await auth.registerUser("Pc", "", "pc@example.com", { id, passwordHash: await (await import("bcryptjs")).hash(PASSWORD, 4) });
    assert.equal((await db().user.findUniqueOrThrow({ where: { id } })).email, "pc@example.com");
    await assert.rejects(auth.registerUser("Other", PASSWORD, "other@example.com", { id }), (e) => statusOf(e) === 409);
    await assert.rejects(auth.registerUser("Other", PASSWORD, "other@example.com", { id: "not-an-id" }), (e) => statusOf(e) === 409);
  }));

test("sign-in by email in any case; wrong password is a 401; an old account signs in with its name only without an email", () =>
  withDb(async () => {
    await signUp("login@example.com");
    assert.equal((await auth.loginUser("LOGIN@example.com", PASSWORD)).userdata.email, "login@example.com");
    await assert.rejects(auth.loginUser("login@example.com", "wrong"), (e) => statusOf(e) === 401);
    const handle = (await db().user.findFirstOrThrow({ where: { email: "login@example.com" } })).username;
    await assert.rejects(auth.loginUser(handle, PASSWORD), (e) => statusOf(e) === 400); // has an email: no name sign-in
    await db().user.updateMany({ where: { email: "login@example.com" }, data: { email: null } });
    assert.equal((await auth.loginUser(handle, PASSWORD)).userdata.email, null);
  }));

test("a refresh token works once, five at the same moment succeed once, an old raw token works once and is replaced by a hash", () =>
  withDb(async () => {
    const { refreshToken } = await signUp("refresh@example.com");
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => auth.refreshAccessToken(refreshToken)));
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    for (const r of results) if (r.status === "rejected") assert.equal(statusOf(r.reason), 401);

    const user = await db().user.findFirstOrThrow({ where: { email: "refresh@example.com" } });
    const raw = crypto.randomBytes(64).toString("hex");
    await db().refreshToken.create({ data: { id: newId(), userId: user.id, workspaceId: user.personalWorkspaceId!, token: raw, expiresAt: new Date(Date.now() + 86_400_000) } });
    const next = await auth.refreshAccessToken(raw);
    await assert.rejects(auth.refreshAccessToken(raw), (e) => statusOf(e) === 401);
    const stored = (await db().refreshToken.findMany({ where: { userId: user.id } })).map((t) => t.token);
    assert.ok(!stored.includes(raw));
    assert.ok(stored.includes(sha256(next.refreshToken)));
  }));

test("an expired refresh token says expired; a stolen stored hash can not be presented", () =>
  withDb(async () => {
    const { refreshToken } = await signUp("expired@example.com");
    await db().refreshToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    await assert.rejects(auth.refreshAccessToken(refreshToken), /Refresh token expired/);
    await assert.rejects(auth.refreshAccessToken(sha256(refreshToken)), /Refresh token revoked/);
  }));

test("logout revokes the token; changing the password signs every device out and cuts off older access tokens", () =>
  withDb(async () => {
    const a = await signUp("pw@example.com");
    await auth.revokeRefreshToken(a.refreshToken);
    await assert.rejects(auth.refreshAccessToken(a.refreshToken), (e) => statusOf(e) === 401);

    const b = await auth.loginUser("pw@example.com", PASSWORD);
    const user = await db().user.findFirstOrThrow({ where: { email: "pw@example.com" } });
    assert.equal(await tokensValidAfter(user.id), 0);
    await auth.changePassword(user.id, PASSWORD, "a brand new password");
    assert.ok((await tokensValidAfter(user.id)) > 0);
    await assert.rejects(auth.refreshAccessToken(b.refreshToken), (e) => statusOf(e) === 401);
    assert.equal((await auth.loginUser("pw@example.com", "a brand new password")).userdata.email, "pw@example.com");
    await assert.rejects(auth.changePassword(user.id, "wrong", "whatever it is"), (e) => statusOf(e) === 401);
  }, { cloud: true }));

test("a password reset link works once, signs everything out and sets the password", () =>
  withDb(async () => {
    const { refreshToken } = await signUp("reset@example.com");
    const user = await db().user.findFirstOrThrow({ where: { email: "reset@example.com" } });
    const token = crypto.randomBytes(32).toString("base64url");
    await db().passwordReset.create({
      data: { id: newId(), userId: user.id, workspaceId: user.personalWorkspaceId!, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 60_000) },
    });
    await resetPassword(token, "the reset password");
    await assert.rejects(resetPassword(token, "once more please"), (e) => statusOf(e) === 400);
    await assert.rejects(auth.refreshAccessToken(refreshToken), (e) => statusOf(e) === 401);
    assert.equal((await auth.loginUser("reset@example.com", "the reset password")).userdata.email, "reset@example.com");

    await db().passwordReset.create({
      data: { id: newId(), userId: user.id, workspaceId: user.personalWorkspaceId!, tokenHash: sha256("late"), expiresAt: new Date(Date.now() - 1000) },
    });
    await assert.rejects(resetPassword("late", "the reset password again"), (e) => statusOf(e) === 400);
  }));

test("adding an email and changing the name; an email another account has is a 409", () =>
  withDb(async () => {
    await signUp("one@example.com");
    await signUp("two@example.com");
    const one = await db().user.findFirstOrThrow({ where: { email: "one@example.com" } });
    await assert.rejects(auth.setEmail(one.id, "TWO@example.com", PASSWORD), (e) => statusOf(e) === 409);
    assert.equal((await auth.setEmail(one.id, "Uno@Example.com", PASSWORD)).email, "uno@example.com");
    assert.equal((await auth.setDisplayName(one.id, "  Uno  ")).name, "Uno");
    assert.equal((await auth.getCurrentUser(one.id)).needsEmail, false);
    await assert.rejects(auth.getCurrentUser(newId()), (e) => statusOf(e) === 404);
  }, { cloud: true }));

test("deleting an account's rows removes its tokens, reset links, workspace and the account, and nobody else's", () =>
  withDb(async () => {
    await signUp("gone@example.com");
    await signUp("stay@example.com");
    const gone = await db().user.findFirstOrThrow({ where: { email: "gone@example.com" } });
    await db().passwordReset.create({
      data: { id: newId(), userId: gone.id, workspaceId: gone.personalWorkspaceId!, tokenHash: "h", expiresAt: new Date(Date.now() + 60_000) },
    });
    await workspaceIdFor(gone.id);
    await deleteAccountRows(gone.id);
    assert.equal(await db().user.count(), 1);
    assert.equal(await db().workspace.count(), 1);
    assert.equal(await db().refreshToken.count(), 1);
    assert.equal(await db().passwordReset.count(), 0);
    await assert.rejects(workspaceIdFor(gone.id), /User not found/, "the cache forgot the deleted account");
  }));

test("tokensValidAfter reads what cutOffTokens wrote, in whole seconds", () =>
  withDb(async () => {
    await signUp("cut@example.com");
    const user = await db().user.findFirstOrThrow({ where: { email: "cut@example.com" } });
    await cutOffTokens(user.id);
    const cutoff = await tokensValidAfter(user.id);
    assert.equal(cutoff % 1000, 0);
    assert.ok(Math.abs(cutoff - Date.now()) < 5000);
    await cutOffTokens(newId()); // an unknown account: nothing happens
  }));

test("linked game accounts live in the providers column; writers do not overwrite each other's keys", () =>
  withDb(async () => {
    await signUp("provider@example.com");
    const { id } = await db().user.findFirstOrThrow({ where: { email: "provider@example.com" } });
    assert.deepEqual(await readProviders(id), {});

    await setProvider(id, "epic", { epicAccountId: "e1", displayName: "Epic Me", refreshToken: "r", connectedAt: new Date("2026-01-02T03:04:05.000Z") });
    await setProvider(id, "steam", { steamId64: "7656", displayName: "Steam Me", extraAppIds: [10, 20] });
    let providers = await readProviders(id);
    assert.equal(providers.epic?.displayName, "Epic Me");
    assert.ok(providers.epic?.connectedAt instanceof Date);
    assert.equal(providers.epic?.connectedAt?.toISOString(), "2026-01-02T03:04:05.000Z");
    assert.deepEqual(providers.steam?.extraAppIds, [10, 20]);

    await Promise.all([
      patchProvider(id, "epic", { accessToken: "a", accessTokenExpiresAt: new Date("2030-01-01T00:00:00.000Z") }),
      patchProvider(id, "epic", { lastSyncAt: new Date("2026-02-02T00:00:00.000Z") }),
      patchProvider(id, "steam", { lastSyncAt: new Date("2026-02-03T00:00:00.000Z") }),
    ]);
    providers = await readProviders(id);
    assert.equal(providers.epic?.accessToken, "a");
    assert.equal(providers.epic?.refreshToken, "r");
    assert.ok(providers.epic?.accessTokenExpiresAt instanceof Date);
    assert.ok(providers.epic?.lastSyncAt instanceof Date);
    assert.ok(providers.steam?.lastSyncAt instanceof Date);

    await clearProvider(id, "epic");
    providers = await readProviders(id);
    assert.equal(providers.epic, undefined);
    assert.equal(providers.steam?.displayName, "Steam Me");
    await clearProvider(id, "steam");
    assert.deepEqual(await readProviders(id), {});
    await patchProvider(newId(), "epic", { lastSyncAt: new Date() }); // an unknown account: nothing happens
  }));
