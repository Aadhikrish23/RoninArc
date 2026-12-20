import { test, expect } from "@playwright/test";
import {
  BUILT_IN_VIEWS,
  EMPTY_FILTERS,
  activeCount,
  filterLibrary,
  readFilters,
  sameFilters,
  type Filters,
} from "../../../frontend/src/features/library/utils/libraryFilters";

// The library's filtering on its own: OR inside a group, AND across groups, and a count for every option.
const NOW = new Date(2026, 5, 15, 12, 0, 0);
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

const game = (title: string, over: Record<string, unknown> = {}) =>
  ({ _id: title, title, progressStatus: "none", exePath: "", tags: [], rating: null, playedMinutes: 0, createdAt: daysAgo(1), ...over }) as any;

const LIBRARY = [
  game("Hades", { progressStatus: "playing", tags: ["Action", "Indie"], rating: 9.5, playedMinutes: 2400, providers: { steam: { installed: true, executable: "C:/h.exe" } } }),
  game("Celeste", { progressStatus: "completed", tags: ["Platform", "Indie"], playedMinutes: 299, createdAt: daysAgo(20) }),
  game("Elden Ring", { progressStatus: "completed", tags: ["RPG"], rating: 8.5, playedMinutes: 1800, exePath: "D:/er.exe", createdAt: daysAgo(90) }),
  game("Stardew Valley", { progressStatus: "plan", tags: ["Indie"], rating: 6.5, playedMinutes: 300, createdAt: new Date(2025, 2, 3, 12).toISOString(), providers: { epic: { installed: false } } }),
];
const COLLECTIONS = [{ _id: "c1", name: "Favourites", gameIds: [{ _id: "Hades" }, { _id: "Celeste" }] }] as any[];

const run = (filters: Partial<Filters>, search = "") => filterLibrary(LIBRARY, { ...EMPTY_FILTERS, ...filters }, { search, collections: COLLECTIONS, now: NOW });
const titles = (filters: Partial<Filters>, search = "") => run(filters, search).matches.map((g) => g.title);

