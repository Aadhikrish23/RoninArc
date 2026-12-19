/**
 * Moves one account's standalone RoninArc library into Hina, once: reads the standalone database and sends it to the
 * module's import routes (`/m/roninarc/import`). No prompts and nothing printed; whoever triggers it (the CLI today,
 * the launcher later) signs in, passes the access token through `getToken` and gets a structured result.
 *
 * Standalone code: the module does not load it. No database password of Hina's is involved.
 *
 * The source is only read: one READ ONLY, repeatable-read transaction (and a PGlite folder is opened as a throwaway
 * copy). Safe to call again: the run is named after its content, so a second call sends only what is missing, and Hina
 * writes a run in one transaction or not at all.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { normalizeConnectionString } from "../db/connection";
import { checksumSql, IMPORT_LIMITS, IMPORT_TABLES, type ImportTable, LIBRARY_TABLES, type TableReport } from "./libraryTables";

/** What stays behind, with the reason. All are standalone's own machinery. */
const LEFT_BEHIND: { table: string; column: string; why: string }[] = [
  { table: "tombstones", column: "user_id", why: "deleted rows are already gone from the tables; these only tell other devices, and Hina has one database" },
  { table: "sync_links", column: "user_id", why: "cloud sync (holds cloud tokens)" },
  { table: "sync_intents", column: "user_id", why: "cloud sync" },
  { table: "link_codes", column: "user_id", why: "phone sign-in" },
  { table: "refresh_tokens", column: "user_id", why: "sign-in belongs to Hina" },
  { table: "password_resets", column: "user_id", why: "sign-in belongs to Hina" },
  { table: "daily_usages", column: "user_id", why: "the cloud's AI quota counter" },
  { table: "workspaces", column: "owner_user_id", why: "Hina has its own workspaces" },
];

export type SourceSpec = { kind: "pglite"; dir: string } | { kind: "postgres"; url: string };

export interface SendProgress {
  phase: "check" | "read" | "upload" | "commit";
  table?: string;
  /** Rows of this phase handled so far, of `total`. */
  done: number;
  total: number;
}

export interface SendOptions {
  source: SourceSpec;
  /** The account to move: its id, email or username. May be left out when the source has exactly one account. */
  account?: string;
  /** Hina's address. https, or http on this machine. */
  baseUrl: string;
  /** A Hina access token. Asked again with `refresh` after Hina refused the last one. */
  getToken: (options?: { refresh: boolean }) => string | Promise<string>;
  fetch?: typeof fetch;
  /** Sends and checks everything, then has Hina take it back. */
  dryRun?: boolean;
  /** Awaited between steps. Throwing from it stops the move; Hina writes nothing before the commit. */
  onProgress?: (progress: SendProgress) => void | Promise<void>;
  limits?: { batchRows?: number; batchBytes?: number };
  /** `attempts` per request; the first pause is `baseMs` and doubles. */
  retry?: { attempts?: number; baseMs?: number };
}

export type SendErrorCode =
  | "invalid_input"
  | "source_unreachable"
  | "source_schema_mismatch"
  | "account_not_found"
  | "account_required"
  | "row_too_large"
  | "hina_unreachable"
  | "unauthorized"
  | "target_not_empty"
  | "rejected"
  | "interrupted";

export type SendResult =
  | { status: "imported" | "dry_run"; tables: TableReport[]; leftBehind: { table: string; rows: number; why: string }[]; bytes: number; requests: number; durationMs: number }
  | { status: "already_imported"; importedAt: string; tables: TableReport[] }
  /** `message` holds no addresses, secrets or row values. `retryable`: the same call may work later. */
  | { status: "failed"; code: SendErrorCode; message: string; retryable: boolean };

const RETRYABLE: SendErrorCode[] = ["source_unreachable", "hina_unreachable", "unauthorized", "interrupted"];

class Refusal extends Error {
  constructor(readonly code: SendErrorCode, message: string, readonly retryable = RETRYABLE.includes(code)) {
    super(message);
  }
}

/** Another call finished the move while this one was sending. */
class AlreadyThere extends Error {}

