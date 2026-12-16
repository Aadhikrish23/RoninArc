import { readFile } from "node:fs/promises";
import path from "node:path";
import { EJSON } from "bson";
import type { Db } from "./client";
import { newId } from "./ids";

/** Where the old data comes from: a running MongoDB, or a folder of `<collection>.ejson` files (the backup format). */
export type MongoSource = { kind: "uri"; uri: string; dbName: string } | { kind: "dump"; dir: string };

export interface ImportReport {
  /**
   * Per Mongo collection: documents read, and rows that landed in Postgres (counted in the database, before the commit).
   * `skipped` (only present when there were some) is how many of the documents read were left out on purpose: source - skipped = imported.
   */
  counts: Record<string, { source: number; imported: number; skipped?: number }>;
  durationMs: number;
  /** Things worth a human's eye: fields that have no column, numbers that were rounded, owners without an account. Never document contents. */
  warnings: string[];
  /** Rows that point at a game, collection or account that is not in the data. They are imported as they are; this counts them. */
  danglingRefs: Record<string, number>;
}

export interface ImportOptions {
  now?: Date;
  /** Tests only: throw after this many source documents have been inserted (the whole import then rolls back). */
  failAfter?: number;
  /** Tests only: rows per INSERT (default 500). */
  batchSize?: number;
  /** The command line only: refuse a source that holds no documents at all (a wrong database name reads as empty). The desktop first start leaves this off: a PC with an empty library must still start. */
  refuseEmptySource?: boolean;
}

/** The source holds no RoninArc data at all; `message` says what to check. */
export class EmptySourceError extends Error {
  constructor(source: MongoSource) {
    super(emptySourceMessage(source));
    this.name = "EmptySourceError";
  }
}

/** What to tell a person whose import source turned out empty (nearly always a wrong database name). Holds no secrets: only the database name is shown. */
export function emptySourceMessage(source: MongoSource): string {
  if (source.kind === "dump") return `The dump folder holds no RoninArc data. Check that --from-dump points at the folder with the <collection>.ejson files.`;
  return `The database "${source.dbName}" holds no RoninArc data. Check the database name: it is the part after the last "/" in the connection string; with nothing there, MongoDB uses "test".`;
}

/** Name of the `roninarc.meta` row that marks a finished import. */
export const IMPORT_MARKER = "mongo_import";
export const ALREADY_IMPORTED = "already imported";

const BATCH = 500;
/** The whole import is one transaction, which can run long on a big cloud database. */
const TX_OPTIONS = { maxWait: 60_000, timeout: 30 * 60_000 };

type Doc = Record<string, any>;
type Kind = "str" | "strN" | "int" | "intN" | "num" | "numN" | "bool" | "date" | "dateN" | "json" | "jsonN" | "ids" | "strs" | "id" | "idN";
interface ColDef {
  col: string;
  /** Mongo field; defaults to the column name in camelCase. */
  src?: string;
  type: Kind;
  /** Used when the field is missing. Without one a missing value is an error for a NOT NULL column. */
  def?: unknown;
}
interface TableDef {
  coll: string;
  table: string;
  /** Has user_id and workspace_id. */
  owned: boolean;
  /** created_at and updated_at columns (both NOT NULL, with each other as the fallback). */
  stamps: boolean;
  /** changed_at, applied_at and synced_updated_at columns (the sync bookkeeping, `_changedAt` etc. in Mongo). */
  sync: boolean;
  cols: ColDef[];
}

const camel = (name: string) => name.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const c = (col: string, type: Kind, def?: unknown, src?: string): ColDef => ({ col, type, def, src });

const DEFAULT_ARTWORK = { selectedSource: "manual", sources: {} };
const DEFAULT_METADATA_STATE = { status: "none" };

