import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";
import { processEnv } from "../shared/config";
import { EMBEDDED_POOL_IDLE_MS, EMBEDDED_POOL_MAX, connectWaitMs, isUtcZone, normalizeConnectionString, poolOptions, retryTransient, timezoneStartupOption, type PoolSettings } from "./connection";
import { runMigrations } from "./migrate";
import { withTombstones } from "./tombstones";

/** The one database client of the process: Prisma with the tombstone extension. */
export type Db = ReturnType<typeof withTombstones>;

/** The part of a PGlite instance this file needs (the package itself is only loaded when PGLITE_DIR is used). */
type PgliteHandle = { closed: boolean; close(): Promise<void> };
type Adapter = NonNullable<ConstructorParameters<typeof PrismaClient>[0]>["adapter"];

type State = { db: Db; base: PrismaClient; pglite: PgliteHandle | null };

let state: State | null = null;
let starting: Promise<Db> | null = null;
const closeHooks: (() => void)[] = [];

/** Runs `hook` whenever the database is closed, so caches keyed on its rows never outlive it. */
export function onDbClose(hook: () => void): void {
  closeHooks.push(hook);
}

/**
 * Connects to the database named by the environment, brings its schema up to date and returns the shared client.
 * `DATABASE_URL` (RoninArc Cloud, and the PC app's own bundled Postgres server) -> Postgres over `pg`; else `PGLITE_DIR`
 * -> PGlite in that folder (`memory://` for an in-memory one; unit tests and local e2e). Calling it again returns the same client.
 */
export function initDb(env: NodeJS.ProcessEnv = processEnv()): Promise<Db> {
  if (state) return Promise.resolve(state.db);
  starting ??= connect(env).finally(() => {
    starting = null;
  });
  return starting;
}

/**
 * The adapter for a Postgres server. The session time zone is pinned to UTC: Prisma sends dates as zone-less text, so on a
 * server set to another zone (a developer machine, a differently configured host) every stored instant would be shifted
 * by the offset. On a pooled address (Neon's `-pooler` host, PgBouncer) the pin cannot be sent; `connectOnce` then checks
 * the server's own zone at boot. `sslmode=require` in the URL is read as `verify-full` (see normalizeConnectionString).
 * `overrides` replace pool settings (the migration connection uses a pool of one).
 */
export const pgAdapter = (connectionString: string, env: NodeJS.ProcessEnv = processEnv(), overrides: PoolSettings = {}) => {
  const options = timezoneStartupOption(connectionString);
  return new PrismaPg({ connectionString: normalizeConnectionString(connectionString), ...(options ? { options } : {}), ...poolOptions(env), ...overrides });
};

export { EMBEDDED_POOL_MAX, EMBEDDED_POOL_IDLE_MS, poolOptions };

/** Waits for a database that is not reachable yet (the cloud: a hosted Postgres waking from sleep), then connects once. */
function connect(env: NodeJS.ProcessEnv): Promise<Db> {
  return retryTransient(() => connectOnce(env), {
    waitMs: env.DATABASE_URL ? connectWaitMs(env) : 0,
    onRetry: (error, attempt, delay) => {
      const reason = (error instanceof Error ? error.message : String(error)).split("\n")[0].replace(/(postgres(?:ql)?):\/\/\S+/gi, "$1://<hidden>");
      process.stderr.write(`[db] the database is not ready (${reason}); retrying in ${delay / 1000}s (attempt ${attempt})\n`);
    },
  });
}

/**
 * Applies the schema. With `DATABASE_DIRECT_URL` set (a hosted Postgres that is normally reached through a pooler), this
 * runs over that direct address on one connection of its own, then lets it go: a pooler in transaction mode is not a safe
 * place for DDL. Without it, over the client's own connection.
 */
async function migrate(base: PrismaClient, env: NodeJS.ProcessEnv): Promise<void> {
  const direct = env.DATABASE_URL ? env.DATABASE_DIRECT_URL : undefined;
  if (!direct) {
    await runMigrations(base);
    return;
  }
  const migrator = new PrismaClient({ adapter: pgAdapter(direct, env, { max: 1 }) });
  try {
    await runMigrations(migrator);
  } finally {
    await migrator.$disconnect().catch(() => undefined);
  }
}

/** The session zone must be UTC (see pgAdapter). Hosted databases default to it; a pooled connection cannot be told to. */
async function assertUtcSession(base: PrismaClient): Promise<void> {
  const [row] = await base.$queryRawUnsafe<{ tz: string }[]>(`SELECT current_setting('TimeZone') AS tz`);
  if (!isUtcZone(row.tz))
    throw new Error(
      `The database session time zone is "${row.tz}", not UTC, and it cannot be set from here (a pooled address refuses startup options). Use the direct address as DATABASE_URL, or run ALTER ROLE <your role> SET timezone = 'UTC' once.`,
    );
}

async function connectOnce(env: NodeJS.ProcessEnv): Promise<Db> {
  let pglite: PgliteHandle | null = null;
  let adapter: Adapter;
  if (env.DATABASE_URL) {
    adapter = pgAdapter(env.DATABASE_URL, env);
  } else if (env.PGLITE_DIR) {
    // Loaded only here: the packaged PC app talks to its own Postgres server and ships no PGlite files.
    const [{ PGlite }, { PrismaPGlite }] = await Promise.all([import("@electric-sql/pglite"), import("pglite-prisma-adapter")]);
    const instance = await PGlite.create(env.PGLITE_DIR);
    pglite = instance;
    adapter = new PrismaPGlite(instance as never);
  } else {
    throw new Error("No database configured: set DATABASE_URL or PGLITE_DIR");
  }

  const base = new PrismaClient({ adapter });
  try {
    await migrate(base, env);
    if (env.DATABASE_URL) await assertUtcSession(base);
  } catch (error) {
    await shutdown(base, pglite);
    throw error;
  }
  state = { db: withTombstones(base), base, pglite };
  return state.db;
}

/**
 * Installs a client built elsewhere (a host's own pool) as the shared one: no environment, no migrations. Whoever built
 * it owns the schema; `closeDb()` disconnects it.
 */
export function useDb(base: PrismaClient): Db {
  state = { db: withTombstones(base), base, pglite: null };
  return state.db;
}

/** The shared client. Throws if neither `initDb()` has finished nor `useDb()` was called. */
export function db(): Db {
  if (!state) throw new Error("Database not initialised: call initDb() first");
  return state.db;
}

/** Disconnects and forgets the client (graceful shutdown; tests start fresh databases). Harmless when already closed. */
export async function closeDb(): Promise<void> {
  if (starting) await starting.catch(() => undefined);
  const current = state;
  state = null;
  for (const hook of closeHooks) hook();
  if (current) await shutdown(current.base, current.pglite);
}

async function shutdown(base: PrismaClient, pglite: PgliteHandle | null): Promise<void> {
  await base.$disconnect().catch(() => undefined);
  if (pglite && !pglite.closed) await pglite.close().catch(() => undefined);
}
