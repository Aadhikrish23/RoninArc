import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";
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
export function initDb(env: NodeJS.ProcessEnv = process.env): Promise<Db> {
  if (state) return Promise.resolve(state.db);
  starting ??= connect(env).finally(() => {
    starting = null;
  });
  return starting;
}

/**
 * The adapter for a Postgres server. The session time zone is pinned to UTC: Prisma sends dates as zone-less text, so on a
 * server set to another zone (a developer machine, a differently configured host) every stored instant would be shifted
 * by the offset.
 */
export const pgAdapter = (connectionString: string, env: NodeJS.ProcessEnv = process.env) => {
  const pool = poolOptions(env);
  return new PrismaPg({ connectionString, options: "-c timezone=UTC", ...pool });
};

/**
 * The packaged PC app has one user and its bundled Postgres pays for every open connection with a whole server process
 * (about 18 MB of working set each, counted the way Task Manager adds them up): so a small pool, and idle connections are
 * closed after a moment. The app's own background work (the sync check, every minute) opens one and lets it go again.
 * The cloud keeps the driver defaults. `DB_POOL_MAX` and `DB_POOL_IDLE_MS` override either (tests, tuning).
 */
export const EMBEDDED_POOL_MAX = 1;
export const EMBEDDED_POOL_IDLE_MS = 500;

export function poolOptions(env: NodeJS.ProcessEnv): { max?: number; idleTimeoutMillis?: number } {
  const embedded = env.ELECTRON_EMBEDDED === "1";
  const max = Number(env.DB_POOL_MAX) || (embedded ? EMBEDDED_POOL_MAX : undefined);
  const idle = env.DB_POOL_IDLE_MS !== undefined && env.DB_POOL_IDLE_MS !== "" ? Number(env.DB_POOL_IDLE_MS) : embedded ? EMBEDDED_POOL_IDLE_MS : undefined;
  return { ...(max ? { max } : {}), ...(idle !== undefined && Number.isFinite(idle) ? { idleTimeoutMillis: idle } : {}) };
}

async function connect(env: NodeJS.ProcessEnv): Promise<Db> {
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
    await runMigrations(base);
  } catch (error) {
    await shutdown(base, pglite);
    throw error;
  }
  state = { db: withTombstones(base), base, pglite };
  return state.db;
}

/** The shared client. Throws if `initDb()` has not finished. */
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