/** Source collection -> table, in insert order (children after the accounts they belong to; there are no foreign keys, but this reads naturally). */
export const TABLES: TableDef[] = [
  {
    coll: "users",
    table: "users",
    owned: false,
    stamps: true,
    sync: false,
    cols: [
      c("username", "str"),
      c("display_name", "strN"),
      c("email", "strN"),
      c("password_hash", "str"),
      c("tokens_valid_after", "dateN"),
      c("phone_linked_at", "dateN"),
      c("providers", "jsonN"),
    ],
  },
  {
    coll: "refreshtokens",
    table: "refresh_tokens",
    owned: true,
    stamps: true,
    sync: false,
    cols: [c("token", "str"), c("expires_at", "date")],
  },
  {
    coll: "passwordresets",
    table: "password_resets",
    owned: true,
    stamps: true,
    sync: false,
    cols: [c("token_hash", "str"), c("expires_at", "date"), c("used_at", "dateN")],
  },
  {
    coll: "gamelibraries",
    table: "games",
    owned: true,
    stamps: true,
    sync: true,
    cols: [
      c("rawg_id", "intN"),
      c("igdb_id", "intN"),
      c("title", "str"),
      c("description", "str", ""),
      c("tags", "strs"),
      c("style_tags", "strs"),
      c("artwork", "json", DEFAULT_ARTWORK),
      c("developer", "str", ""),
      c("exe_path", "str", ""),
      c("custom", "bool", false),
      c("prior_minutes", "int", 0),
      c("last_played_at", "dateN"),
      c("progress_status", "str", "none"),
      c("providers", "json", {}),
      c("provider", "str", "manual"),
      c("provider_game_id", "strN"),
      c("provider_title", "strN"),
      c("normalized_title", "strN"),
      c("metadata_synced_at", "dateN"),
      c("screenshots", "strs"),
      c("trailers", "strs"),
      c("community_rating", "num", 0),
      c("critic_score", "numN"),
      c("website", "str", ""),
      c("playtime", "num", 0),
      c("developers", "strs"),
      c("series", "strs"),
      c("publishers", "strs"),
      c("metadata_state", "json", DEFAULT_METADATA_STATE),
    ],
  },
  {
    coll: "epicownerships",
    table: "epic_ownerships",
    owned: true,
    stamps: true,
    sync: false,
    cols: [
      c("catalog_item_id", "strN"),
      c("product_id", "strN"),
      c("namespace", "strN"),
      c("app_name", "strN"),
      c("title", "strN"),
      c("provider", "str", "epic"),
      c("owned", "bool", true),
      c("installed", "bool", false),
      c("developer", "strN"),
      c("image_url", "strN"),
      c("acquired_at", "dateN"),
      c("description", "strN"),
      c("product_slug", "strN"),
    ],
  },
  {
    coll: "playsessions",
    table: "play_sessions",
    owned: true,
    stamps: true,
    sync: true,
    cols: [c("game_id", "id"), c("started_at", "date"), c("ended_at", "dateN"), c("duration_minutes", "int", 0), c("manual", "bool", false), c("precision", "str", "day")],
  },
  {
    coll: "notes",
    table: "notes",
    owned: true,
    stamps: true,
    sync: true,
    cols: [c("game_id", "id"), c("content", "str")],
  },
  {
    coll: "reviews",
    table: "reviews",
    owned: true,
    stamps: true,
    sync: true,
    cols: [c("game_id", "id"), c("rating", "num"), c("review_text", "str", "")],
  },
  {
    coll: "collections",
    table: "collections",
    owned: true,
    stamps: true,
    sync: true,
    cols: [c("name", "str"), c("description", "str", ""), c("game_ids", "ids")],
  },
  {
    coll: "activities",
    table: "activities",
    owned: true,
    stamps: true,
    sync: true,
    cols: [c("type", "str"), c("message", "str"), c("game_id", "idN"), c("collection_id", "idN")],
  },
  {
    coll: "recommendationfeedbacks",
    table: "recommendation_feedbacks",
    owned: true,
    stamps: true,
    sync: true,
    cols: [c("rawg_id", "intN"), c("igdb_id", "intN"), c("title", "str", "")],
  },
  {
    coll: "synctombstones",
    table: "tombstones",
    owned: true,
    stamps: false,
    sync: false,
    cols: [c("coll", "str"), c("doc_id", "id"), c("deleted_at", "date"), c("pushed", "bool", false)],
  },
  {
    coll: "synclinks",
    table: "sync_links",
    owned: true,
    stamps: true,
    sync: false,
    cols: [
      c("cloud_url", "str"),
      c("cloud_username", "str"),
      c("cloud_email", "strN"),
      c("access_token", "str"),
      c("refresh_token", "str"),
      c("cursor", "dateN"),
      c("last_sync_at", "dateN"),
      c("last_error", "strN"),
      c("needs_sign_in", "bool", false),
      c("phone_linked_at", "dateN"),
    ],
  },
  {
    coll: "syncintents",
    table: "sync_intents",
    owned: true,
    stamps: true,
    sync: false,
    cols: [c("attention", "strN"), c("message", "strN")],
  },
  {
    coll: "linkcodes",
    table: "link_codes",
    owned: true,
    stamps: false,
    sync: false,
    cols: [c("code_hash", "str"), c("expires_at", "date")],
  },
  {
    coll: "dailyusages",
    table: "daily_usages",
    owned: true,
    stamps: false,
    sync: false,
    cols: [c("day", "str"), c("kind", "str"), c("count", "int", 0)],
  },
];

