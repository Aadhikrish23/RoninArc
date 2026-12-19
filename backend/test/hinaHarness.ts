import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import express from "express";
import pg from "pg";
import { createModule } from "../src/hina";
import type { AuthInfo, HinaModule, ModuleContext } from "../src/hina/contract";

/**
 * A stand-in for the Hina host, as far as the module can tell: a database where row-level security is forced on every
 * table and the module's role is not a superuser, a pool that tells Postgres the caller's workspace at each checkout,
 * identity from headers, and jobs that run in-process. The real checks are Hina's conformance kit.
 */
export const HINA_TEST_DATABASE_URL = process.env.HINA_TEST_DATABASE_URL || "postgresql://hina_admin@127.0.0.1:55432/hina_test";
export const MIGRATIONS_DIR = path.resolve(__dirname, "..", "hina", "migrations");

export async function postgresAvailable(): Promise<boolean> {
  const client = new pg.Client({ connectionString: HINA_TEST_DATABASE_URL, connectionTimeoutMillis: 2000 });
  try {
    await client.connect();
    await client.end();
    return true;
  } catch {
    return false;
  }
}

export interface Person {
  userId: string;
  workspaceId: string;
}
export const person = (): Person => ({ userId: randomUUID(), workspaceId: randomUUID() });
export const tokenOf = (who: Person) => `fake.${who.userId}.${who.workspaceId}`;

