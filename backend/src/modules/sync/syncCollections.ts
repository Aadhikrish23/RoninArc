import { db } from "../../db/client";
import { keepGameDbIds } from "./syncKeys";

/**
 * How one column travels on the wire (and what it holds when the wire leaves it out):
 * id / ids: 24-hex ids ({$oid}); date: {$date}; json: an object (dates inside named by `dates`).
 */
export type Kind = "id" | "ids" | "string" | "strings" | "int" | "float" | "bool" | "date" | "json";

export interface FieldSpec {
  kind: Kind;
  /** A document without it isn't taken (the column has no default). */
  required?: boolean;
  /** What the column holds when the wire omits it (replace semantics: omitted means reset). Omit for required fields. */
  def?: unknown;
  /** The old Mongo documents carried an explicit `null` for this field; keep sending it. Every other empty field is left out. */
  nullOnWire?: boolean;
  /** json only: paths to ISO-string dates, sent as {$date}. `*` is any key. */
  dates?: string[];
}

export interface SyncedCollection {
  /** Name used on the wire and in tombstones. */
  name: string;
  /** The Prisma delegate name, and the table (roninarc schema) for the statements Prisma cannot express. */
  model: "game" | "collection" | "review" | "note" | "playSession" | "activity" | "recommendationFeedback";
  table: string;
  /** The content columns, in the order the wire has always listed them. The id, user, workspace and the four sync times are handled by the sync code. */
  fields: Record<string, FieldSpec>;
  /**
   * Fields that identify "the same thing" across devices, besides userId; any one of them matching
   * is enough, first listed first. Two devices adding the same game offline make two ids for one
   * game; the cloud merges them and tells the device which id won.
   */
  naturalKeys?: string[];
  /**
   * The natural keys are backed by a unique index (the old Mongo indexes, now Postgres'): a pulled copy that clashes with
   * another row of the same key is that row's twin, always. Without it (games: two games of one igdbId are legitimate,
   * the owner has some) only a twin that has not been pushed yet is merged away.
   */
  uniqueKeys?: boolean;
  /** Fields that belong to one PC and never sync (a game's .exe path differs per PC). */
  localOnly?: string[];
  /** Fields pointing at another synced collection's ids, rewritten when an id is merged away. */
  refs?: { coll: string; field: string; array?: boolean }[];
  /** For a natural-key merge: combine both versions instead of keeping only the newer one. */
  merge?: (winner: any, loser: any) => any;
}

const str = (def: unknown = ""): FieldSpec => ({ kind: "string", def });
const nullable = (kind: Kind, nullOnWire = false): FieldSpec => ({ kind, def: null, ...(nullOnWire ? { nullOnWire } : {}) });
const list = (): FieldSpec => ({ kind: "strings", def: [] });

const unionIds = (a: unknown[] = [], b: unknown[] = []) => {
  const seen = new Set<string>();
  return [...a, ...b].filter((id) => {
    const key = String(id);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

/** In dependency order: games before what points at them, so merges are known first. */
export const SYNCED: SyncedCollection[] = [
  {
    name: "games",
    model: "game",
    table: "games",
    fields: {
      rawgId: nullable("int", true),
      igdbId: nullable("int", true),
      title: { kind: "string", required: true },
      description: str(),
      tags: list(),
      styleTags: list(),
      artwork: { kind: "json", def: { selectedSource: "manual", sources: {} } },
      developer: str(),
      exePath: str(),
      custom: { kind: "bool", def: false },
      priorMinutes: { kind: "int", def: 0 },
      lastPlayedAt: nullable("date"),
      progressStatus: str("none"),
      providers: { kind: "json", def: {}, dates: ["*.syncedAt"] },
      provider: str("manual"),
      providerGameId: nullable("string"),
      providerTitle: nullable("string"),
      normalizedTitle: nullable("string"),
      metadataSyncedAt: nullable("date"),
      screenshots: list(),
      trailers: list(),
      communityRating: { kind: "float", def: 0 },
      criticScore: nullable("float", true),
      website: str(),
      playtime: { kind: "float", def: 0 },
      developers: list(),
      series: list(),
      publishers: list(),
      metadataState: { kind: "json", def: { status: "none" }, dates: ["lastAttempt", "lastSuccess"] },
    },
    naturalKeys: ["igdbId", "rawgId"],
    localOnly: ["exePath"],
    merge: keepGameDbIds,
  },
  {
    name: "collections",
    model: "collection",
    table: "collections",
    fields: { name: { kind: "string", required: true }, description: str(), gameIds: { kind: "ids", def: [] } },
    naturalKeys: ["name"],
    uniqueKeys: true,
    refs: [{ coll: "games", field: "gameIds", array: true }],
    // "Soulslikes" made on the phone and on the PC: one collection with both lists.
    merge: (winner, loser) => ({ ...winner, gameIds: unionIds(winner.gameIds, loser.gameIds) }),
  },
  {
    name: "reviews",
    model: "review",
    table: "reviews",
    fields: { gameId: { kind: "id", required: true }, rating: { kind: "float", required: true }, reviewText: str() },
    naturalKeys: ["gameId"],
    uniqueKeys: true,
    refs: [{ coll: "games", field: "gameId" }],
  },
  {
    name: "notes",
    model: "note",
    table: "notes",
    fields: { gameId: { kind: "id", required: true }, content: { kind: "string", required: true } },
    refs: [{ coll: "games", field: "gameId" }],
  },
  {
    name: "playSessions",
    model: "playSession",
    table: "play_sessions",
    fields: {
      gameId: { kind: "id", required: true },
      startedAt: { kind: "date", required: true },
      endedAt: nullable("date", true),
      durationMinutes: { kind: "int", def: 0 },
      manual: { kind: "bool", def: false },
      precision: str("day"),
    },
    refs: [{ coll: "games", field: "gameId" }],
  },
  {
    name: "activities",
    model: "activity",
    table: "activities",
    fields: {
      type: { kind: "string", required: true },
      message: { kind: "string", required: true },
      gameId: nullable("id"),
      collectionId: nullable("id"),
    },
    refs: [
      { coll: "games", field: "gameId" },
      { coll: "collections", field: "collectionId" },
    ],
  },
  {
    name: "feedback",
    model: "recommendationFeedback",
    table: "recommendation_feedbacks",
    fields: { rawgId: nullable("int"), igdbId: nullable("int"), title: str() },
    naturalKeys: ["igdbId", "rawgId"],
    uniqueKeys: true,
    merge: keepGameDbIds,
  },
];

export const syncedByName = new Map(SYNCED.map((c) => [c.name, c]));

/** The Prisma delegate of a collection, loosely typed: one code path serves all seven models. */
export const rowsOf = (coll: SyncedCollection): any => (db() as any)[coll.model];

/**
 * When a row last changed, in the author's terms. A change pushed from a device keeps the device's time (`changedAt`, on
 * the wire `_changedAt`) while the cloud stamps `updatedAt` with its own clock for pulling; a later edit through the
 * cloud's own API moves `updatedAt` past `appliedAt`.
 */
export function changedAt(doc: { updatedAt?: Date | string | null; changedAt?: Date | string | null; appliedAt?: Date | string | null } | null | undefined): Date {
  const updated = doc?.updatedAt ? new Date(doc.updatedAt) : new Date(0);
  if (doc?.appliedAt && doc?.changedAt && +new Date(doc.appliedAt) === +updated) return new Date(doc.changedAt);
  return updated;
}
