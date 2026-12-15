import type { GameRow } from "../../../../library/gameStore";

/** A library game as the assistant reads it: a games row with `_id` beside `id` (see `withMongoId`). */
export type LibraryGame = Omit<GameRow, "providers" | "artwork" | "metadataState"> & {
  _id: string;
  rating?: number | null;
  /** Which stores own it, e.g. `{ steam: { installed: true } }`. */
  providers: Record<string, { installed?: boolean }>;
  artwork: { selectedSource: string; sources: Record<string, string> };
  metadataState: { status: string } & Record<string, unknown>;
};
