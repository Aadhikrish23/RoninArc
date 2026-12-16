// Connection settings for a hosted Postgres (Neon): pure functions, no database needed.
import test from "node:test";
import assert from "node:assert/strict";
import {
  CLOUD_CONNECT_TIMEOUT_MS,
  CLOUD_CONNECT_WAIT_MS,
  CLOUD_POOL_IDLE_MS,
  CLOUD_POOL_MAX,
  connectWaitMs,
  isPooledUrl,
  isTransientConnectError,
  isUtcZone,
  normalizeConnectionString,
  poolOptions,
  retryTransient,
  timezoneStartupOption,
} from "../src/db/connection";
import { pgAdapter } from "../src/db/client";

const NEON_DIRECT = "postgresql://owner:pw@ep-quiet-dew-a1b2c3.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require";
const NEON_POOLED = "postgresql://owner:pw@ep-quiet-dew-a1b2c3-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require";

test("a Neon pooled address is recognised; a direct or local one is not", () => {
  assert.equal(isPooledUrl(NEON_POOLED), true);
  assert.equal(isPooledUrl("postgres://u:p@host:6432/db?pgbouncer=true"), true);
  assert.equal(isPooledUrl(NEON_DIRECT), false);
  assert.equal(isPooledUrl("postgres://postgres:postgres@127.0.0.1:5432/db"), false);
  // "-pooler" in a user or password does not count; only the host does.
  assert.equal(isPooledUrl("postgres://my-pooler:pw@127.0.0.1/db"), false);
});

test("the UTC pin is sent on a direct address and left out on a pooled one @negative", () => {
  assert.equal(timezoneStartupOption(NEON_DIRECT), "-c timezone=UTC");
  assert.equal(timezoneStartupOption("postgres://u:p@127.0.0.1/db"), "-c timezone=UTC");
  assert.equal(timezoneStartupOption(NEON_POOLED), undefined);
  const configOf = (url: string) => (pgAdapter(url, {}) as unknown as { config: { options?: string; connectionString?: string } }).config;
  assert.equal(configOf(NEON_DIRECT).options, "-c timezone=UTC");
  assert.equal("options" in configOf(NEON_POOLED), false, "no startup option reaches PgBouncer");
});

test("sslmode=require is read as verify-full; other modes are left alone", () => {
  assert.equal(normalizeConnectionString(NEON_POOLED), NEON_POOLED.replace("sslmode=require", "sslmode=verify-full"));
  assert.equal(normalizeConnectionString(NEON_DIRECT), "postgresql://owner:pw@ep-quiet-dew-a1b2c3.ap-southeast-1.aws.neon.tech/neondb?sslmode=verify-full&channel_binding=require");
  assert.equal(normalizeConnectionString("postgres://u:p@h/db?sslmode=prefer"), "postgres://u:p@h/db?sslmode=verify-full");
  for (const same of ["postgres://u:p@h/db", "postgres://u:p@h/db?sslmode=disable", "postgres://u:p@h/db?sslmode=verify-full", "postgres://u:p@h/db?sslmode=no-verify", "postgres://u:p@h/db?sslmode=require&uselibpqcompat=true"])
    assert.equal(normalizeConnectionString(same), same);
  // A password with special characters survives untouched.
  assert.equal(normalizeConnectionString("postgres://u:p%40ss%3Bw@h/db?sslmode=require"), "postgres://u:p%40ss%3Bw@h/db?sslmode=verify-full");
});

test("the pool verifies the server certificate when the URL asks for TLS, and never switches the check off", () => {
  const config = (url: string) => (pgAdapter(url, {}) as unknown as { config: { connectionString: string } }).config;
  const handed = config(NEON_DIRECT).connectionString;
  assert.match(handed, /sslmode=verify-full/);
  // pg-connection-string turns that into an ssl object; verify-full leaves rejectUnauthorized at its default (on).
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const parsed = require("pg-connection-string").parse(handed) as { ssl?: { rejectUnauthorized?: boolean } | false };
  assert.ok(parsed.ssl && typeof parsed.ssl === "object");
  assert.notEqual(parsed.ssl.rejectUnauthorized, false);
});

test("UTC aliases pass the boot check, other zones do not @negative", () => {
  for (const ok of ["UTC", "Etc/UTC", "utc", "GMT", "Etc/GMT", "Zulu", " UTC "]) assert.equal(isUtcZone(ok), true, ok);
  for (const bad of ["Asia/Kolkata", "America/New_York", "Europe/London", "GMT+5", "Etc/GMT+5", ""]) assert.equal(isUtcZone(bad), false, bad);
});