/** The Mongo collection names the importer reads (`MongoSource` lists, the report keys). */
export const COLLECTIONS = TABLES.map((t) => t.coll);

/** Mongo fields that are known and deliberately not imported (Mongoose's version counter). */
const DROPPED_FIELDS = new Set(["__v"]);

const SQL_CAST: Record<Kind, string> = {
  str: "text",
  strN: "text",
  int: "int",
  intN: "int",
  num: "float8",
  numN: "float8",
  bool: "boolean",
  date: "timestamptz",
  dateN: "timestamptz",
  json: "jsonb",
  jsonN: "jsonb",
  ids: "text[]",
  strs: "text[]",
  id: "varchar",
  idN: "varchar",
};

/* ------------------------------------------------------------------------------------------------------------------ */
/* Reading the source                                                                                                 */
/* ------------------------------------------------------------------------------------------------------------------ */

type Source = Record<string, Doc[]>;

async function readDump(dir: string, warnings: string[]): Promise<Source> {
  const out: Source = {};
  for (const name of COLLECTIONS) {
    let text: string;
    try {
      text = await readFile(path.join(dir, `${name}.ejson`), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        out[name] = [];
        warnings.push(`${name}: no ${name}.ejson in the dump folder, read as empty`);
        continue;
      }
      throw error;
    }
    text = text.replace(/^﻿/, "").trim();
    // A JSON array (what the backup tool writes), or one document per line (mongoexport).
    const parsed: unknown = text === "" ? [] : text.startsWith("[") ? EJSON.parse(text) : text.split(/\r?\n/).filter((line) => line.trim()).map((line) => EJSON.parse(line));
    if (!Array.isArray(parsed)) throw new Error(`${name}.ejson is not a list of documents`);
    out[name] = parsed as Doc[];
  }
  return out;
}

async function readMongo(uri: string, dbName: string): Promise<Source> {
  // Loaded only for this source: a dump import (and the packaged app) never needs the driver.
  const { MongoClient } = await import("mongodb");
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 15_000 });
  try {
    await client.connect();
    const database = client.db(dbName);
    const existing = new Set((await database.listCollections({}, { nameOnly: true }).toArray()).map((entry) => entry.name));
    const out: Source = {};
    for (const name of COLLECTIONS) out[name] = existing.has(name) ? ((await database.collection(name).find({}).toArray()) as Doc[]) : [];
    return out;
  } finally {
    await client.close().catch(() => undefined);
  }
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* Converting documents to rows                                                                                       */
/* ------------------------------------------------------------------------------------------------------------------ */

class Notes {
  private counts = new Map<string, number>();
  add(message: string) {
    this.counts.set(message, (this.counts.get(message) ?? 0) + 1);
  }
  list(): string[] {
    return [...this.counts].map(([message, n]) => (n > 1 ? `${message} (x${n})` : message));
  }
}

const present = (v: unknown) => v !== undefined && v !== null;

/**
 * `coll.field (document <_id>)`: where a bad value is, for an error message. The id is the document's own `_id` (24 hex characters,
 * an id and not content), so the person fixing the data can find the document; the value itself is never printed.
 */
function whereIs(coll: string, field: string, doc: Doc): string {
  const raw = doc?._id;
  const hex = raw && typeof raw === "object" && typeof (raw as { toHexString?: unknown }).toHexString === "function" ? (raw as { toHexString(): string }).toHexString() : raw;
  const id = typeof hex === "string" && /^[0-9a-fA-F]{24}$/.test(hex) ? hex.toLowerCase() : "with no usable _id";
  return `${coll}.${field} (document ${id})`;
}