export interface Sql {
  query<T = Record<string, any>>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

const BEGIN_READ_ONLY = "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY";

/** The source, already inside a read-only snapshot: the database itself refuses any write through this handle. */
export async function openSource(source: SourceSpec): Promise<Sql & { close(): Promise<void> }> {
  if (source.kind === "postgres") {
    if (!/^postgres(ql)?:\/\//i.test(source.url)) throw new Error("not a postgres address");
    const client = new pg.Client({ connectionString: normalizeConnectionString(source.url), application_name: "roninarc-import", connectionTimeoutMillis: 60_000 });
    // A dropped connection fails the next query; without a listener it would take the whole process down.
    client.on("error", () => undefined);
    await client.connect();
    await client.query(BEGIN_READ_ONLY);
    await client.query("SET LOCAL TimeZone = 'UTC'");
    return { query: (text, params) => client.query(text, params as unknown[]) as never, close: () => client.end() };
  }
  // Opening a PGlite folder writes to it (recovery, checkpoints), so a copy is opened and thrown away.
  if (!existsSync(path.join(source.dir, "PG_VERSION"))) throw new Error("not a PGlite data folder");
  const copy = await mkdtemp(path.join(os.tmpdir(), "roninarc-import-"));
  const discard = () => rm(copy, { recursive: true, force: true, maxRetries: 5 });
  try {
    await cp(source.dir, copy, { recursive: true });
    const { PGlite } = await import("@electric-sql/pglite");
    const lite = await PGlite.create(copy);
    await lite.query(BEGIN_READ_ONLY);
    await lite.query("SET LOCAL TimeZone = 'UTC'");
    return {
      query: (text, params) => lite.query(text, params as unknown[]) as never,
      close: async () => {
        await lite.close().catch(() => undefined);
        await discard();
      },
    };
  } catch (error) {
    await discard();
    throw error;
  }
}

async function columnsOf(db: Sql, table: string): Promise<string[]> {
  const { rows } = await db.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = 'roninarc' AND table_name = $1 ORDER BY ordinal_position`,
    [table],
  );
  return rows.map((r) => r.column_name);
}

async function findAccount(source: Sql, wanted: string | undefined): Promise<string> {
  const select = "SELECT id FROM roninarc.users";
  const { rows } = wanted
    ? await source.query<{ id: string }>(`${select} WHERE id = $1 OR lower(email) = lower($1) OR username = lower($1) LIMIT 2`, [wanted.trim()])
    : await source.query<{ id: string }>(`${select} LIMIT 2`);
  if (rows.length === 1) return rows[0].id;
  if (rows.length === 0) throw new Refusal("account_not_found", "The source database has no such account.");
  throw new Refusal("account_required", "The source database has more than one account: say which one to move.");
}

/**
 * Removing a game leaves its play sessions and activity lines behind in a standalone database. Hina takes no reference
 * to something that is not in the run, so those rows stay behind or lose the reference, and the result counts them.
 * `$1` is the account.
 */
const inGames = (id: string) => `EXISTS (SELECT 1 FROM roninarc.games g WHERE g.id = ${id} AND g.user_id = $1)`;
const inCollections = (id: string) => `EXISTS (SELECT 1 FROM roninarc.collections c WHERE c.id = ${id} AND c.user_id = $1)`;
const NEEDS_GAME: ImportTable[] = ["play_sessions", "notes", "reviews"];
const REMOVED = "their game was removed from the library";

/** Each table as `k` (order) and `j` (the row exactly as it is sent and checksummed). `$1` is the account. */
function rowsSql(table: ImportTable): string {
  if (table === "profile") {
    return `SELECT 'profile'::text AS k, jsonb_build_object('display_name', coalesce(nullif(display_name, ''), username, ''),
              'providers', coalesce((SELECT jsonb_object_agg(p.key, p.value)
                 FROM jsonb_each(CASE WHEN jsonb_typeof(providers) = 'object' THEN providers ELSE '{}'::jsonb END) p
                WHERE jsonb_typeof(p.value) = 'object'), '{}'::jsonb)) AS j
              FROM roninarc.users WHERE id = $1`;
  }
  let row = "to_jsonb(t) - 'user_id' - 'workspace_id'";
  if (table === "activities") {
    row = `(${row}) || jsonb_build_object('game_id', CASE WHEN ${inGames("t.game_id")} THEN t.game_id END,
             'collection_id', CASE WHEN ${inCollections("t.collection_id")} THEN t.collection_id END)`;
  } else if (table === "collections") {
    row = `(${row}) || jsonb_build_object('game_ids', ARRAY(SELECT x FROM unnest(t.game_ids) WITH ORDINALITY AS u(x, n) WHERE ${inGames("u.x")} ORDER BY n))`;
  }
  return `SELECT id AS k, ${row} AS j FROM roninarc.${table} t WHERE user_id = $1${NEEDS_GAME.includes(table) ? ` AND ${inGames("t.game_id")}` : ""}`;
}

async function leftBehind(source: Sql, accountId: string) {
  const found: { table: string; rows: number; why: string }[] = [];
  const count = async (table: string, why: string, sql: string) => {
    const { rows } = await source.query<{ n: string }>(sql, [accountId]);
    found.push({ table, rows: Number(rows[0].n), why });
  };
  const from = (table: string) => `SELECT count(*)::text AS n FROM roninarc.${table} t`;
  for (const table of NEEDS_GAME) await count(table, REMOVED, `${from(table)} WHERE user_id = $1 AND NOT ${inGames("t.game_id")}`);
  await count("activities.game_id", `references cleared: ${REMOVED}`, `${from("activities")} WHERE user_id = $1 AND game_id IS NOT NULL AND NOT ${inGames("t.game_id")}`);
  await count("activities.collection_id", "references cleared: their collection was deleted", `${from("activities")} WHERE user_id = $1 AND collection_id IS NOT NULL AND NOT ${inCollections("t.collection_id")}`);
  await count("collections.game_ids", `entries cleared: ${REMOVED}`, `${from("collections")}, unnest(t.game_ids) AS u(x) WHERE t.user_id = $1 AND NOT ${inGames("u.x")}`);
  for (const { table, column, why } of LEFT_BEHIND) {
    if ((await columnsOf(source, table)).length) await count(table, why, `${from(table)} WHERE ${column} = $1`);
  }
  return found;
}

interface Batch {
  table: ImportTable;
  rows: string;
  count: number;
}

/** A whole table as batches that each fit one request. Rows travel as the text Postgres made, never parsed here. */
async function batchesOf(source: Sql, table: ImportTable, accountId: string, maxRows: number, maxBytes: number): Promise<Batch[]> {
  const out: Batch[] = [];
  let held: string[] = [];
  let bytes = 0;
  let chars = 0;
  const flush = () => {
    if (held.length) out.push({ table, rows: `[${held.join(",")}]`, count: held.length });
    held = [];
    bytes = chars = 0;
  };
  // Keyset paging on the primary key: every key sorts after the empty string.
  let last = "";
  for (;;) {
    const { rows }: { rows: { k: string; j: string }[] } = await source.query(
      `SELECT k, j::text AS j FROM (${rowsSql(table)}) x WHERE k > $2 ORDER BY k LIMIT 500`,
      [accountId, last],
    );
    for (const { j } of rows) {
      // What the row adds to the request body, where the rows are one JSON string.
      const size = Buffer.byteLength(JSON.stringify(j)) - 1;
      if (size > maxBytes || j.length + 2 > IMPORT_LIMITS.batchChars) throw new Refusal("row_too_large", `${table}: one row is too large to be sent.`);
      if (held.length >= maxRows || bytes + size > maxBytes || chars + j.length + 2 > IMPORT_LIMITS.batchChars) flush();
      held.push(j);
      bytes += size;
      chars += j.length + 1;
    }
    if (rows.length < 500) break;
    last = rows[rows.length - 1].k;
  }
  flush();
  return out;
}

const uuidFrom = (hash: string) => `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;

function importAddress(baseUrl: string): string {
  let url: URL | null = null;
  try {
    url = new URL(baseUrl);
  } catch {
    /* said below */
  }
  const local = url && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!url || url.username || url.password || !(url.protocol === "https:" || (url.protocol === "http:" && local)))
    throw new Refusal("invalid_input", "The Hina address has to be https, or http on this machine, with no name or password in it.");
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}/m/roninarc/import`;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Requests to the module, waiting out a limit or a dropped connection. Each returns the answer's `Data`. */
function moduleClient(options: SendOptions, base: string, sent: { bytes: number; requests: number }) {
  const { attempts = 5, baseMs = 1000 } = options.retry ?? {};
  let token: string | undefined;
  const newToken = async (refresh: boolean) => {
    try {
      return refresh ? await options.getToken({ refresh }) : await options.getToken();
    } catch {
      throw new Refusal("unauthorized", "No Hina access token could be had.");
    }
  };

  return async <T>(method: string, route: string, body?: unknown): Promise<T> => {
    const text = body === undefined ? undefined : JSON.stringify(body);
    let refreshed = false;
    let failures = 0;
    let limited = 0;
    const again = async (refusal: Refusal) => {
      if (++failures >= attempts) throw refusal;
      await sleep(baseMs * 2 ** (failures - 1));
    };
    for (;;) {
      token ??= await newToken(false);
      let response: Response;
      let answer: any;
      try {
        sent.requests++;
        sent.bytes += Buffer.byteLength(text ?? "");
        response = await (options.fetch ?? fetch)(base + route, {
          method,
          body: text,
          // A redirect would take the token somewhere else.
          redirect: "error",
          signal: AbortSignal.timeout(120_000),
          headers: { authorization: `Bearer ${token}`, ...(text ? { "content-type": "application/json" } : {}) },
        });
        answer = await response.json().catch(() => undefined);
      } catch {
        await again(new Refusal("hina_unreachable", "Hina could not be reached."));
        continue;
      }
      if (response.ok && answer?.Data) return answer.Data as T;
      const status = response.status;
      if (status === 401 && !refreshed) {
        refreshed = true;
        token = await newToken(true);
        continue;
      }
      if (status === 401 || status === 403) throw new Refusal("unauthorized", "Hina did not accept the access token.");
      if (status === 429 && ++limited <= 20) {
        const wait = Number(response.headers.get("retry-after") ?? response.headers.get("ratelimit-reset") ?? NaN);
        await sleep(Number.isFinite(wait) ? Math.min(wait, 60) * 1000 : baseMs * 5);
        continue;
      }
      if (status === 429 || status >= 500 || response.ok) {
        await again(new Refusal("hina_unreachable", `Hina answered with an error (${status}).`));
        continue;
      }
      if (status === 404) throw new Refusal("hina_unreachable", "Hina has no RoninArc module at this address.");
      const code = String(answer?.code ?? "").slice(0, 40);
      if (code === "target_not_empty") throw new Refusal("target_not_empty", "This Hina workspace already has a library or a linked store; nothing is merged.");
      if (code === "already_imported") throw new AlreadyThere();
      // These two clear up by sending again: another run of this person got in between.
      const retryable = code === "incomplete_upload" || code === "batch_conflict";
      throw new Refusal("rejected", `Hina refused the library (${code || status}): ${String(answer?.detail ?? "").slice(0, 200)}`, retryable);
    }
  };
}

interface Status {
  imported: { importedAt: string; tables: TableReport[] } | null;
  empty: boolean;
  received: number[];
  columns: Record<string, string[]>;
}

export async function sendLibrary(options: SendOptions): Promise<SendResult> {
  const started = Date.now();
  const sent = { bytes: 0, requests: 0 };
  let stage: "source" | "send" = "send";
  let source: Awaited<ReturnType<typeof openSource>> | undefined;
  let call: ReturnType<typeof moduleClient> | undefined;
  let staged = false;

  const progress = async (p: SendProgress) => {
    try {
      await options.onProgress?.(p);
    } catch {
      throw new Refusal("interrupted", "The move was stopped by its caller; nothing was written.");
    }
  };

  try {
    call = moduleClient(options, importAddress(options.baseUrl), sent);
    // Asked first: it proves the token, and says what Hina expects and whether there is anything to do.
    const status = await call<Status>("GET", "/status");
    if (status.imported) return { status: "already_imported", ...status.imported };
    if (!status.empty) throw new Refusal("target_not_empty", "This Hina workspace already has a library or a linked store; nothing is merged.");

    stage = "source";
    source = await openSource(options.source);
    // Both sides must hold the same columns, or something would be dropped without a word.
    for (const table of LIBRARY_TABLES) {
      const from = (await columnsOf(source, table)).filter((c) => c !== "user_id" && c !== "workspace_id");
      const to = status.columns[table] ?? [];
      const missing = to.filter((c) => !from.includes(c));
      const extra = from.filter((c) => !to.includes(c));
      if (missing.length) throw new Refusal("source_schema_mismatch", `The source's ${table} lacks ${missing.join(", ")}: open the current RoninArc once so it updates its database.`);
      if (extra.length) throw new Refusal("source_schema_mismatch", `The source's ${table} has ${extra.join(", ")}, which this Hina module does not know: update the module.`);
    }
    const account = await findAccount(source, options.account);