test.describe("Library filters", () => {
  test("no filters keeps everything @positive", () => {
    expect(titles({})).toHaveLength(4);
    expect(activeCount(EMPTY_FILTERS)).toBe(0);
  });

  test("several choices in a group are OR, groups together are AND @positive", () => {
    expect(titles({ status: ["playing", "completed"] })).toEqual(["Hades", "Celeste", "Elden Ring"]);
    expect(titles({ status: ["playing", "completed"], genre: ["Indie"] })).toEqual(["Hades", "Celeste"]);
    expect(titles({ status: ["playing", "completed"], genre: ["Indie"] }, "cel")).toEqual(["Celeste"]);
  });

  test("source: Steam, Epic, or added by me @positive", () => {
    expect(titles({ source: ["steam"] })).toEqual(["Hades"]);
    expect(titles({ source: ["epic", "manual"] })).toEqual(["Celeste", "Elden Ring", "Stardew Valley"]);
  });

  test("on this PC: installed, not installed, no location set @positive", () => {
    expect(titles({ pc: ["installed"] })).toEqual(["Hades", "Elden Ring"]);
    expect(titles({ pc: ["notInstalled"] })).toEqual(["Celeste", "Stardew Valley"]);
    expect(titles({ pc: ["noLocation"] })).toEqual(["Celeste", "Stardew Valley"]);
    // A store can say "installed" without giving a program: installed, and still no location.
    const storeOnly = [game("Storeonly", { providers: { steam: { installed: true } } })];
    const pc = (value: Filters["pc"][number]) => filterLibrary(storeOnly, { ...EMPTY_FILTERS, pc: [value] }, { collections: [], now: NOW }).matches.length;
    expect([pc("installed"), pc("noLocation")]).toEqual([1, 1]);
  });

  test("time played bands: never, under 5 h, 5 to 30 h, over 30 h @positive", () => {
    const at = (playedMinutes: number) => [game("g", { playedMinutes })];
    const band = (minutes: number) =>
      (["never", "under5", "from5to30", "over30"] as const).filter((time) => filterLibrary(at(minutes), { ...EMPTY_FILTERS, time: [time] }, { collections: [], now: NOW }).matches.length);
    expect(band(0)).toEqual(["never"]);
    expect(band(1)).toEqual(["under5"]);
    expect(band(299)).toEqual(["under5"]);
    expect(band(300)).toEqual(["from5to30"]);
    expect(band(1800)).toEqual(["from5to30"]);
    expect(band(1801)).toEqual(["over30"]);
  });

  test("my rating: unrated, 1-6, 7-8, 9-10, with half points going down @positive", () => {
    expect(titles({ rating: ["unrated"] })).toEqual(["Celeste"]);
    expect(titles({ rating: ["low"] })).toEqual(["Stardew Valley"]); // 6.5
    expect(titles({ rating: ["mid"] })).toEqual(["Elden Ring"]); // 8.5
    expect(titles({ rating: ["high"] })).toEqual(["Hades"]);
  });

  test("collection @positive", () => {
    expect(titles({ collection: ["c1"] })).toEqual(["Hades", "Celeste"]);
    expect(titles({ collection: ["gone"] })).toEqual([]);
  });

  test("added: 7 days, 30 days, this year, older @positive", () => {
    expect(titles({ added: ["week"] })).toEqual(["Hades"]);
    expect(titles({ added: ["month"] })).toEqual(["Hades", "Celeste"]);
    expect(titles({ added: ["year"] })).toEqual(["Hades", "Celeste", "Elden Ring"]);
    expect(titles({ added: ["older"] })).toEqual(["Stardew Valley"]);
  });

  test("added: a From/To range includes both days, either end may be empty @positive", () => {
    expect(titles({ from: "2025-03-03", to: "2025-03-03" })).toEqual(["Stardew Valley"]);
    expect(titles({ to: "2025-12-31" })).toEqual(["Stardew Valley"]);
    expect(titles({ from: "2026-01-01" })).toEqual(["Hades", "Celeste", "Elden Ring"]);
    // The range is one more choice in the group, so it adds to the ticked ones.
    expect(titles({ added: ["week"], to: "2025-12-31" })).toEqual(["Hades", "Stardew Valley"]);
    expect(activeCount({ ...EMPTY_FILTERS, from: "2026-01-01", to: "2026-02-01" })).toBe(1);
  });

  test("a range that ends before it starts matches nothing @negative", () => {
    expect(titles({ from: "2026-02-01", to: "2026-01-01" })).toEqual([]);
  });

  test("each option's count follows the other groups and the search, not its own group @positive", () => {
    const { counts } = run({ status: ["completed"], genre: ["Indie"] });
    // Status counts look at the Indie games.
    expect(counts.status).toMatchObject({ playing: 1, completed: 1, plan: 1, dropped: 0, none: 0, paused: 0 });
    // Genre counts look at the completed games.
    expect(counts.genre).toEqual({ Action: 0, Indie: 1, Platform: 1, RPG: 1 });
    // Every other group looks at both.
    expect(counts.rating.unrated).toBe(1);
    expect(counts.collection.c1).toBe(1);
    expect(run({}, "eld").counts.status.completed).toBe(1);
    expect(run({ to: "2025-12-31" }).counts.added.custom).toBe(1);
  });

  test("built-in views @positive", () => {
    const view = (name: string) => titles(BUILT_IN_VIEWS.find((v) => v.name === name)!.filters);
    expect(BUILT_IN_VIEWS.map((v) => v.name)).toEqual(["All games", "Ready to play", "Backlog", "Needs a location", "Finished unrated"]);
    expect(view("All games")).toHaveLength(4);
    expect(view("Ready to play")).toEqual(["Hades", "Elden Ring"]);
    expect(view("Backlog")).toEqual(["Stardew Valley"]);
    expect(view("Needs a location")).toEqual(["Celeste", "Stardew Valley"]);
    expect(view("Finished unrated")).toEqual(["Celeste"]);
  });

  test("the order of choices doesn't matter when comparing with a view @positive", () => {
    expect(sameFilters({ ...EMPTY_FILTERS, status: ["plan", "none"] }, { ...EMPTY_FILTERS, status: ["none", "plan"] })).toBe(true);
    expect(sameFilters(EMPTY_FILTERS, { ...EMPTY_FILTERS, to: "2026-01-01" })).toBe(false);
  });

  test("stored filters that are damaged or from elsewhere are cleaned up @negative", () => {
    expect(readFilters(null)).toEqual(EMPTY_FILTERS);
    expect(readFilters("nonsense")).toEqual(EMPTY_FILTERS);
    expect(readFilters({ status: ["completed", "exploded", 3], genre: "Indie", time: ["never"], from: "yesterday", to: "2026-01-01" })).toEqual({
      ...EMPTY_FILTERS,
      status: ["completed"],
      time: ["never"],
      to: "2026-01-01",
    });
  });

  test("a library of 20,000 games filters and counts quickly @positive", () => {
    const big = Array.from({ length: 20_000 }, (_, i) => game(`Game ${i}`, { tags: [`G${i % 25}`], playedMinutes: i, progressStatus: i % 2 ? "plan" : "playing" }));
    const started = Date.now();
    const result = filterLibrary(big, { ...EMPTY_FILTERS, status: ["plan"] }, { collections: [], now: NOW });
    expect(result.matches).toHaveLength(10_000);
    expect(Date.now() - started).toBeLessThan(1500);
  });
});
