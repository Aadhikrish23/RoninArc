import type { Game, Status } from "../types/library";
import type { Collection } from "../../collections/types/collection";
import { isInstalled, resolveLaunch } from "./launch";
import { matchesTitle } from "./titleSearch";

/**
 * The "All games" filters. Choices inside a group are alternatives (OR); groups narrow each other (AND).
 * No React and no storage here, so the rules can be tested on their own.
 */

export const STATUS_OPTIONS = [
  { value: "none", label: "No status" },
  { value: "plan", label: "Plan to Play" },
  { value: "playing", label: "Playing" },
  { value: "paused", label: "Paused" },
  { value: "completed", label: "Completed" },
  { value: "dropped", label: "Dropped" },
] as const;

export const SOURCE_OPTIONS = [
  { value: "steam", label: "From Steam" },
  { value: "epic", label: "From Epic" },
  { value: "manual", label: "Added by me" },
] as const;

export const PC_OPTIONS = [
  { value: "installed", label: "Installed" },
  { value: "notInstalled", label: "Not installed" },
  { value: "noLocation", label: "No location set" },
] as const;

export const TIME_OPTIONS = [
  { value: "never", label: "Never played" },
  { value: "under5", label: "Under 5 h" },
  { value: "from5to30", label: "5 to 30 h" },
  { value: "over30", label: "Over 30 h" },
] as const;

export const RATING_OPTIONS = [
  { value: "unrated", label: "Unrated" },
  { value: "low", label: "1 to 6" },
  { value: "mid", label: "7 to 8" },
  { value: "high", label: "9 to 10" },
] as const;

export const ADDED_OPTIONS = [
  { value: "week", label: "Last 7 days" },
  { value: "month", label: "Last 30 days" },
  { value: "year", label: "This year" },
  { value: "older", label: "Before this year" },
] as const;

type ValueOf<T extends readonly { value: string }[]> = T[number]["value"];

export interface Filters {
  status: Status[];
  source: ValueOf<typeof SOURCE_OPTIONS>[];
  pc: ValueOf<typeof PC_OPTIONS>[];
  time: ValueOf<typeof TIME_OPTIONS>[];
  rating: ValueOf<typeof RATING_OPTIONS>[];
  genre: string[];
  collection: string[];
  added: ValueOf<typeof ADDED_OPTIONS>[];
  /** A custom "added" range, as YYYY-MM-DD; either end may be empty. It is one more choice in the Added group. */
  from: string;
  to: string;
}

export type FilterGroup = Exclude<keyof Filters, "from" | "to">;

export const FILTER_GROUPS: FilterGroup[] = ["status", "source", "pc", "time", "rating", "genre", "collection", "added"];

export const EMPTY_FILTERS: Filters = {
  status: [],
  source: [],
  pc: [],
  time: [],
  rating: [],
  genre: [],
  collection: [],
  added: [],
  from: "",
  to: "",
};

export const BUILT_IN_VIEWS: { name: string; filters: Filters }[] = [
  { name: "All games", filters: EMPTY_FILTERS },
  { name: "Ready to play", filters: { ...EMPTY_FILTERS, pc: ["installed"] } },
  { name: "Backlog", filters: { ...EMPTY_FILTERS, status: ["none", "plan"] } },
  { name: "Needs a location", filters: { ...EMPTY_FILTERS, pc: ["noLocation"] } },
  { name: "Finished unrated", filters: { ...EMPTY_FILTERS, status: ["completed"], rating: ["unrated"] } },
];

export const hasRange = (f: Filters) => Boolean(f.from || f.to);

/** How many choices are on; a custom range counts as one. */
export const activeCount = (f: Filters) => FILTER_GROUPS.reduce((sum, group) => sum + f[group].length, hasRange(f) ? 1 : 0);

const signature = (f: Filters) => JSON.stringify([...FILTER_GROUPS.map((group) => [...f[group]].sort()), f.from, f.to]);

export const sameFilters = (a: Filters, b: Filters) => signature(a) === signature(b);

const FIXED: Partial<Record<FilterGroup, readonly { value: string }[]>> = {
  status: STATUS_OPTIONS,
  source: SOURCE_OPTIONS,
  pc: PC_OPTIONS,
  time: TIME_OPTIONS,
  rating: RATING_OPTIONS,
  added: ADDED_OPTIONS,
};

