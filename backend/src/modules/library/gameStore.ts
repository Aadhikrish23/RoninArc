import type { Game } from "../../generated/prisma/client";
import { db, type Db } from "../../db/client";
import { isId, isUserId, newId } from "../../db/ids";
import { gameToApi } from "../../db/shape";
import { touch } from "../../db/touch";
import { pcNow } from "../../shared/clock";
import { workspaceIdFor } from "../../db/workspace";

/** One row of the games table, as Prisma returns it. */
export type GameRow = Game;

/** The JSON the API has always sent for a game. */
export type GameJson = ReturnType<typeof gameJson>;

/** A Prisma client or the transaction client of `db().$transaction(async (tx) => ...)`. */
type Client = Pick<Db, "$executeRawUnsafe">;

/**
 * Columns that Mongo left out of a game until they had a value. Postgres stores them as null, which the API's schema
 * (`providerGameId: { type: "string" }`) does not allow, so a null is left out as it always was.
 */
const ABSENT_WHEN_NULL = ["lastPlayedAt", "providerGameId", "providerTitle", "normalizedTitle", "metadataSyncedAt"] as const;

/** Sync bookkeeping, not part of a game: Mongo kept it in `_changedAt`/`_appliedAt`, which the API never showed either. */
const SYNC_FIELDS = ["changedAt", "appliedAt"] as const;

/** A game row as API JSON: `_id`, `id` and `imageURL`, ISO dates, no storage-only fields. */
export function gameJson(row: GameRow) {
  const json = gameToApi(row) as ReturnType<typeof gameToApi<GameRow>> & Record<string, unknown>;
  for (const key of ABSENT_WHEN_NULL) if (json[key] === null) delete json[key];
  for (const key of SYNC_FIELDS) delete json[key];
  return json;
}

/** The game with this id in this user's library; null when there is none (or the id is not an id). */
export async function findGameRow(userId: string, gameId: unknown): Promise<GameRow | null> {
  if (!isId(gameId) || !isUserId(userId)) return null;
  return db().game.findFirst({ where: { id: gameId, userId } });
}

/** Whether the user has this game. */
export async function gameExists(userId: string, gameId: unknown): Promise<boolean> {
  if (!isId(gameId) || !isUserId(userId)) return false;
  return (await db().game.count({ where: { id: gameId, userId } })) > 0;
}

/** The title of one of the user's games, or undefined. */
export async function gameTitleOf(userId: string, gameId: unknown): Promise<string | undefined> {
  if (!isId(gameId) || !isUserId(userId)) return undefined;
  return (await db().game.findFirst({ where: { id: gameId, userId }, select: { title: true } }))?.title;
}