    const tables: TableReport[] = [];
    for (const table of IMPORT_TABLES) {
      const { rows } = await source.query<{ n: string; sum: string }>(checksumSql(rowsSql(table)), [account]);
      tables.push({ table, rows: Number(rows[0].n), checksum: rows[0].sum });
    }
    const total = tables.reduce((sum, t) => sum + t.rows, 0);
    await progress({ phase: "check", done: total, total });

    const batches: Batch[] = [];
    let done = 0;
    const maxRows = Math.min(IMPORT_LIMITS.batchRows, Math.max(1, options.limits?.batchRows ?? 500));
    const maxBytes = Math.min(900_000, options.limits?.batchBytes ?? 900_000);
    for (const table of IMPORT_TABLES) {
      const made = await batchesOf(source, table, account, maxRows, maxBytes);
      batches.push(...made);
      done += made.reduce((sum, b) => sum + b.count, 0);
      await progress({ phase: "read", table, done, total });
    }
    const left = await leftBehind(source, account);
    await source.close();
    source = undefined;

    stage = "send";
    // Named after its content: the same library gives the same run, so only missing batches are sent.
    const content = createHash("sha256");
    for (const b of batches) content.update(`${b.table}\n${b.rows}\n`);
    const runId = uuidFrom(content.digest("hex"));
    const received = new Set((await call<Status>("GET", `/status?runId=${runId}`)).received);
    done = 0;
    for (const [seq, batch] of batches.entries()) {
      await progress({ phase: "upload", table: batch.table, done, total });
      if (!received.has(seq)) {
        staged = true;
        await call("POST", "/batch", { runId, seq, table: batch.table, rows: batch.rows });
      }
      done += batch.count;
    }