export async function startFakeHina(config: Record<string, string> = {}) {
  const name = `hina_unit_${randomBytes(6).toString("hex")}`;
  const role = `${name}_role`;
  const run = async (url: string, sql: string) => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      return await client.query(sql);
    } finally {
      await client.end();
    }
  };
  await run(HINA_TEST_DATABASE_URL, `create database ${name}`);
  await run(HINA_TEST_DATABASE_URL, `create role ${role} login nosuperuser nobypassrls`);
  const databaseUrl = new URL(HINA_TEST_DATABASE_URL);
  databaseUrl.pathname = `/${name}`;
  const migrations = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
  await run(
    databaseUrl.toString(),
    [
      `create schema roninarc;`,
      `set search_path = roninarc, pg_temp;`,
      ...migrations.map((f) => readFileSync(path.join(MIGRATIONS_DIR, f), "utf8")),
      `do $$ declare t record; begin
         for t in select tablename from pg_tables where schemaname = 'roninarc' loop
           execute format('alter table roninarc.%I enable row level security', t.tablename);
           execute format('alter table roninarc.%I force row level security', t.tablename);
           execute format('create policy workspace_isolation on roninarc.%I using (workspace_id = nullif(current_setting(''app.workspace_id'', true), '''')::uuid) with check (workspace_id = nullif(current_setting(''app.workspace_id'', true), '''')::uuid)', t.tablename);
         end loop;
       end $$;`,
      `grant usage on schema roninarc to ${role};`,
      `grant select, insert, update, delete on all tables in schema roninarc to ${role};`,
    ].join("\n"),
  );

  const hostWorkspace = new AsyncLocalStorage<string>();
  const workspaces = new Set<string>();
  const pools: pg.Pool[] = [];
  const createPool = (Base: new (c: Record<string, unknown>) => any) => {
    class WorkspacePool extends (Base as any) {
      connect(cb?: any): any {
        const workspace = hostWorkspace.getStore() ?? "";
        const apply = (client: pg.PoolClient) => client.query("select set_config('app.workspace_id', $1, false)", [workspace]);
        if (typeof cb === "function") {
          return super.connect((error: Error | undefined, client: pg.PoolClient, done: () => void) => {
            if (error || !client) return cb(error, client, done);
            apply(client).then(() => cb(undefined, client, done), (e) => cb(e, undefined, done));
          });
        }
        return super.connect().then(async (client: pg.PoolClient) => {
          await apply(client);
          return client;
        });
      }
    }
    const roleUrl = new URL(databaseUrl);
    roleUrl.username = role;
    const pool = new (WorkspacePool as any)({ connectionString: roleUrl.toString(), max: 4 }) as pg.Pool;
    pools.push(pool);
    return pool;
  };

  const handlers = new Map<string, (payload: unknown) => Promise<void>>();
  const running: Promise<void>[] = [];
  const failures: unknown[] = [];
  /** Everything the module logged, as text. */
  const logged: string[] = [];
  const log = (...parts: unknown[]) => void logged.push(JSON.stringify(parts));
  const quiet = { info: log, warn: log, error: log, child: () => quiet };
  const schedules = new Map<string, () => Promise<void>>();
  let shared: pg.Pool | undefined;
  const authOf = new WeakMap<object, AuthInfo>();

  const ctx = {
    moduleId: "roninarc",
    config,
    logger: quiet,
    db: {
      schema: "roninarc",
      createPool,
      /** The host's own pool: plain `pg`, workspace-aware at checkout like any other. */
      get pool() {
        return (shared ??= createPool(pg.Pool as never) as pg.Pool);
      },
      withWorkspace: async (auth: AuthInfo, fn: (client: pg.PoolClient) => Promise<unknown>) =>
        hostWorkspace.run(auth.workspaceId, async () => {
          const client = await ((shared ??= createPool(pg.Pool as never) as pg.Pool).connect() as Promise<pg.PoolClient>);
          try {
            await client.query("begin");
            await client.query("select set_config('app.workspace_id', $1, true)", [auth.workspaceId]);
            const out = await fn(client);
            await client.query("commit");
            return out;
          } catch (error) {
            await client.query("rollback").catch(() => {});
            throw error;
          } finally {
            client.release();
          }
        }),
      forEachWorkspace: async (fn: (id: string) => Promise<void>) => {
        for (const id of workspaces) await hostWorkspace.run(id, () => fn(id));
      },
    },
    auth: {
      getAuth: (req: object) => {
        const auth = authOf.get(req);
        if (!auth) throw Object.assign(new Error("unauthenticated"), { hinaProblem: true, status: 401, code: "unauthenticated" });
        return auth;
      },
    },
    jobs: {
      schedule: (job: string, _cron: string, handler: () => Promise<void>) => void schedules.set(job, handler),
      handle: (job: string, handler: (payload: unknown) => Promise<void>) => void handlers.set(job, handler),
      enqueue: async (job: string, payload: unknown) => {
        const handler = handlers.get(job);
        if (!handler) throw new Error(`no job handler ${job}`);
        running.push(handler(JSON.parse(JSON.stringify(payload))).catch((e) => void failures.push(e)));
      },
    },
    clock: () => new Date(),
    random: Math.random,
  } as unknown as ModuleContext;

  const module: HinaModule = await createModule(ctx);

  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use((req, _res, next) => {
    // An access token of this stand-in names who it is for: `fake.<userId>.<workspaceId>`.
    const [, bearerUser, bearerWorkspace] = /^Bearer fake\.([0-9a-f-]{36})\.([0-9a-f-]{36})$/.exec(req.header("authorization") ?? "") ?? [];
    const userId = req.header("x-hina-user") ?? bearerUser;
    const workspaceId = req.header("x-hina-workspace") ?? bearerWorkspace;
    if (!userId || !workspaceId) return next();
    workspaces.add(workspaceId);
    authOf.set(req, { userId, workspaceId, roles: [] });
    hostWorkspace.run(workspaceId, next);
  });
  app.use("/m/roninarc", module.router as unknown as express.Router);
  app.use((error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = error?.hinaProblem ? error.status : 500;
    if (!error?.hinaProblem) logged.push(String(error?.message));
    res.status(status).type("application/problem+json").json({ ...(error?.hinaProblem ? error.extensions : {}), status, code: error?.hinaProblem ? error.code : "internal", detail: error?.hinaProblem ? error.message : undefined });
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/m/roninarc`;

  const roleDatabaseUrl = new URL(databaseUrl);
  roleDatabaseUrl.username = role;

  return {
    module,
    failures,
    logged,
    schedules,
    workspaces,
    /** The host's address, as a client outside it would be given it. */
    origin: base.slice(0, -"/m/roninarc".length),
    /** The host's database as the module's role sees it (row-level security applies), and as the administrator. */
    databaseUrl: roleDatabaseUrl.toString(),
    adminDatabaseUrl: databaseUrl.toString(),
    /** Runs `fn` as the host would serve this person: their workspace set for the database. */
    as<T>(who: Person, fn: () => Promise<T>): Promise<T> {
      workspaces.add(who.workspaceId);
      return hostWorkspace.run(who.workspaceId, fn);
    },
    async call(who: Person | null, method: string, route: string, body?: unknown) {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (who) Object.assign(headers, { "x-hina-user": who.userId, "x-hina-workspace": who.workspaceId });
      const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, type: res.headers.get("content-type") ?? "", body: (await res.json().catch(() => undefined)) as any };
    },
    /** Waits for queued jobs. */
    jobs: () => Promise.all(running),
    async stop() {
      server.close();
      await module.onShutdown?.();
      await Promise.all(pools.map((p) => (p.ended ? undefined : p.end())));
      await run(HINA_TEST_DATABASE_URL, `drop database ${name} with (force)`);
      await run(HINA_TEST_DATABASE_URL, `drop role ${role}`);
    },
  };
}
