/**
 * The module's side of moving a standalone library into Hina. The product that holds the data sends it in batches to
 * a staging table, then asks for a commit with a manifest (rows and checksum per table); the commit writes everything
 * into the library tables in one transaction, once per workspace and person.
 *
 * The caller is only trusted to be who the host says: identity comes from `getAuth`, the tables and columns are fixed,
 * every value is type-checked, and row values (store tokens among them) never reach a log line or an error answer.
 */
import { createHash } from "node:crypto";
import express, { type Request, type Response, type NextFunction } from "express";
import { isId } from "../db/ids";
import { type AuthInfo, type ModuleContext, ProblemError, type SqlClient } from "./contract";
import { checksumSql, IMPORT_LIMITS, IMPORT_TABLES, type ImportTable, LIBRARY_TABLES, type TableReport } from "./libraryTables";

export const SWEEP_JOB = "import-staging-sweep";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SOURCE_KINDS = ["pglite", "postgres"];
/** A run nobody added to for a day is gone. */
const STALE = `DELETE FROM roninarc.import_staging s WHERE s.workspace_id = $1::uuid AND NOT EXISTS (
  SELECT 1 FROM roninarc.import_staging f WHERE f.workspace_id = s.workspace_id AND f.user_id = s.user_id AND f.run_id = s.run_id AND f.created_at > now() - interval '24 hours')`;
/** Columns the module fills itself, or that are not part of a library. */
const OWN_COLUMNS: Record<string, string[]> = { profile: ["user_id", "workspace_id", "created_at", "updated_at"] };
const REFERENCE_COLUMNS = ["game_id", "collection_id", "game_ids"];

const bad = (status: number, code: string, detail: string, extensions?: Record<string, unknown>) => new ProblemError(status, code, detail, undefined, extensions);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The body must be an object with exactly these members (`optional` ones may be left out). */
function members(body: unknown, required: string[], optional: string[] = []): Record<string, unknown> {
  if (!isObject(body) || required.some((k) => !(k in body)) || Object.keys(body).some((k) => !required.includes(k) && !optional.includes(k)))
    throw bad(400, "invalid_request", `Send exactly: ${required.join(", ")}.`);
  return body;
}

const whole = (value: unknown, min: number, max: number) => Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:\d{2})?)$/;

/** What a value of a column may be, by the column's Postgres type. */
const TYPES: Record<string, (value: unknown) => boolean> = {
  varchar: (v) => typeof v === "string" && v.length <= 24,
  text: (v) => typeof v === "string",
  int4: (v) => whole(v, -2147483648, 2147483647),
  float8: (v) => typeof v === "number" && Number.isFinite(v),
  bool: (v) => typeof v === "boolean",
  timestamptz: (v) => typeof v === "string" && TIMESTAMP.test(v) && !Number.isNaN(Date.parse(v)),
  _text: (v) => Array.isArray(v) && v.every((x) => typeof x === "string"),
  jsonb: isObject,
};

interface Column {
  name: string;
  type: string;
  nullable: boolean;
}

/** The columns a row of each table has, read from the schema so the two cannot drift apart. */
async function columnsOf(client: SqlClient): Promise<Map<string, Column[]>> {
  const { rows } = await client.query<{ table_name: string; column_name: string; udt_name: string; is_nullable: string }>(
    `SELECT table_name, column_name, udt_name, is_nullable FROM information_schema.columns
      WHERE table_schema = 'roninarc' AND table_name = ANY($1::text[]) ORDER BY table_name, ordinal_position`,
    [[...IMPORT_TABLES]],
  );
  const found = new Map<string, Column[]>(IMPORT_TABLES.map((t) => [t, []]));
  for (const r of rows) {
    if (!(OWN_COLUMNS[r.table_name] ?? ["user_id", "workspace_id"]).includes(r.column_name))
      found.get(r.table_name)!.push({ name: r.column_name, type: r.udt_name, nullable: r.is_nullable === "YES" });
  }
  return found;
}

/** Row ids and references are this app's own 24-hex ids, wherever they appear. */
const badId = (column: string, value: unknown) =>
  column === "game_ids" ? !(value as unknown[]).every(isId) : (column === "id" || REFERENCE_COLUMNS.includes(column)) && !isId(value);