/** All of a user's games, oldest first (the order Mongo gave: insertion order). */
export function userGameRows(userId: string): Promise<GameRow[]> {
  if (!isUserId(userId)) return Promise.resolve([]);
  return db().game.findMany({ where: { userId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
}

/** A row the way code written for Mongo lean results reads it: `_id` beside `id`. */
export const withMongoId = <T extends { id: string }>(row: T): T & { _id: string } => ({ ...row, _id: row.id });

/** One of the user's games by its exact title (the oldest, if two share it), with `_id` beside `id`; null when there is none. */
export async function gameByTitle(userId: string, title: string) {
  if (!isUserId(userId)) return null;
  const row = await db().game.findFirst({ where: { userId, title }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  return row ? withMongoId(row) : null;
}

/** The ids in `values` that are ids, once each. Mongo records refer to games by ObjectId; `String()` gives the same 24 hex characters. */
export function idsOf(values: Iterable<unknown>): string[] {
  const seen = new Set<string>();
  for (const value of values) {
    const id = value == null ? "" : String(value);
    if (isId(id)) seen.add(id);
  }
  return [...seen];
}

/**
 * Mongo records (notes, reviews, sessions, activities, collections) still refer to games by id while the games live in
 * Postgres. This is `.populate({ path: "gameId", match: { userId } })` done by hand: the user's games with these ids as API
 * JSON, keyed by id. An id that is not a game of this user's is simply absent.
 */
export async function gamesByIds(userId: string, ids: Iterable<unknown>): Promise<Map<string, GameJson>> {
  const wanted = idsOf(ids);
  if (wanted.length === 0 || !isUserId(userId)) return new Map();
  const rows = await db().game.findMany({ where: { userId, id: { in: wanted } } });
  return new Map(rows.map((row) => [row.id, gameJson(row)]));
}

/** A record the way `res.json` would send it: a Mongoose document through its `toJSON`, a lean object as it is. */
function plain(doc: any): Record<string, unknown> {
  if (doc && typeof doc.toJSON === "function") return doc.toJSON();
  return { ...doc };
}

/**
 * `.populate({ path, match: { userId } })` for one record's single game reference (`gameId`): the game, or null when the
 * game is gone or is not this user's.
 */
export async function withGame<T>(userId: string, docs: T[], path = "gameId"): Promise<any[]> {
  const records = docs.map(plain);
  const games = await gamesByIds(userId, records.map((r) => r[path]));
  return records.map((r) => ({ ...r, [path]: r[path] == null ? r[path] : (games.get(String(r[path])) ?? null) }));
}

/** Same for a list of game references (`gameIds`): the games in the same order; ids that are not the user's games drop out. */
export async function withGameList<T>(userId: string, docs: T[], path = "gameIds"): Promise<any[]> {
  const records = docs.map(plain);
  const games = await gamesByIds(userId, records.flatMap((r) => (r[path] as unknown[]) ?? []));
  return records.map((r) => ({
    ...r,
    [path]: ((r[path] as unknown[]) ?? []).map((id) => games.get(String(id))).filter((game): game is GameJson => !!game),
  }));
}

/** A new game: everything but `id`, `userId` and `workspaceId` is optional and defaults like the table. */
export type GameInsert = Partial<Omit<GameRow, "id" | "userId" | "workspaceId" | "artwork" | "providers" | "metadataState">> & {
  title: string;
  /** JSON columns: any plain object (Dates inside become ISO strings). */
  artwork?: unknown;
  providers?: unknown;
  metadataState?: unknown;
};

/** Rows per INSERT: ~35 parameters a row, so 500 rows stay far under Postgres' 65,535 limit. */
const INSERT_CHUNK = 500;

/** Marks a column that defaults to the insert time. */
const NOW = Symbol("now");

type Col = { column: string; field: keyof GameRow; cast: string; fallback: unknown };

/** Every writable column of `games` in one place: how a field is sent, and what it is when the caller gives nothing. */
const COLUMNS: Col[] = [
  { column: "rawg_id", field: "rawgId", cast: "int", fallback: null },
  { column: "igdb_id", field: "igdbId", cast: "int", fallback: null },
  { column: "title", field: "title", cast: "text", fallback: "" },
  { column: "description", field: "description", cast: "text", fallback: "" },
  { column: "tags", field: "tags", cast: "textarray", fallback: [] },
  { column: "style_tags", field: "styleTags", cast: "textarray", fallback: [] },
  { column: "artwork", field: "artwork", cast: "jsonb", fallback: { selectedSource: "manual", sources: {} } },
  { column: "developer", field: "developer", cast: "text", fallback: "" },
  { column: "exe_path", field: "exePath", cast: "text", fallback: "" },
  { column: "custom", field: "custom", cast: "boolean", fallback: false },
  { column: "prior_minutes", field: "priorMinutes", cast: "int", fallback: 0 },
  { column: "last_played_at", field: "lastPlayedAt", cast: "timestamptz", fallback: null },
  { column: "progress_status", field: "progressStatus", cast: "text", fallback: "none" },
  { column: "providers", field: "providers", cast: "jsonb", fallback: {} },
  { column: "provider", field: "provider", cast: "text", fallback: "manual" },
  { column: "provider_game_id", field: "providerGameId", cast: "text", fallback: null },
  { column: "provider_title", field: "providerTitle", cast: "text", fallback: null },
  { column: "normalized_title", field: "normalizedTitle", cast: "text", fallback: null },
  { column: "metadata_synced_at", field: "metadataSyncedAt", cast: "timestamptz", fallback: null },
  { column: "screenshots", field: "screenshots", cast: "textarray", fallback: [] },
  { column: "trailers", field: "trailers", cast: "textarray", fallback: [] },
  { column: "community_rating", field: "communityRating", cast: "float8", fallback: 0 },
  { column: "critic_score", field: "criticScore", cast: "float8", fallback: null },
  { column: "website", field: "website", cast: "text", fallback: "" },
  { column: "playtime", field: "playtime", cast: "float8", fallback: 0 },
  { column: "developers", field: "developers", cast: "textarray", fallback: [] },
  { column: "series", field: "series", cast: "textarray", fallback: [] },
  { column: "publishers", field: "publishers", cast: "textarray", fallback: [] },
  { column: "metadata_state", field: "metadataState", cast: "jsonb", fallback: { status: "none" } },
  { column: "created_at", field: "createdAt", cast: "timestamptz", fallback: NOW },
  { column: "updated_at", field: "updatedAt", cast: "timestamptz", fallback: NOW },
];

/** One parameter's SQL: a typed parameter. (Arrays travel as Postgres array literals: see `arrayLiteral`.) */
function placeholder(cast: string, index: number): string {
  return `$${index}::${cast === "textarray" ? "text[]" : cast}`;
}

/** A Postgres array literal for a list of strings, e.g. {"a","b \"c\""}. The same text works on PGlite and Postgres. */
export function arrayLiteral(values: readonly unknown[]): string {
  const quote = (value: unknown) => `"${String(value).split("\\").join("\\\\").split('"').join('\\"')}"`;
  return `{${values.map(quote).join(",")}}`;
}

function parameter(col: Col, value: unknown, now: string): unknown {
  const v = value === undefined ? col.fallback : value;
  if (v === NOW) return now;
  if (v === null) return null;
  if (col.cast === "timestamptz") return v instanceof Date ? v.toISOString() : String(v);
  if (col.cast === "textarray") return arrayLiteral(v as unknown[]);
  if (col.cast === "jsonb") return JSON.stringify(v);
  return v;
}

/**
 * Inserts many games with batched raw `INSERT ... VALUES` (Prisma's createMany is several times slower on PGlite for a
 * big first import). Every row gets the owner's `user_id` and `workspace_id` (both NOT NULL), real arrays for the TEXT[]
 * columns, and `updated_at` set here: `games` is a synced model with no @updatedAt. Returns the new ids in input order.
 * `rows` may carry their own `id` (the importer keeps existing ids); `options.client` may be a transaction client.
 */
export async function insertGames(
  userId: string,
  rows: (GameInsert & { id?: string })[],
  options: { client?: Client; workspaceId?: string } = {},
): Promise<string[]> {
  if (rows.length === 0) return [];
  const client = options.client ?? db();
  // Inside a transaction (one connection on PGlite) nothing else may query: pass the workspace id in, or ask before it opens.
  const workspaceId = options.workspaceId ?? (await workspaceIdFor(userId));
  const now = pcNow().toISOString();
  const ids: string[] = [];
  for (let start = 0; start < rows.length; start += INSERT_CHUNK) {
    const chunk = rows.slice(start, start + INSERT_CHUNK);
    const params: unknown[] = [];
    const tuples = chunk.map((row) => {
      const id = row.id ?? newId();
      ids.push(id);
      params.push(id, userId, workspaceId);
      const at = params.length - 2; // $at is the id, then user id, then workspace id
      const marks = [`$${at}`, `$${at + 1}`, `$${at + 2}`];
      for (const col of COLUMNS) {
        params.push(parameter(col, (row as Record<string, unknown>)[col.field], now));
        marks.push(placeholder(col.cast, params.length));
      }
      return `(${marks.join(", ")})`;
    });
    await client.$executeRawUnsafe(
      `INSERT INTO roninarc.games (id, user_id, workspace_id, ${COLUMNS.map((c) => c.column).join(", ")}) VALUES ${tuples.join(", ")}`,
      ...params,
    );
  }
  return ids;
}

/** Writes a user edit to one game (stamps `updatedAt`). Returns the new row, or null if the user has no such game. */
export async function updateGameRow(userId: string, gameId: string, data: Record<string, unknown>): Promise<GameRow | null> {
  if (!isId(gameId) || !isUserId(userId)) return null;
  const { count } = await db().game.updateMany({ where: { id: gameId, userId }, data: touch(data) as never });
  if (count === 0) return null;
  return db().game.findFirst({ where: { id: gameId, userId } });
}
