/** What a library move carries, shared by the module that receives it and the standalone code that sends it. */

/** Every library table, parents first. Neither schema declares foreign keys; this order keeps it true if one ever does. */
export const LIBRARY_TABLES = ["games", "collections", "epic_ownerships", "play_sessions", "notes", "reviews", "activities", "recommendation_feedbacks"] as const;

/** The library tables and `profile`: the display name and linked stores, one row. */
export const IMPORT_TABLES = [...LIBRARY_TABLES, "profile"] as const;
export type ImportTable = (typeof IMPORT_TABLES)[number];

export const IMPORT_LIMITS = {
  /** Rows, and characters of row text, in one batch. The host refuses a body over 1 MB. */
  batchRows: 1000,
  batchChars: 950_000,
  /** One run. */
  batches: 5000,
  rows: 500_000,
  bytes: 128 * 1024 * 1024,
};

export interface TableReport {
  table: string;
  rows: number;
  /** md5 over the rows in id order, without user_id and workspace_id; equal on both sides. */
  checksum: string;
}

/** `from` yields `k` (what to order by) and `j` (the row as jsonb). */
export const checksumSql = (from: string) =>
  `SELECT count(*)::text AS n, md5(coalesce(string_agg(md5(j::text), '' ORDER BY k COLLATE "C"), '')) AS sum FROM (${from}) x`;
