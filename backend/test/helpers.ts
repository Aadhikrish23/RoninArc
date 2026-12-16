import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { PrismaPGlite } from "pglite-prisma-adapter";
import pg from "pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { pgAdapter } from "../src/db/client";

/**
 * The unit tests run on PGlite (in memory) by default, and on a real Postgres server when `TEST_DATABASE_URL` is set
 * (`npm run test:pg` starts one). On Postgres every test gets its own freshly created database, dropped afterwards, so
 * the tests never see each other's rows.
 */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL || "";
export const engine: "pglite" | "postgres" = TEST_DATABASE_URL ? "postgres" : "pglite";

/** The raw SQL access the tests need on either engine. */
export interface RawDb {
  /** Runs one or more statements, no parameters. */
  exec(sql: string): Promise<unknown>;
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

const withDatabase = (url: string, name: string) => {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
};

async function admin<T>(run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/** A new empty database on the test server. Returns its URL and a function that drops it. */
async function createDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  const name = `rt_${randomBytes(8).toString("hex")}`;
  await admin((c) => c.query(`CREATE DATABASE ${name}`));
  return {
    url: withDatabase(TEST_DATABASE_URL, name),
    drop: () => admin((c) => c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)).then(() => undefined),
  };
}

/** The environment for `initDb()`: an in-memory PGlite, or (on Postgres) a fresh database. `cleanup` drops it. */
export async function testEnv(): Promise<{ env: NodeJS.ProcessEnv; cleanup: () => Promise<void> }> {
  if (engine === "pglite") return { env: { PGLITE_DIR: "memory://" } as NodeJS.ProcessEnv, cleanup: async () => undefined };
  const created = await createDatabase();
  // DB_POOL_MAX / DB_POOL_IDLE_MS from the shell reach the pool, so the suite can be run with the packaged app's small pool.
  const pool = Object.fromEntries(["DB_POOL_MAX", "DB_POOL_IDLE_MS"].filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
  return { env: { DATABASE_URL: created.url, ...pool } as NodeJS.ProcessEnv, cleanup: created.drop };
}

/** A fresh database with a plain (unextended, unmigrated) Prisma client on it, plus raw SQL access (`pg`). */
export async function memoryClient() {
  if (engine === "pglite") {
    const lite = await PGlite.create();
    const client = new PrismaClient({ adapter: new PrismaPGlite(lite) });
    return {
      pg: lite as RawDb,
      client,
      async close() {
        await client.$disconnect();
        if (!lite.closed) await lite.close();
      },
    };
  }
  const created = await createDatabase();
  const pool = new pg.Pool({ connectionString: created.url, max: 2 });
  const client = new PrismaClient({ adapter: pgAdapter(created.url) });
  const raw: RawDb = {
    exec: (sql) => pool.query(sql),
    query: (sql, params) => pool.query(sql, params as any[]),
  };
  return {
    pg: raw,
    client,
    async close() {
      await client.$disconnect();
      await pool.end();
      await created.drop();
    },
  };
}

/** A fresh database with only raw SQL access (no Prisma). */
export async function rawDatabase(): Promise<RawDb & { close(): Promise<void> }> {
  if (engine === "pglite") {
    const lite = await PGlite.create();
    return {
      exec: (sql) => lite.exec(sql),
      query: (sql, params) => lite.query(sql, params as any[]),
      close: () => lite.close(),
    };
  }
  const created = await createDatabase();
  const pool = new pg.Pool({ connectionString: created.url, max: 2 });
  return {
    exec: (sql) => pool.query(sql),
    query: (sql, params) => pool.query(sql, params as any[]),
    async close() {
      await pool.end();
      await created.drop();
    },
  };
}

export const ID = (n: number) => n.toString(16).padStart(24, "0");