function checkRows(table: ImportTable, columns: Column[], rows: unknown[]): void {
  const invalid = (what: string) => bad(422, "invalid_rows", `${table}: ${what}`);
  if (table === "profile" && rows.length !== 1) throw invalid("exactly one row.");
  for (const row of rows) {
    if (!isObject(row)) throw invalid("every row is an object.");
    const keys = Object.keys(row);
    const missing = columns.filter((c) => !(c.name in row)).map((c) => c.name);
    if (missing.length) throw invalid(`a row lacks ${missing.join(", ")}.`);
    if (keys.length !== columns.length) throw invalid("a row has a column this module does not accept.");
    for (const column of columns) {
      const value = row[column.name];
      if (value === null ? !column.nullable : !TYPES[column.type]?.(value) || badId(column.name, value)) throw invalid(`${column.name} has a value of the wrong kind.`);
    }
    if (table === "profile" && !Object.values(row.providers as object).every(isObject)) throw invalid("providers has a value of the wrong kind.");
  }
}

const lock = (client: SqlClient, workspaceId: string) => client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`roninarc-import:${workspaceId}`]);

async function marker(client: SqlClient, auth: AuthInfo): Promise<{ importedAt: string; tables: TableReport[] } | null> {
  const { rows } = await client.query<{ imported_at: Date; tables: TableReport[] }>(
    "SELECT imported_at, tables FROM roninarc.library_import WHERE workspace_id = $1::uuid AND user_id = $2::uuid",
    [auth.workspaceId, auth.userId],
  );
  return rows[0] ? { importedAt: new Date(rows[0].imported_at).toISOString(), tables: rows[0].tables } : null;
}

/** Whether the workspace holds no library and no linked store: the only state anything is imported into. */
async function isEmpty(client: SqlClient, workspaceId: string): Promise<boolean> {
  const any = [...LIBRARY_TABLES.map((t) => `SELECT 1 FROM roninarc.${t} WHERE workspace_id = $1::uuid`), "SELECT 1 FROM roninarc.profile WHERE workspace_id = $1::uuid AND providers <> '{}'::jsonb"];
  const { rows } = await client.query(`SELECT 1 WHERE EXISTS (${any.join(" UNION ALL ")})`, [workspaceId]);
  return rows.length === 0;
}

async function storeBatch(client: SqlClient, auth: AuthInfo, runId: string, seq: number, table: ImportTable, text: string, rows: unknown[]) {
  checkRows(table, (await columnsOf(client)).get(table)!, rows);
  await lock(client, auth.workspaceId);
  if (await marker(client, auth)) throw bad(409, "already_imported", "This library has already been moved here.");
  const mine = [auth.workspaceId, auth.userId, runId];
  // One run at a time: a new one (the library changed since) replaces what an earlier one left.
  await client.query("DELETE FROM roninarc.import_staging WHERE workspace_id = $1::uuid AND user_id = $2::uuid AND run_id <> $3::uuid", mine);
  const digest = createHash("sha256").update(table).update("\n").update(text).digest("hex");
  const { rows: held } = await client.query<{ seq: number; digest: string; row_count: number; bytes: number }>(
    "SELECT seq, digest, row_count, bytes FROM roninarc.import_staging WHERE workspace_id = $1::uuid AND user_id = $2::uuid AND run_id = $3::uuid",
    mine,
  );
  const same = held.find((b) => b.seq === seq);
  if (same) {
    if (same.digest !== digest) throw bad(409, "batch_conflict", "This batch number was already sent with other rows.");
    return;
  }
  const bytes = Buffer.byteLength(text);
  const total = held.reduce((sum, b) => ({ rows: sum.rows + b.row_count, bytes: sum.bytes + b.bytes }), { rows: rows.length, bytes });
  if (total.rows > IMPORT_LIMITS.rows || total.bytes > IMPORT_LIMITS.bytes) throw bad(413, "import_too_large", "This library is larger than an import accepts.");
  // The text is stored as it was sent: Postgres made it, so no number or date changes on the way.
  await client.query(
    `INSERT INTO roninarc.import_staging (workspace_id, user_id, run_id, seq, table_name, row_count, bytes, digest, rows)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, $8, $9::jsonb)`,
    [...mine, seq, table, rows.length, bytes, digest, text],
  );
}

interface Manifest {
  runId: string;
  batches: number;
  tables: TableReport[];
  sourceKind: string;
  dryRun: boolean;
}

function readManifest(body: unknown): Manifest {
  const { runId, batches, tables, sourceKind, dryRun = false } = members(body, ["runId", "batches", "tables", "sourceKind"], ["dryRun"]);
  const invalid = bad(400, "invalid_request", "The manifest is not readable: each table once, with its rows and checksum.");
  if (typeof runId !== "string" || !UUID.test(runId) || !whole(batches, 1, IMPORT_LIMITS.batches) || typeof dryRun !== "boolean") throw invalid;
  if (!SOURCE_KINDS.includes(sourceKind as string) || !Array.isArray(tables) || tables.length !== IMPORT_TABLES.length) throw invalid;
  const read = IMPORT_TABLES.map((name) => {
    const found = tables.find((t) => isObject(t) && t.table === name) as Record<string, unknown> | undefined;
    if (!found || !whole(found.rows, 0, IMPORT_LIMITS.rows) || typeof found.checksum !== "string" || !/^[0-9a-f]{32}$/.test(found.checksum)) throw invalid;
    return { table: name, rows: found.rows as number, checksum: found.checksum };
  });
  return { runId, batches: batches as number, tables: read, sourceKind: sourceKind as string, dryRun };
}