function hexId(value: unknown, where: string): string {
  const v = value && typeof value === "object" && typeof (value as { toHexString?: unknown }).toHexString === "function" ? (value as { toHexString(): string }).toHexString() : value;
  if (typeof v === "string" && /^[0-9a-fA-F]{24}$/.test(v)) return v.toLowerCase();
  throw new Error(`${where}: not a 24-character hex id`);
}

function isoDate(value: unknown, where: string): string {
  const d = value instanceof Date ? value : new Date(value as string | number);
  if (Number.isNaN(d.getTime())) throw new Error(`${where}: not a date`);
  return d.toISOString();
}

function number(value: unknown, where: string): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) throw new Error(`${where}: not a number`);
  return n;
}

/** A Postgres array literal for `$n::text[]`: every element quoted, so commas, braces, quotes and backslashes in titles and tags survive. */
export function arrayLiteral(items: unknown[]): string {
  return `{${items.map((item) => (item === null || item === undefined ? "NULL" : `"${String(item).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`)).join(",")}}`;
}

/** `JSON.stringify` of a value that may hold ObjectIds and Dates (nested ones become hex and ISO strings, as the API shows them). */
const jsonText = (value: unknown) => JSON.stringify(value) ?? "null";

interface Ctx {
  nowIso: string;
  notes: Notes;
  workspaceOf: Map<string, string>;
  /** Set for a dry run: conversion errors are collected here (every bad document is listed) instead of stopping at the first. */
  errors?: string[];
}

/** Runs one conversion step. A failure throws, unless errors are being collected: then it is recorded and the step gives `undefined`. */
function guard<T>(ctx: Ctx, step: () => T): T | undefined {
  try {
    return step();
  } catch (error) {
    if (!ctx.errors) throw error;
    ctx.errors.push(error instanceof Error ? error.message : String(error));
    return undefined;
  }
}

function convert(def: ColDef, doc: Doc, coll: string, ctx: Ctx): unknown {
  const key = def.src ?? camel(def.col);
  const where = whereIs(coll, key, doc);
  const raw = doc[key];
  const missing = !present(raw);
  if (missing) {
    if (def.type === "strs" || def.type === "ids") return arrayLiteral([]);
    if (def.type === "strN" || def.type === "intN" || def.type === "numN" || def.type === "dateN" || def.type === "jsonN" || def.type === "idN") return null;
    if (def.def === undefined) throw new Error(`${where}: missing`);
    if (def.type === "json") return jsonText(def.def);
    return def.def;
  }
  switch (def.type) {
    case "str":
    case "strN":
      return String(raw);
    case "int":
    case "intN": {
      const n = number(raw, where);
      if (Number.isInteger(n)) return n;
      ctx.notes.add(`${where}: a fractional number was rounded for an integer column`);
      return Math.round(n);
    }
    case "num":
    case "numN":
      return number(raw, where);
    case "bool":
      return Boolean(raw);
    case "date":
    case "dateN":
      return isoDate(raw, where);
    case "json":
    case "jsonN":
      return jsonText(raw);
    case "id":
    case "idN":
      return hexId(raw, where);
    case "ids":
      if (!Array.isArray(raw)) throw new Error(`${where}: not a list`);
      return arrayLiteral(raw.map((item) => hexId(item, where)));
    case "strs":
      if (!Array.isArray(raw)) throw new Error(`${where}: not a list`);
      return arrayLiteral(raw);
  }
}

interface Prepared {
  def: TableDef;
  columns: { name: string; cast: string }[];
  rows: unknown[][];
}

