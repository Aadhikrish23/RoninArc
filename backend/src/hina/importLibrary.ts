/**
 * Moves one account's standalone RoninArc library into the Hina `roninarc` schema, once. No prompts and nothing printed:
 * whoever triggers it (the CLI today, the launcher later) gets a structured result and progress callbacks.
 *
 * The source is only read: one READ ONLY, repeatable-read transaction (and a PGlite folder is opened as a throwaway copy).
 * The target is one transaction: every row is inserted, then counted and checksummed against the source, and only then
 * committed. Anything else (an error, a crash, a closed app) leaves the target as it was, so it is safe to call again.
 */
import { existsSync } from "node:fs";
import { cp, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { normalizeConnectionString } from "../db/connection";

/** Every library table, parents first. Neither schema declares foreign keys; this order keeps it true if one ever does. */
export const LIBRARY_TABLES = ["games", "collections", "epic_ownerships", "play_sessions", "notes", "reviews", "activities", "recommendation_feedbacks"] as const;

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

export interface ImportProgress {
  phase: "check" | "copy" | "verify" | "commit";
  table?: string;
  /** Library rows handled so far in this phase, of `total`. */
  done: number;
  total: number;
}

export interface ImportOptions {
  source: SourceSpec;
  /** The account to move: its id, email or username. May be left out when the source has exactly one account. */
  account?: string;
  /** Hina's database, as a role that may write the `roninarc` schema. */
  target: string;
  userId: string;
  workspaceId: string;
  /** Does everything, including the checks, then rolls back. */
  dryRun?: boolean;
  /** Awaited between steps. Throwing from it stops the import with nothing written. */
  onProgress?: (progress: ImportProgress) => void | Promise<void>;
  batchSize?: number;
}

export interface TableReport {
  table: string;
  rows: number;
  /** md5 over the rows in id order, without user_id and workspace_id; equal on both sides. */
  checksum: string;
}

export type ImportErrorCode =
  | "invalid_input"
  | "source_unreachable"
  | "source_schema_mismatch"
  | "account_not_found"
  | "account_required"
  | "target_unreachable"
  | "target_schema_missing"
  | "target_not_empty"
  | "id_conflict"
  | "verification_failed"
  | "interrupted"
  | "copy_failed";

export type ImportResult =
  | { status: "imported" | "dry_run"; tables: TableReport[]; leftBehind: { table: string; rows: number; why: string }[]; bytes: number; durationMs: number }
  | { status: "already_imported"; importedAt: string; tables: TableReport[] }
  /** `message` holds no addresses, secrets or row values. `retryable`: the same call may work later. */
  | { status: "failed"; code: ImportErrorCode; message: string; retryable: boolean };

const RETRYABLE: ImportErrorCode[] = ["source_unreachable", "target_unreachable", "interrupted", "copy_failed"];

class Refusal extends Error {
  constructor(readonly code: ImportErrorCode, message: string) {
    super(message);
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Sql {
  query<T = Record<string, any>>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

async function connect(url: string): Promise<pg.Client> {
  if (!/^postgres(ql)?:\/\//i.test(url)) throw new Error("not a postgres address");
  const client = new pg.Client({ connectionString: normalizeConnectionString(url), application_name: "roninarc-import", connectionTimeoutMillis: 60_000 });
  // A dropped connection fails the next query; without a listener it would take the whole process down.
  client.on("error", () => undefined);
  await client.connect();
  return client;
}

const BEGIN_READ_ONLY = "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY";

/** The source, already inside a read-only snapshot: the database itself refuses any write through this handle. */
export async function openSource(source: SourceSpec): Promise<Sql & { close(): Promise<void> }> {
  if (source.kind === "postgres") {
    const client = await connect(source.url);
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

const checksumSql = (table: string, where: string) =>
  `SELECT count(*)::text AS n, md5(coalesce(string_agg(md5((to_jsonb(t) - 'user_id' - 'workspace_id')::text), '' ORDER BY id COLLATE "C"), '')) AS sum
     FROM roninarc.${table} t WHERE ${where}`;

async function checksum(db: Sql, table: string, where: string, params: unknown[]): Promise<TableReport> {
  const { rows } = await db.query<{ n: string; sum: string }>(checksumSql(table, where), params);
  return { table, rows: Number(rows[0].n), checksum: rows[0].sum };
}

interface Account {
  id: string;
  name: string;
  providers: string;
  providersSum: string;
}

async function findAccount(source: Sql, wanted: string | undefined): Promise<Account> {
  const select = `SELECT id, coalesce(nullif(display_name, ''), username, '') AS name, p::text AS providers, md5(p::text) AS "providersSum"
    FROM (SELECT *, CASE WHEN jsonb_typeof(providers) = 'object' THEN providers ELSE '{}'::jsonb END AS p FROM roninarc.users) u`;
  const { rows } = wanted
    ? await source.query<Account>(`${select} WHERE id = $1 OR lower(email) = lower($1) OR username = lower($1) LIMIT 2`, [wanted.trim()])
    : await source.query<Account>(`${select} LIMIT 2`);
  if (rows.length === 1) return rows[0];
  if (rows.length === 0) throw new Refusal("account_not_found", "The source database has no such account.");
  throw new Refusal("account_required", "The source database has more than one account: say which one to move.");
}

export async function importLibrary(options: ImportOptions): Promise<ImportResult> {
  const started = Date.now();
  const { userId, workspaceId, dryRun = false } = options;
  const size = Math.max(1, options.batchSize ?? 500);
  let stage: "source" | "target" | "copy" = "source";
  let table = "";
  let source: Awaited<ReturnType<typeof openSource>> | undefined;
  let target: pg.Client | undefined;

  const progress = async (p: ImportProgress) => {
    try {
      await options.onProgress?.(p);
    } catch {
      throw new Refusal("interrupted", "The import was stopped by its caller; nothing was written.");
    }
  };

  try {
    if (!UUID.test(userId) || !UUID.test(workspaceId)) throw new Refusal("invalid_input", "userId and workspaceId must be uuids.");
    source = await openSource(options.source);
    stage = "target";
    target = await connect(options.target);
    await target.query("BEGIN");
    await target.query("SET LOCAL TimeZone = 'UTC'");
    // The host's row-level security lets a role see one workspace; so does this run.
    await target.query("SELECT set_config('app.workspace_id', $1, true)", [workspaceId]);
    // Two runs for one workspace at once: the second waits, then finds the first one's marker.
    await target.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`roninarc-import:${workspaceId}`]);

    const targetColumns = new Map<string, string[]>();
    for (const name of [...LIBRARY_TABLES, "profile", "library_import"]) {
      const columns = await columnsOf(target, name);
      if (columns.length === 0) throw new Refusal("target_schema_missing", `The target has no roninarc.${name}: start Hina once so it applies the module's migrations.`);
      targetColumns.set(name, columns);
    }

    const marker = await target.query<{ imported_at: Date; tables: TableReport[] }>(
      "SELECT imported_at, tables FROM roninarc.library_import WHERE workspace_id = $1::uuid AND user_id = $2::uuid",
      [workspaceId, userId],
    );
    if (marker.rows[0]) {
      await target.query("ROLLBACK");
      return { status: "already_imported", importedAt: marker.rows[0].imported_at.toISOString(), tables: marker.rows[0].tables };
    }

    for (const name of LIBRARY_TABLES) {
      const found = await target.query(`SELECT 1 FROM roninarc.${name} WHERE workspace_id = $1::uuid LIMIT 1`, [workspaceId]);
      if (found.rows.length > 0) throw new Refusal("target_not_empty", `This Hina workspace already has rows in ${name}; nothing is merged.`);
    }
    const linked = await target.query("SELECT 1 FROM roninarc.profile WHERE workspace_id = $1::uuid AND providers <> '{}'::jsonb LIMIT 1", [workspaceId]);
    if (linked.rows.length > 0) throw new Refusal("target_not_empty", "This Hina workspace already has a linked game store; nothing is merged.");

    stage = "source";
    // The two schemas must hold the same columns, or something would be dropped without a word.
    for (const name of LIBRARY_TABLES) {
      const from = await columnsOf(source, name);
      const to = targetColumns.get(name)!;
      const missing = to.filter((c) => !from.includes(c));
      const extra = from.filter((c) => !to.includes(c));
      if (missing.length) throw new Refusal("source_schema_mismatch", `The source's ${name} lacks ${missing.join(", ")}: open the current RoninArc once so it updates its database.`);
      if (extra.length) throw new Refusal("source_schema_mismatch", `The source's ${name} has ${extra.join(", ")}, which this Hina module does not know: update the module.`);
    }
    const account = await findAccount(source, options.account);

    const tables: TableReport[] = [];
    for (const name of LIBRARY_TABLES) tables.push(await checksum(source, name, "user_id = $1", [account.id]));
    const total = tables.reduce((sum, t) => sum + t.rows, 0);
    await progress({ phase: "check", done: total, total });

    stage = "copy";
    let done = 0;
    let bytes = 0;
    for (const name of LIBRARY_TABLES) {
      table = name;
      const columns = targetColumns.get(name)!.filter((c) => c !== "user_id" && c !== "workspace_id").map((c) => `"${c}"`).join(", ");
      let last = "";
      for (;;) {
        // Rows travel as the text Postgres made, never parsed here, so no number or date changes on the way.
        const { rows } = await source.query<{ id: string; j: string }>(
          `SELECT id, (to_jsonb(t) - 'user_id' - 'workspace_id')::text AS j FROM roninarc.${name} t
            WHERE user_id = $1 AND id COLLATE "C" > $2 ORDER BY id COLLATE "C" LIMIT $3`,
          [account.id, last, size],
        );
        if (rows.length === 0) break;
        const batch = `[${rows.map((r) => r.j).join(",")}]`;
        await target.query(
          `INSERT INTO roninarc.${name} (user_id, workspace_id, ${columns})
           SELECT $2::uuid, $3::uuid, ${columns} FROM jsonb_populate_recordset(NULL::roninarc.${name}, $1::jsonb)`,
          [batch, userId, workspaceId],
        );
        last = rows[rows.length - 1].id;
        done += rows.length;
        bytes += Buffer.byteLength(batch);
        await progress({ phase: "copy", table: name, done, total });
      }
    }

    // The display name and the linked stores (Epic's tokens among them: needed for resync, never logged).
    table = "profile";
    await target.query(
      `INSERT INTO roninarc.profile (workspace_id, user_id, display_name, providers) VALUES ($1::uuid, $2::uuid, $3, $4::jsonb)
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET display_name = EXCLUDED.display_name, providers = EXCLUDED.providers, updated_at = now()`,
      [workspaceId, userId, account.name, account.providers],
    );

    let verified = 0;
    for (const expected of tables) {
      table = expected.table;
      const got = await checksum(target, expected.table, "workspace_id = $1::uuid AND user_id = $2::uuid", [workspaceId, userId]);
      if (got.rows !== expected.rows || got.checksum !== expected.checksum) {
        throw new Refusal("verification_failed", `${expected.table}: ${expected.rows} rows read, ${got.rows} written, checksums ${got.checksum === expected.checksum ? "equal" : "differ"}. Nothing was kept.`);
      }
      verified += got.rows;
      await progress({ phase: "verify", table: expected.table, done: verified, total });
    }
    const profile = await target.query<{ name: string; sum: string }>(
      "SELECT display_name AS name, md5(providers::text) AS sum FROM roninarc.profile WHERE workspace_id = $1::uuid AND user_id = $2::uuid",
      [workspaceId, userId],
    );
    if (profile.rows[0]?.name !== account.name || profile.rows[0]?.sum !== account.providersSum) {
      throw new Refusal("verification_failed", "profile: what was written differs from the source. Nothing was kept.");
    }

    const leftBehind: { table: string; rows: number; why: string }[] = [];
    for (const { table: name, column, why } of LEFT_BEHIND) {
      if ((await columnsOf(source, name)).length === 0) continue;
      const { rows } = await source.query<{ n: string }>(`SELECT count(*)::text AS n FROM roninarc.${name} WHERE ${column} = $1`, [account.id]);
      leftBehind.push({ table: name, rows: Number(rows[0].n), why });
    }

    table = "library_import";
    await target.query("INSERT INTO roninarc.library_import (workspace_id, user_id, source_kind, tables) VALUES ($1::uuid, $2::uuid, $3, $4::jsonb)", [
      workspaceId,
      userId,
      options.source.kind,
      JSON.stringify(tables),
    ]);

    if (dryRun) await target.query("ROLLBACK");
    else {
      await progress({ phase: "commit", done: total, total });
      await target.query("COMMIT");
    }
    return { status: dryRun ? "dry_run" : "imported", tables, leftBehind, bytes, durationMs: Date.now() - started };
  } catch (error) {
    return failure(error, stage, table);
  } finally {
    // Ending a connection rolls back whatever was not committed.
    await target?.end().catch(() => undefined);
    await source?.close().catch(() => undefined);
  }
}

/** Driver messages can quote addresses and row values, so only codes and names of tables and constraints are passed on. */
function failure(error: unknown, stage: "source" | "target" | "copy", table: string): ImportResult {
  const made = (code: ImportErrorCode, message: string, retryable = RETRYABLE.includes(code)): ImportResult => ({ status: "failed", code, message, retryable });
  if (error instanceof Refusal) return made(error.code, error.message);
  const { code, constraint } = (error ?? {}) as { code?: unknown; constraint?: unknown };
  const reason = typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? ` (${code})` : "";
  if (stage === "source") return made("source_unreachable", `The source database could not be read${reason}.`);
  if (stage === "target") return made("target_unreachable", `The target database could not be reached${reason}.`);
  if (code === "23505") return made("id_conflict", `${table}: a row already exists in the target (${String(constraint ?? "unique key")}). Nothing was kept.`);
  // Classes 22 (bad data), 23 (constraint) and 42 (schema or permission) fail the same way every time.
  return made("copy_failed", `Copying stopped at ${table}${reason}. Nothing was kept, unless the connection dropped during commit: run again to find out.`, !/^(22|23|42)/.test(String(code)));
}