/** Filters as read back from storage: anything unknown or damaged is left out. */
export function readFilters(stored: unknown): Filters {
  const source = (stored && typeof stored === "object" ? stored : {}) as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const group of FILTER_GROUPS) {
    const known = FIXED[group]?.map((o) => o.value);
    const values = Array.isArray(source[group]) ? (source[group] as unknown[]) : [];
    result[group] = values.filter((v): v is string => typeof v === "string" && (!known || known.includes(v)));
  }
  for (const end of ["from", "to"] as const) {
    const value = source[end];
    result[end] = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
  }
  return result as unknown as Filters;
}

const DAY = 86_400_000;

/** A moment as the local calendar day, the way a date field writes it. */
const localDay = (at: Date) =>
  `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;

/** Which "added" choices a game satisfies, the custom range among them. */
function addedValues(game: Game, filters: Filters, now: Date): string[] {
  const at = new Date(game.createdAt);
  if (Number.isNaN(at.getTime())) return [];
  const age = now.getTime() - at.getTime();
  const values: string[] = [];
  if (age <= 7 * DAY) values.push("week");
  if (age <= 30 * DAY) values.push("month");
  values.push(at.getFullYear() >= now.getFullYear() ? "year" : "older");
  if (hasRange(filters)) {
    const day = localDay(at);
    if ((!filters.from || day >= filters.from) && (!filters.to || day <= filters.to)) values.push("custom");
  }
  return values;
}

function timeValue(minutes: number) {
  if (minutes <= 0) return "never";
  if (minutes < 5 * 60) return "under5";
  return minutes <= 30 * 60 ? "from5to30" : "over30";
}

function ratingValue(rating: number | null | undefined) {
  if (typeof rating !== "number") return "unrated";
  if (rating < 7) return "low";
  return rating < 9 ? "mid" : "high";
}

/** For every group, the options this game counts under. */
function valuesOf(game: Game, collections: Map<string, string[]>, filters: Filters, now: Date): Record<FilterGroup, string[]> {
  const providers = game.providers ?? {};
  const pc: string[] = [isInstalled(game) ? "installed" : "notInstalled"];
  // The same test the PC scan uses: there is no program to start.
  if (!resolveLaunch(game).path) pc.push("noLocation");
  const source: string[] = Object.keys(providers).length === 0 ? ["manual"] : Object.keys(providers);
  return {
    status: [game.progressStatus || "none"],
    source,
    pc,
    time: [timeValue(game.playedMinutes ?? 0)],
    rating: [ratingValue(game.rating)],
    genre: game.tags ?? [],
    collection: collections.get(game._id) ?? [],
    added: addedValues(game, filters, now),
  };
}

export interface FilterResult {
  matches: Game[];
  /** Per group, how many games each option would have, given the search and every *other* group. */
  counts: Record<FilterGroup, Record<string, number>>;
}

export function filterLibrary(
  games: Game[],
  filters: Filters,
  { search = "", collections, now = new Date() }: { search?: string; collections: Collection[]; now?: Date },
): FilterResult {
  const inCollections = new Map<string, string[]>();
  for (const collection of collections) {
    for (const member of collection.gameIds) {
      const list = inCollections.get(member._id);
      if (list) list.push(collection._id);
      else inCollections.set(member._id, [collection._id]);
    }
  }

  const counts = Object.fromEntries(FILTER_GROUPS.map((group) => [group, {} as Record<string, number>])) as FilterResult["counts"];
  // Every option starts at zero, so one that no game has still says so.
  for (const group of FILTER_GROUPS) {
    for (const option of FIXED[group] ?? []) counts[group][option.value] = 0;
    for (const value of filters[group]) counts[group][value] = 0;
  }
  counts.added.custom = 0;
  for (const collection of collections) counts.collection[collection._id] = 0;

  const chosen = FILTER_GROUPS.map((group) => {
    const values = new Set<string>(filters[group]);
    if (group === "added" && hasRange(filters)) values.add("custom");
    return { group, values };
  });

  const matches: Game[] = [];
  for (const game of games) {
    const has = valuesOf(game, inCollections, filters, now);
    for (const genre of has.genre) counts.genre[genre] ??= 0;
    if (!matchesTitle(game.title, search)) continue;

    let failed: FilterGroup | null = null;
    let failures = 0;
    for (const { group, values } of chosen) {
      if (values.size > 0 && !has[group].some((v) => values.has(v))) {
        failed = group;
        if (++failures > 1) break;
      }
    }
    if (failures > 1) continue;
    if (failures === 0) matches.push(game);
    // A game that only one group turns away still counts towards that group's own options.
    for (const group of failed ? [failed] : FILTER_GROUPS) {
      for (const value of new Set(has[group])) counts[group][value] = (counts[group][value] ?? 0) + 1;
    }
  }
  return { matches, counts };
}