/** Thrown to take a dry run's writes back. */
class DryRun {}

async function commit(client: SqlClient, auth: AuthInfo, manifest: Manifest) {
  const { workspaceId, userId } = auth;
  // Dates are checksummed as text, which the session's zone decides.
  await client.query("SET LOCAL TimeZone = 'UTC'");
  await lock(client, workspaceId);
  const done = await marker(client, auth);
  if (done) return { status: "already_imported", ...done };
  if (!(await isEmpty(client, workspaceId))) throw bad(409, "target_not_empty", "This workspace already has a library or a linked store; nothing is merged.");

  const mine = [workspaceId, userId, manifest.runId];
  const run = "workspace_id = $1::uuid AND user_id = $2::uuid AND run_id = $3::uuid";
  const { rows: staged } = await client.query<{ seq: number; table_name: string; row_count: number }>(`SELECT seq, table_name, row_count FROM roninarc.import_staging WHERE ${run}`, mine);
  const received = new Set(staged.map((b) => b.seq));
  const missing = Array.from({ length: manifest.batches }, (_, i) => i).filter((i) => !received.has(i));
  if (missing.length || staged.length !== manifest.batches) throw bad(409, "incomplete_upload", "Not every batch of this run is here.", { missing: missing.slice(0, 100) });
  for (const expected of manifest.tables) {
    const rows = staged.filter((b) => b.table_name === expected.table).reduce((sum, b) => sum + b.row_count, 0);
    if (rows !== expected.rows) throw bad(422, "verification_failed", `${expected.table}: ${expected.rows} rows in the manifest, ${rows} received.`);
  }

  const columns = await columnsOf(client);
  const owned = "workspace_id = $1::uuid AND user_id = $2::uuid";
  for (const table of IMPORT_TABLES) {
    const list = columns.get(table)!.map((c) => `"${c.name}"`);
    await client.query(
      `INSERT INTO roninarc.${table} (workspace_id, user_id, ${list.join(", ")})
       SELECT $1::uuid, $2::uuid, ${list.map((c) => `r.${c}`).join(", ")}
         FROM roninarc.import_staging s, jsonb_populate_recordset(NULL::roninarc.${table}, s.rows) r
        WHERE s.workspace_id = $1::uuid AND s.user_id = $2::uuid AND s.run_id = $3::uuid AND s.table_name = '${table}'
       ${table === "profile" ? "ON CONFLICT (workspace_id, user_id) DO UPDATE SET display_name = EXCLUDED.display_name, providers = EXCLUDED.providers, updated_at = now()" : ""}`,
      mine,
    );
  }

  for (const expected of manifest.tables) {
    const from =
      expected.table === "profile"
        ? `SELECT '' AS k, jsonb_build_object('display_name', display_name, 'providers', providers) AS j FROM roninarc.profile WHERE ${owned}`
        : `SELECT id AS k, to_jsonb(t) - 'user_id' - 'workspace_id' AS j FROM roninarc.${expected.table} t WHERE ${owned}`;
    const { rows } = await client.query<{ n: string; sum: string }>(checksumSql(from), [workspaceId, userId]);
    if (Number(rows[0].n) !== expected.rows || rows[0].sum !== expected.checksum)
      throw bad(422, "verification_failed", `${expected.table}: what would be written differs from the manifest.`);
  }

  // The workspace was empty, so whatever is here now came from this run.
  const lacks = (from: string, id: string, target: string) =>
    `SELECT 1 FROM ${from} WHERE ${id} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM roninarc.${target} p WHERE p.id = ${id} AND p.workspace_id = $1::uuid AND p.user_id = $2::uuid)`;
  const own = (table: string) => `(SELECT * FROM roninarc.${table} WHERE ${owned}) c`;
  const dangling = [
    ...["play_sessions", "notes", "reviews", "activities"].map((table) => lacks(own(table), "c.game_id", "games")),
    lacks(own("activities"), "c.collection_id", "collections"),
    lacks(`${own("collections")}, unnest(c.game_ids) AS g(id)`, "g.id", "games"),
  ];
  const { rows: broken } = await client.query(`SELECT 1 WHERE EXISTS (${dangling.join(" UNION ALL ")})`, [workspaceId, userId]);
  if (broken.length) throw bad(422, "unresolved_reference", "A row points at a game or collection that is not part of this run.");

  await client.query("INSERT INTO roninarc.library_import (workspace_id, user_id, source_kind, tables) VALUES ($1::uuid, $2::uuid, $3, $4::jsonb)", [
    workspaceId,
    userId,
    manifest.sourceKind,
    JSON.stringify(manifest.tables),
  ]);
  await client.query("DELETE FROM roninarc.import_staging WHERE workspace_id = $1::uuid AND user_id = $2::uuid", [workspaceId, userId]);
  if (manifest.dryRun) throw new DryRun();
  return { status: "imported", tables: manifest.tables };
}