function prepare(def: TableDef, docs: Doc[], ctx: Ctx): Prepared {
  const columns: { name: string; cast: string }[] = [{ name: "id", cast: "varchar" }];
  if (def.owned) columns.push({ name: "user_id", cast: "varchar" }, { name: "workspace_id", cast: "varchar" });
  if (def.coll === "users") columns.push({ name: "personal_workspace_id", cast: "varchar" });
  for (const col of def.cols) columns.push({ name: col.col, cast: SQL_CAST[col.type] });
  if (def.stamps) columns.push({ name: "created_at", cast: "timestamptz" }, { name: "updated_at", cast: "timestamptz" });
  if (def.sync) columns.push({ name: "changed_at", cast: "timestamptz" }, { name: "applied_at", cast: "timestamptz" }, { name: "synced_updated_at", cast: "timestamptz" });

  const known = new Set<string>(["_id", ...DROPPED_FIELDS, ...def.cols.map((col) => col.src ?? camel(col.col))]);
  if (def.owned) known.add("userId");
  if (def.stamps) known.add("createdAt").add("updatedAt");
  if (def.sync) known.add("_changedAt").add("_appliedAt").add("_syncedUpdatedAt");

  const unmapped = new Set<string>();
  const rows = docs.map((doc) => {
    for (const key of Object.keys(doc)) if (!known.has(key)) unmapped.add(key);
    const id = guard(ctx, () => hexId(doc._id, whereIs(def.coll, "_id", doc)));
    const row: unknown[] = [id];
    if (def.owned) {
      const userId = guard(ctx, () => hexId(doc.userId, whereIs(def.coll, "userId", doc)));
      row.push(userId, userId === undefined ? undefined : ctx.workspaceOf.get(userId));
    }
    if (def.coll === "users") row.push(id === undefined ? undefined : ctx.workspaceOf.get(id));
    for (const col of def.cols) row.push(guard(ctx, () => convert(col, doc, def.coll, ctx)));
    if (def.stamps) {
      const created = present(doc.createdAt) ? guard(ctx, () => isoDate(doc.createdAt, whereIs(def.coll, "createdAt", doc))) ?? null : null;
      const updated = present(doc.updatedAt) ? guard(ctx, () => isoDate(doc.updatedAt, whereIs(def.coll, "updatedAt", doc))) ?? null : null;
      if (!present(doc.createdAt) || !present(doc.updatedAt)) ctx.notes.add(`${def.coll}: a missing createdAt/updatedAt was filled from the other, or the import time`);
      row.push(created ?? updated ?? ctx.nowIso, updated ?? created ?? ctx.nowIso);
    }
    if (def.sync) {
      for (const key of ["_changedAt", "_appliedAt", "_syncedUpdatedAt"]) row.push(present(doc[key]) ? guard(ctx, () => isoDate(doc[key], whereIs(def.coll, key, doc))) ?? null : null);
    }
    return row;
  });
  if (unmapped.size) ctx.notes.add(`${def.coll}: fields with no column were not imported: ${[...unmapped].sort().join(", ")}`);
  return { def, columns, rows };
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* References that point nowhere                                                                                      */
/* ------------------------------------------------------------------------------------------------------------------ */

function countDangling(source: Source, skippedGames: Set<string>): Record<string, number> {
  const ids = (name: string) => new Set((source[name] ?? []).map((doc) => hexId(doc._id, whereIs(name, "_id", doc))));
  const users = ids("users");
  const games = ids("gamelibraries");
  const collections = ids("collections");
  const out: Record<string, number> = {};
  const bump = (key: string, by = 1) => {
    if (by > 0) out[key] = (out[key] ?? 0) + by;
  };
  /** A reference to a game that was skipped on purpose is counted apart from references that were already broken in the source. */
  const gameRef = (key: string, id: string) => {
    if (games.has(id)) return;
    bump(skippedGames.has(id) ? `${key} (skipped legacy game)` : key);
  };
  for (const def of TABLES) {
    if (!def.owned) continue;
    bump(`${def.coll}.userId -> users`, (source[def.coll] ?? []).filter((doc) => !users.has(hexId(doc.userId, whereIs(def.coll, "userId", doc)))).length);
  }
  for (const name of ["playsessions", "notes", "reviews"]) for (const doc of source[name] ?? []) gameRef(`${name}.gameId -> gamelibraries`, hexId(doc.gameId, whereIs(name, "gameId", doc)));
  for (const doc of source.activities ?? []) {
    if (present(doc.gameId)) gameRef("activities.gameId -> gamelibraries", hexId(doc.gameId, whereIs("activities", "gameId", doc)));
  }
  bump("activities.collectionId -> collections", (source.activities ?? []).filter((doc) => present(doc.collectionId) && !collections.has(hexId(doc.collectionId, whereIs("activities", "collectionId", doc)))).length);
  for (const doc of source.collections ?? []) for (const id of (doc.gameIds as unknown[] | undefined) ?? []) gameRef("collections.gameIds[] -> gamelibraries", hexId(id, whereIs("collections", "gameIds", doc)));
  return out;
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* Writing                                                                                                            */
/* ------------------------------------------------------------------------------------------------------------------ */

type Tx = Pick<Db, "$executeRawUnsafe" | "$queryRawUnsafe">;

async function insertRows(tx: Tx, table: string, columns: { name: string; cast: string }[], rows: unknown[][], batch: number, afterBatch: (n: number) => void) {
  for (let start = 0; start < rows.length; start += batch) {
    const chunk = rows.slice(start, start + batch);
    const params: unknown[] = [];
    const tuples = chunk.map((row) => `(${row.map((value, i) => (params.push(value), `$${params.length}::${columns[i].cast}`)).join(", ")})`);
    await tx.$executeRawUnsafe(`INSERT INTO roninarc.${table} (${columns.map((column) => column.name).join(", ")}) VALUES ${tuples.join(", ")}`, ...params);
    afterBatch(chunk.length);
  }
}

const tableCount = async (tx: Tx, table: string) => Number((await tx.$queryRawUnsafe<{ n: bigint | number | string }[]>(`SELECT count(*) AS n FROM roninarc.${table}`))[0].n);

/** An error message with the given secrets (a Mongo URI) and anything that looks like a connection string blanked out. */
export function redactSecrets(message: string, secrets: string[]): string {
  let out = message;
  for (const secret of secrets) if (secret) out = out.split(secret).join("<hidden>");
  return out.replace(/(mongodb(?:\+srv)?|postgres(?:ql)?):\/\/[^\s'"]+/gi, "$1://<hidden>");
}

/** `"done"` once an import has finished in this database (the `roninarc.meta` row `mongo_import` exists), else `"none"`. */
export async function importStatus(client: Db): Promise<"none" | "done"> {
  const rows = await client.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM roninarc.meta WHERE key = $1`, IMPORT_MARKER);
  return rows.length > 0 ? "done" : "none";
}

/**
 * Two accounts may share an email once case is ignored (2.x tolerated that; Postgres' `users_email_unique_ci` does not). The account
 * with the lowest `_id` keeps the email and every later one is imported with no email (`""`, which the app treats as "no email" like
 * the legacy account, and which the unique index skips). The warning names account ids only, never the emails.
 */
function dedupeEmails(users: Doc[], notes: Notes): Doc[] {
  const idOf = (doc: Doc) => hexId(doc._id, whereIs("users", "_id", doc));
  const seen = new Set<string>();
  const dropped = new Set<string>();
  for (const doc of [...users].sort((a, b) => (idOf(a) < idOf(b) ? -1 : idOf(a) > idOf(b) ? 1 : 0))) {
    const email = typeof doc.email === "string" ? doc.email : "";
    if (!email) continue;
    const key = email.toLowerCase();
    if (seen.has(key)) dropped.add(idOf(doc));
    else seen.add(key);
  }
  if (!dropped.size) return users;
  notes.add(`users: ${dropped.size} account(s) shared an email with an earlier account (ignoring case); the earliest id kept it and these lost it (imported with no email): ${[...dropped].sort().join(", ")}`);
  return users.map((doc) => (dropped.has(idOf(doc)) ? { ...doc, email: "" } : doc));
}

/** A game from the early schema (before RoninArc Cloud): no `userId`, an ObjectId in a lower-case `userid` instead. 2.x never showed them. */
const isLegacyGame = (doc: Doc) => !present(doc.userId) && Object.prototype.hasOwnProperty.call(doc, "userid");

/**
 * Collecting mode only: drops (and reports) every document whose `_id`, or owner for an owned collection, is not an id, so the
 * rest of `plan` can run over the others and find its own errors too. The real import never gets here: it stops at the first one.
 */
function dropUnreadable(data: Source, errors: string[]): Source {
  const out: Source = { ...data };
  for (const def of TABLES) {
    out[def.coll] = data[def.coll].filter((doc) => {
      let ok = true;
      const check = (field: string) => {
        try {
          hexId(doc[field], whereIs(def.coll, field, doc));
        } catch (error) {
          errors.push((error as Error).message);
          ok = false;
        }
      };
      check("_id");
      if (def.owned) check("userId");
      return ok;
    });
  }
  return out;
}

/**
 * The rows an import would write, worked out from the source documents without touching any database. With `errors`, conversion
 * errors are collected there (all of them) instead of thrown at the first.
 */
function plan(source: Source, now: Date, errors?: string[]) {
  const notes = new Notes();
  // Games from the early schema are left out (the owner's decision); the others of the collection are imported as usual.
  const skipped: Record<string, number> = {};
  const skippedGames = new Set<string>();
  const legacy = source.gamelibraries.filter(isLegacyGame);
  if (legacy.length) {
    skipped.gamelibraries = legacy.length;
    for (const doc of legacy) {
      try {
        skippedGames.add(hexId(doc._id, whereIs("gamelibraries", "_id", doc)));
      } catch {
        // a skipped document with no usable _id cannot be referenced by anything
      }
    }
    notes.add(`${legacy.length} game(s) in the old "userid" format were skipped (made before RoninArc Cloud; never shown by 2.x)`);
  }
  let data: Source = { ...source, gamelibraries: source.gamelibraries.filter((doc) => !isLegacyGame(doc)) };
  if (errors) data = dropUnreadable(data, errors);
  data = { ...data, users: dedupeEmails(data.users, notes) };
  // Every account gets a personal workspace, as sign-up gives one. Rows whose owner has no account (data that was never
  // cleaned up) still need a workspace id: those owners get one too, without an account row, and the report says so.
  const workspaceOf = new Map<string, string>();
  const workspaces: unknown[][] = [];
  const addWorkspace = (userId: string, name: string) => {
    const id = newId();
    workspaceOf.set(userId, id);
    workspaces.push([id, name || "Personal", userId, now.toISOString()]);
  };
  for (const user of data.users) {
    const id = hexId(user._id, whereIs("users", "_id", user));
    addWorkspace(id, String(user.displayName || user.username || "Personal"));
  }
  const accounts = workspaceOf.size;
  for (const def of TABLES) {
    if (!def.owned) continue;
    for (const doc of data[def.coll]) {
      const owner = hexId(doc.userId, whereIs(def.coll, "userId", doc));
      if (!workspaceOf.has(owner)) addWorkspace(owner, "Personal");
    }
  }
  if (workspaceOf.size > accounts) notes.add(`${workspaceOf.size - accounts} owner id(s) in the data have no account: each got a personal workspace and their rows were kept`);

  const ctx: Ctx = { nowIso: now.toISOString(), notes, workspaceOf, errors };
  const prepared = TABLES.map((def) => prepare(def, data[def.coll], ctx));
  // A reference that is not an id was already reported above; counting dangling ones needs ids that all parse.
  const danglingRefs = errors?.length ? {} : countDangling(data, skippedGames);
  return { notes, workspaces, prepared, danglingRefs, skipped };
}

/**
 * Copies a whole MongoDB database into this Postgres database, once. Reads the source first (nothing is held open in the
 * transaction), then writes everything in ONE transaction made only of SQL: personal workspaces, every row in batched
 * INSERTs, a count check per collection, and the `mongo_import` marker last. Any failure (a bad row, a count that does
 * not match, a clash with rows already there) rolls everything back and leaves no marker, so the next run starts clean.
 * Refuses with "already imported" when the marker exists.
 */
export async function importFromMongo(source: MongoSource, client: Db, opts: ImportOptions = {}): Promise<ImportReport> {
  const started = Date.now();
  if ((await importStatus(client)) === "done") throw new Error(ALREADY_IMPORTED);

  const startupWarnings: string[] = [];
  const data = source.kind === "dump" ? await readDump(source.dir, startupWarnings) : await readMongo(source.uri, source.dbName);

  // Checked before anything is converted or opened for writing: a wrong database name reads as an empty one.
  if (opts.refuseEmptySource && COLLECTIONS.every((name) => (data[name] ?? []).length === 0)) throw new EmptySourceError(source);

  const now = opts.now ?? new Date();
  const batch = Math.max(1, opts.batchSize ?? BATCH);
  const { notes, workspaces, prepared, danglingRefs, skipped } = plan(data, now);

  const counts: ImportReport["counts"] = {};
  await client.$transaction(async (tx) => {
    // Checked again inside, so two importers started together cannot both pass.
    if ((await tx.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM roninarc.meta WHERE key = $1`, IMPORT_MARKER)).length > 0) throw new Error(ALREADY_IMPORTED);

    const before = new Map<string, number>();
    for (const { def } of prepared) before.set(def.table, await tableCount(tx, def.table));

    await insertRows(
      tx,
      "workspaces",
      [
        { name: "id", cast: "varchar" },
        { name: "name", cast: "text" },
        { name: "owner_user_id", cast: "varchar" },
        { name: "created_at", cast: "timestamptz" },
      ],
      workspaces,
      batch,
      () => undefined,
    );

    let inserted = 0;
    for (const { def, columns, rows } of prepared) {
      await insertRows(tx, def.table, columns, rows, batch, (n) => {
        inserted += n;
        if (opts.failAfter !== undefined && inserted >= opts.failAfter) throw new Error(`injected failure after ${inserted} rows`);
      });
    }

    for (const { def, rows } of prepared) {
      const imported = (await tableCount(tx, def.table)) - (before.get(def.table) ?? 0);
      counts[def.coll] = { source: data[def.coll].length, imported, ...(skipped[def.coll] ? { skipped: skipped[def.coll] } : {}) };
      if (rows.length !== data[def.coll].length - (skipped[def.coll] ?? 0)) throw new Error(`${def.coll}: ${rows.length} rows were prepared from ${data[def.coll].length} documents; nothing was imported`);
    }
    // read N, skipped K: N - K must have been written
    const mismatched = Object.entries(counts).filter(([, n]) => n.source - (n.skipped ?? 0) !== n.imported);
    if (mismatched.length) throw new Error(`import counts do not match (${mismatched.map(([name, n]) => `${name}: ${n.source} read, ${n.skipped ?? 0} skipped, ${n.imported} written`).join("; ")}); nothing was imported`);

    await tx.$executeRawUnsafe(
      `INSERT INTO roninarc.meta (key, value, updated_at) VALUES ($1, $2::jsonb, $3::timestamptz)`,
      IMPORT_MARKER,
      jsonText({
        importedAt: now.toISOString(),
        source: source.kind,
        counts: Object.fromEntries(Object.entries(counts).map(([name, n]) => [name, n.imported])),
        // documents read but left out on purpose; read = written + skipped
        skipped: skipped,
      }),
      now.toISOString(),
    );
  }, TX_OPTIONS);

  return { counts, durationMs: Date.now() - started, warnings: [...startupWarnings, ...notes.list()], danglingRefs };
}