    staged = true;
    await progress({ phase: "commit", done: total, total });
    const manifest = { runId, batches: batches.length, tables, sourceKind: options.source.kind, ...(options.dryRun ? { dryRun: true } : {}) };
    const result = await call<{ status: "imported" | "dry_run" | "already_imported"; importedAt?: string; tables?: TableReport[] }>("POST", "/commit", manifest);
    if (result.status === "already_imported") return { status: "already_imported", importedAt: result.importedAt!, tables: result.tables! };
    // A dry run's staged rows hold store tokens; they are not left for a day.
    if (options.dryRun) await call("DELETE", "");
    return { status: result.status, tables, leftBehind: left, bytes: sent.bytes, requests: sent.requests, durationMs: Date.now() - started };
  } catch (error) {
    if (error instanceof AlreadyThere) {
      const status = await call!<Status>("GET", "/status").catch(() => null);
      if (status?.imported) return { status: "already_imported", ...status.imported };
    }
    // Refused for good: what is staged would only be refused again. After a lost connection it stays, to resume.
    if (staged && error instanceof Refusal && !error.retryable) await call!("DELETE", "").catch(() => undefined);
    return failure(error, stage);
  } finally {
    await source?.close().catch(() => undefined);
  }
}

/** Driver messages can quote addresses and row values, so only codes are passed on. */
function failure(error: unknown, stage: "source" | "send"): SendResult {
  if (error instanceof Refusal) return { status: "failed", code: error.code, message: error.message, retryable: error.retryable };
  const { code } = (error ?? {}) as { code?: unknown };
  const reason = typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? ` (${code})` : "";
  return stage === "source"
    ? { status: "failed", code: "source_unreachable", message: `The source database could not be read${reason}.`, retryable: true }
    : { status: "failed", code: "hina_unreachable", message: `The move to Hina stopped unexpectedly${reason}.`, retryable: true };
}