/**
 * What the database said, without what it quoted: its messages can hold row values. An id or a name already taken
 * reads the same whoever holds it.
 */
function databaseProblem(error: unknown): unknown {
  // Already an answer (ours, or the host's).
  if ((error as { hinaProblem?: unknown } | null)?.hinaProblem) return error;
  const code = String((error as { code?: unknown } | null)?.code ?? "");
  if (code === "23505") return bad(409, "rows_rejected", "Some rows could not be stored. Nothing was written.");
  if (/^(22|23)/.test(code)) return bad(422, "invalid_rows", "Some values could not be stored. Nothing was written.");
  return new Error(`library import failed${/^[A-Z0-9]{5}$/.test(code) ? ` (${code})` : ""}`);
}

export function importRouter(ctx: ModuleContext): express.Router {
  const router = express.Router();

  /** One transaction as the signed-in person, under row-level security. */
  const route = (handle: (req: Request, auth: AuthInfo, client: SqlClient) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = ctx.auth.getAuth(req);
      const data = await ctx.db.withWorkspace(auth, async (client) => {
        await client.query(STALE, [auth.workspaceId]);
        return handle(req, auth, client);
      });
      res.json({ Status: "Success", Data: data });
    } catch (error) {
      if (error instanceof DryRun) res.json({ Status: "Success", Data: { status: "dry_run" } });
      else next(databaseProblem(error));
    }
  };

  router.get(
    "/status",
    route(async (req, auth, client) => {
      const runId = String(req.query.runId ?? "");
      const { rows } = UUID.test(runId)
        ? await client.query<{ seq: number }>("SELECT seq FROM roninarc.import_staging WHERE workspace_id = $1::uuid AND user_id = $2::uuid AND run_id = $3::uuid ORDER BY seq", [auth.workspaceId, auth.userId, runId])
        : { rows: [] };
      const columns = Object.fromEntries([...(await columnsOf(client))].map(([table, list]) => [table, list.map((c) => c.name)]));
      return { imported: await marker(client, auth), empty: await isEmpty(client, auth.workspaceId), received: rows.map((r) => r.seq), columns };
    }),
  );

  router.post(
    "/batch",
    route(async (req, auth, client) => {
      const { runId, seq, table, rows: text } = members(req.body, ["runId", "seq", "table", "rows"]);
      if (typeof runId !== "string" || !UUID.test(runId) || !whole(seq, 0, IMPORT_LIMITS.batches - 1) || typeof text !== "string")
        throw bad(400, "invalid_request", "runId is a uuid, seq a batch number and rows a JSON array as text.");
      if (!IMPORT_TABLES.includes(table as ImportTable)) throw bad(422, "invalid_rows", "That is not a library table.");
      if (text.length > IMPORT_LIMITS.batchChars) throw bad(413, "batch_too_large", "A batch holds too much.");
      let rows: unknown;
      try {
        rows = JSON.parse(text);
      } catch {
        rows = null;
      }
      if (!Array.isArray(rows) || rows.length === 0) throw bad(422, "invalid_rows", "rows is a JSON array with at least one row.");
      if (rows.length > IMPORT_LIMITS.batchRows) throw bad(413, "batch_too_large", "A batch holds too many rows.");
      await storeBatch(client, auth, runId, seq as number, table as ImportTable, text, rows);
      return { received: seq };
    }),
  );

  router.post(
    "/commit",
    route((req, auth, client) => commit(client, auth, readManifest(req.body))),
  );

  router.delete(
    "/",
    route(async (_req, auth, client) => {
      await client.query("DELETE FROM roninarc.import_staging WHERE workspace_id = $1::uuid AND user_id = $2::uuid", [auth.workspaceId, auth.userId]);
      return { abandoned: true };
    }),
  );

  // Staged rows hold store tokens: they do not wait for someone to come back.
  ctx.jobs.schedule(SWEEP_JOB, "17 * * * *", () =>
    ctx.db.forEachWorkspace(async (workspaceId) => void (await ctx.db.pool.query(STALE, [workspaceId]))),
  );

  return router;
}