export interface DryRunReport {
  /** Per Mongo collection: documents read. */
  counts: Record<string, number>;
  /** Per Mongo collection with any: documents read that the real import would leave out on purpose (so it would write counts - skipped). */
  skipped: Record<string, number>;
  /** Every conversion error found, in the `coll.field (document <_id>): reason` form, with no values. The real import would stop at the first. Empty when the data converts. */
  errors: string[];
  /** The source documents as JSON text, in bytes: a rough guide to the space they need in Postgres (indexes add some). */
  sourceBytes: number;
  durationMs: number;
  warnings: string[];
  danglingRefs: Record<string, number>;
}

/**
 * Reads the source and converts every document exactly as `importFromMongo` would (so a bad value gives the same message), but
 * opens no database and writes nothing. For checking an Atlas database's size before the real import. Unlike the real import it
 * does not stop at the first bad document: every one is listed in `errors`.
 */
export async function dryRunFromMongo(source: MongoSource, opts: Pick<ImportOptions, "now"> = {}): Promise<DryRunReport> {
  const started = Date.now();
  const startupWarnings: string[] = [];
  const data = source.kind === "dump" ? await readDump(source.dir, startupWarnings) : await readMongo(source.uri, source.dbName);
  const errors: string[] = [];
  const { notes, danglingRefs, skipped } = plan(data, opts.now ?? new Date(), errors);
  return {
    counts: Object.fromEntries(COLLECTIONS.map((name) => [name, (data[name] ?? []).length])),
    skipped,
    errors,
    sourceBytes: COLLECTIONS.reduce((sum, name) => sum + Buffer.byteLength(EJSON.stringify(data[name] ?? [], { relaxed: true })), 0),
    durationMs: Date.now() - started,
    warnings: [...startupWarnings, ...notes.list()],
    danglingRefs,
  };
}
