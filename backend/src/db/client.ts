import { PGlite } from "@electric-sql/pglite";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaPGlite } from "pglite-prisma-adapter";
import { PrismaClient } from "../generated/prisma/client";
import { runMigrations } from "./migrate";
import { withTombstones } from "./tombstones";

/** The one database client of the process: Prisma with the tombstone extension. */
export type Db = ReturnType<typeof withTombstones>;

type State = { db: Db; base: PrismaClient; pglite: PGlite | null };

let state: State | null = null;
let starting: Promise<Db> | null = null;

/**
 * Connects to the database named by the environment, brings its schema up to date and returns the shared client.
 * `DATABASE_URL` (RoninArc Cloud) -> Postgres over `pg`; else `PGLITE_DIR` (the PC app) -> PGlite in that folder
 * (`memory://` for an in-memory one). Calling it again returns the same client.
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
export const pgAdapter = (connectionString: string) => new PrismaPg({ connectionString, options: "-c timezone=UTC" });

async function connect(env: NodeJS.ProcessEnv): Promise<Db> {
  let pglite: PGlite | null = null;
  let adapter: PrismaPg | PrismaPGlite;
  if (env.DATABASE_URL) {
    adapter = pgAdapter(env.DATABASE_URL);
  } else if (env.PGLITE_DIR) {
    pglite = await PGlite.create(env.PGLITE_DIR);
    adapter = new PrismaPGlite(pglite);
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
  if (current) await shutdown(current.base, current.pglite);
}

async function shutdown(base: PrismaClient, pglite: PGlite | null): Promise<void> {
  await base.$disconnect().catch(() => undefined);
  if (pglite && !pglite.closed) await pglite.close().catch(() => undefined);
}
