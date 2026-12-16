// Connection settings for a Postgres server, as pure functions (no database needed to test them): how the URL is read, what
// the pool does, what counts as "the server is not ready yet", and how long boot waits for a cold hosted database (Neon wakes
// its compute from sleep on the first connection, which takes a few seconds).

/** Neon's pooled address has `-pooler` in the host name (PgBouncer in transaction mode); `pgbouncer=true` marks any other pooler. */
export function isPooledUrl(connectionString: string): boolean {
  return /@[^/?#]*-pooler[.:/?#]/i.test(connectionString) || /[?&]pgbouncer=true(?:&|$)/i.test(connectionString);
}

/**
 * `sslmode=require|prefer|verify-ca` in a URL: node-postgres 8 treats these as `verify-full` (the certificate and the host name
 * are checked) and prints a warning that pg 9 will give them the weaker libpq meaning. Writing `verify-full` says what happens
 * today, silences the warning, and keeps the check if the driver is upgraded. `uselibpqcompat=true` is respected, and
 * `disable` / `no-verify` are left alone. Hosted databases such as Neon present certificates from public authorities,
 * so the check passes with Node's own list of authorities and `rejectUnauthorized` is never switched off.
 */
export function normalizeConnectionString(connectionString: string): string {
  if (/[?&]uselibpqcompat=true(?:&|$)/i.test(connectionString)) return connectionString;
  return connectionString.replace(/([?&]sslmode=)(?:require|prefer|verify-ca)(?=&|#|$)/i, "$1verify-full");
}

/**
 * The startup option that pins the session time zone to UTC (Prisma sends dates as zone-less text, so the session zone
 * decides which instant is stored). A pooler in transaction mode refuses `options` as a startup parameter, so on a pooled
 * address nothing is sent; the zone is then checked once at boot (`isUtcZone`) and the server's own setting must be UTC.
 */
export function timezoneStartupOption(connectionString: string): string | undefined {
  return isPooledUrl(connectionString) ? undefined : "-c timezone=UTC";
}

/** Whether a `current_setting('TimeZone')` value is UTC (Postgres reports "UTC", "Etc/UTC", "GMT" and a few aliases for it). */
export function isUtcZone(name: string): boolean {
  return /^(etc\/)?(utc|uct|gmt|zulu|universal|greenwich)$/i.test(name.trim());
}

/**
 * The packaged PC app has one user and its bundled Postgres pays for every open connection with a whole server process
 * (about 18 MB of working set each, counted the way Task Manager adds them up): so a small pool, and idle connections are
 * closed after a moment. The app's own background work (the sync check, every minute) opens one and lets it go again.
 */
export const EMBEDDED_POOL_MAX = 1;
export const EMBEDDED_POOL_IDLE_MS = 500;

/**
 * RoninArc Cloud (`CLOUD_MODE=true`) on a hosted Postgres such as Neon's free plan:
 * - 8 connections at most. One small web instance never needs more, and Neon's smallest compute allows about a hundred
 *   in total, so the live service, a test service and the importer fit with room to spare.
 * - Idle connections close after 10 s (the driver's own default, written down here). Neon puts an idle compute to sleep after
 *   5 minutes and that cuts every connection, so a pool that keeps nothing open for long never holds a dead one.
 * - Waiting for a connection gives up after 30 s (a compute waking from sleep needs a few seconds), instead of never.
 * - TCP keep-alive on, so a connection that a firewall silently dropped is noticed.
 */
export const CLOUD_POOL_MAX = 8;
export const CLOUD_POOL_IDLE_MS = 10_000;
export const CLOUD_CONNECT_TIMEOUT_MS = 30_000;

export interface PoolSettings {
  max?: number;
  idleTimeoutMillis?: number;
  connectionTimeoutMillis?: number;
  keepAlive?: boolean;
}

const set = (value: string | undefined) => value !== undefined && value !== "";

/** `DB_POOL_MAX`, `DB_POOL_IDLE_MS` and `DB_CONNECT_TIMEOUT_MS` override any of the defaults (tests, tuning). */
export function poolOptions(env: NodeJS.ProcessEnv): PoolSettings {
  const embedded = env.ELECTRON_EMBEDDED === "1";
  const cloud = !embedded && env.CLOUD_MODE === "true";
  const max = Number(env.DB_POOL_MAX) || (embedded ? EMBEDDED_POOL_MAX : cloud ? CLOUD_POOL_MAX : undefined);
  const idle = set(env.DB_POOL_IDLE_MS) ? Number(env.DB_POOL_IDLE_MS) : embedded ? EMBEDDED_POOL_IDLE_MS : cloud ? CLOUD_POOL_IDLE_MS : undefined;
  const connect = set(env.DB_CONNECT_TIMEOUT_MS) ? Number(env.DB_CONNECT_TIMEOUT_MS) : cloud ? CLOUD_CONNECT_TIMEOUT_MS : undefined;
  return {
    ...(max ? { max } : {}),
    ...(idle !== undefined && Number.isFinite(idle) ? { idleTimeoutMillis: idle } : {}),
    ...(connect !== undefined && Number.isFinite(connect) && connect > 0 ? { connectionTimeoutMillis: connect } : {}),
    ...(cloud ? { keepAlive: true } : {}),
  };
}

/** How long boot keeps retrying a database that is not reachable yet. The cloud waits a minute; everything else fails at once. `DB_CONNECT_WAIT_MS` overrides. */
export const CLOUD_CONNECT_WAIT_MS = 60_000;
export function connectWaitMs(env: NodeJS.ProcessEnv): number {
  if (set(env.DB_CONNECT_WAIT_MS)) {
    const n = Number(env.DB_CONNECT_WAIT_MS);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }
  return env.CLOUD_MODE === "true" && env.ELECTRON_EMBEDDED !== "1" ? CLOUD_CONNECT_WAIT_MS : 0;
}

const TRANSIENT =
  /ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|EAI_AGAIN|Connection terminated|Connection ended unexpectedly|timeout exceeded when trying to connect|server closed the connection|the database system is (?:starting up|waking up|shutting down)|terminating connection|Can't reach database server|\b57P0[123]\b|\bP100[12]\b|\bP1017\b/i;

/** Walks an error and its `cause` chain (Prisma wraps the driver's error) looking for "the server is not ready or the connection dropped". A wrong password or a missing database is not transient. */
export function isTransientConnectError(error: unknown): boolean {
  const seen = new Set<unknown>();
  for (let e: any = error; e && typeof e === "object" && !seen.has(e); e = e.cause) {
    seen.add(e);
    if (TRANSIENT.test(`${e.code ?? ""} ${e.message ?? ""} ${e.originalCode ?? ""} ${e.originalMessage ?? ""}`)) return true;
    if (Array.isArray(e.errors) && e.errors.some((inner: unknown) => isTransientConnectError(inner))) return true; // AggregateError from a dual-stack connect
  }
  return false;
}

export interface RetryOptions {
  waitMs: number;
  /** Tests inject these. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
}

/** Runs `attempt`; while it fails with a transient connection error and `waitMs` has not run out, waits 1 s, 2 s, ... (at most 5 s) and tries again. With `waitMs` 0 it never retries. */
export async function retryTransient<T>(attempt: () => Promise<T>, opts: RetryOptions): Promise<T> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = opts.now ?? Date.now;
  const deadline = now() + opts.waitMs;
  for (let n = 1; ; n++) {
    try {
      return await attempt();
    } catch (error) {
      const delay = Math.min(1000 * n, 5000);
      if (!isTransientConnectError(error) || now() + delay > deadline) throw error;
      opts.onRetry?.(error, n, delay);
      await sleep(delay);
    }
  }
}