test("pool settings: PC app small, cloud sized for Neon, plain servers keep the driver defaults, overrides win", () => {
  assert.deepEqual(poolOptions({}), {});
  assert.deepEqual(poolOptions({ ELECTRON_EMBEDDED: "1" }), { max: 1, idleTimeoutMillis: 500 });
  assert.deepEqual(poolOptions({ CLOUD_MODE: "true" }), {
    max: CLOUD_POOL_MAX,
    idleTimeoutMillis: CLOUD_POOL_IDLE_MS,
    connectionTimeoutMillis: CLOUD_CONNECT_TIMEOUT_MS,
    keepAlive: true,
  });
  assert.equal(CLOUD_POOL_MAX, 8);
  assert.ok(CLOUD_POOL_IDLE_MS < 5 * 60_000, "connections close well before Neon suspends an idle compute (5 min)");
  assert.equal(poolOptions({ CLOUD_MODE: "true", DB_POOL_MAX: "3", DB_POOL_IDLE_MS: "2000", DB_CONNECT_TIMEOUT_MS: "5000" }).max, 3);
  assert.equal(poolOptions({ CLOUD_MODE: "true", DB_POOL_MAX: "3", DB_POOL_IDLE_MS: "2000", DB_CONNECT_TIMEOUT_MS: "5000" }).idleTimeoutMillis, 2000);
  assert.equal(poolOptions({ CLOUD_MODE: "true", DB_CONNECT_TIMEOUT_MS: "5000" }).connectionTimeoutMillis, 5000);
  assert.equal(poolOptions({ DB_CONNECT_TIMEOUT_MS: "5000" }).connectionTimeoutMillis, 5000);
  // The embedded flag wins over cloud mode (a PC never runs both).
  assert.equal(poolOptions({ ELECTRON_EMBEDDED: "1", CLOUD_MODE: "true" }).max, 1);
  assert.equal(poolOptions({ CLOUD_MODE: "false" }).max, undefined);
});

test("boot waits for a cold database only in the cloud, or when asked", () => {
  assert.equal(connectWaitMs({}), 0);
  assert.equal(connectWaitMs({ CLOUD_MODE: "true" }), CLOUD_CONNECT_WAIT_MS);
  assert.equal(connectWaitMs({ CLOUD_MODE: "true", DB_CONNECT_WAIT_MS: "5000" }), 5000);
  assert.equal(connectWaitMs({ DB_CONNECT_WAIT_MS: "5000" }), 5000);
  assert.equal(connectWaitMs({ CLOUD_MODE: "true", DB_CONNECT_WAIT_MS: "0" }), 0);
  assert.equal(connectWaitMs({ DB_CONNECT_WAIT_MS: "abc" }), 0);
});

test("only 'not ready' and 'connection dropped' errors are retried; a wrong password or database is not @negative", () => {
  const withCode = (message: string, code?: string) => Object.assign(new Error(message), code ? { code } : {});
  for (const e of [
    withCode("connect ECONNREFUSED 10.0.0.1:5432", "ECONNREFUSED"),
    withCode("read ECONNRESET", "ECONNRESET"),
    new Error("Connection terminated unexpectedly"),
    new Error("timeout exceeded when trying to connect"),
    new Error("the database system is starting up"),
    withCode("terminating connection due to administrator command", "57P01"),
    new Error("Can't reach database server at `host:5432`"),
    // Prisma's wrapper with the driver's error underneath.
    Object.assign(new Error("Invalid `prisma.$executeRaw()` invocation"), { cause: withCode("boom", "ETIMEDOUT") }),
    Object.assign(new Error("connect failed"), { errors: [withCode("x", "ECONNREFUSED")] }),
  ])
    assert.equal(isTransientConnectError(e), true, e.message);
  for (const e of [
    withCode('password authentication failed for user "owner"', "28P01"),
    withCode('database "nope" does not exist', "3D000"),
    new Error("relation does not exist"),
    withCode("getaddrinfo ENOTFOUND nope.invalid", "ENOTFOUND"),
    "a string",
    null,
  ])
    assert.equal(isTransientConnectError(e), false, String(e));
});

test("a cold database: boot retries with growing pauses until it answers", async () => {
  let clock = 0;
  const pauses: number[] = [];
  let calls = 0;
  const result = await retryTransient(
    async () => {
      if (++calls < 4) throw new Error("Connection terminated unexpectedly");
      return "up";
    },
    { waitMs: 60_000, now: () => clock, sleep: async (ms) => void (pauses.push(ms), (clock += ms)) },
  );
  assert.equal(result, "up");
  assert.equal(calls, 4);
  assert.deepEqual(pauses, [1000, 2000, 3000]);
});

test("boot gives up when the wait runs out, and never retries without a wait or on a real error @negative", async () => {
  let clock = 0;
  const sleep = async (ms: number) => void (clock += ms);
  let calls = 0;
  await assert.rejects(
    retryTransient(async () => (calls++, Promise.reject(new Error("read ECONNRESET"))), { waitMs: 10_000, now: () => clock, sleep }),
    /ECONNRESET/,
  );
  assert.ok(calls > 2 && clock <= 10_000, `retried ${calls} times within ${clock} ms`);

  calls = 0;
  await assert.rejects(retryTransient(async () => (calls++, Promise.reject(new Error("read ECONNRESET"))), { waitMs: 0, now: () => clock, sleep }), /ECONNRESET/);
  assert.equal(calls, 1);

  calls = 0;
  await assert.rejects(
    retryTransient(async () => (calls++, Promise.reject(Object.assign(new Error('password authentication failed for user "x"'), { code: "28P01" }))), { waitMs: 60_000, now: () => clock, sleep }),
    /password authentication failed/,
  );
  assert.equal(calls, 1);
});
