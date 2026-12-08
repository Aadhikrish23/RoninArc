// Pure scoring logic for recommendations -- no database or network access, so
// the same inputs always produce the same ranking (and it works offline).

export type ProgressStatus = "none" | "plan" | "playing" | "paused" | "completed" | "dropped";

export interface LibrarySignalGame {
  _id: string;
  title: string;
  igdbId?: number;
  tags: string[];
  /** Play styles ("souls-like"), stored on the game. */
  styles: string[];
  progressStatus: ProgressStatus;
  rating: number | null;
  playMinutes: number;
  communityRating?: number;
  criticScore?: number | null;
  imageURL?: string;
  /** Hours to finish, when known. */
  avgHours?: number;
  series?: string[];
  developers?: string[];
  /** "Playing", but left alone for a month. */
  stale?: boolean;
}

export interface DiscoverCandidate {
  id: number;
  name: string;
  imageURL?: string;
  rating?: number;
  released?: string | null;
  genres: string[];
  criticScore?: number | null;
  avgHours?: number;
  /** Play styles ("cozy", "co-op"), when known. */
  tags?: string[];
  /** The game database lists this as similar to the game asked about. */
  similar?: boolean;
  series?: string[];
  developers?: string[];
}

/** "short" keeps games under ~20h (or the user's own limit), "long" keeps games over ~25h; unknown lengths stay. */
export type LengthPreference = "short" | "long" | { maxHours: number };

export interface GenreAffinity {
  genre: string;
  affinity: number; // -1 (dislikes) .. 1 (loves)
}

export interface TasteProfile {
  genres: GenreAffinity[];
  signalCount: number;
}

export interface Recommendation {
  source: "library" | "igdb";
  gameId?: string;
  igdbId?: number;
  title: string;
  imageURL?: string;
  genres: string[];
  status?: ProgressStatus;
  released?: string | null;
  score: number; // 0..100
  reasons: string[];
}

const STATUS_WEIGHT: Record<ProgressStatus, number> = {
  completed: 0.5,
  playing: 0.4,
  paused: 0,
  plan: 0,
  none: 0,
  dropped: -0.7,
};

const OPEN_STATUSES: ProgressStatus[] = ["playing", "paused", "plan", "none"];

const norm = (s: string) => s.trim().toLowerCase();

/** How strongly a single game says something about the user's taste. */
function gameWeight(game: LibrarySignalGame): number {
  let weight = STATUS_WEIGHT[game.progressStatus] ?? 0;
  if (game.rating !== null && game.rating !== undefined) {
    weight += (game.rating - 5.5) / 4.5;
  }
  if (game.playMinutes > 0) {
    weight += Math.min(0.5, Math.log10(1 + game.playMinutes / 30) * 0.35);
  }
  return weight;
}

function isSignal(game: LibrarySignalGame): boolean {
  return (
    (game.rating !== null && game.rating !== undefined) ||
    ["completed", "playing", "dropped"].includes(game.progressStatus) ||
    game.playMinutes > 0
  );
}

export function buildTasteProfile(library: LibrarySignalGame[]): TasteProfile {
  const totals = new Map<string, { label: string; sum: number }>();
  let signalCount = 0;

  for (const game of library) {
    if (!isSignal(game)) continue;
    signalCount += 1;
    const weight = gameWeight(game);
    for (const tag of game.tags || []) {
      const key = norm(tag);
      const entry = totals.get(key) ?? { label: tag, sum: 0 };
      entry.sum += weight;
      totals.set(key, entry);
    }
  }

  const maxAbs = Math.max(0, ...Array.from(totals.values()).map((t) => Math.abs(t.sum)));
  const genres: GenreAffinity[] = Array.from(totals.values())
    .map((t) => ({ genre: t.label, affinity: maxAbs > 0 ? Math.round((t.sum / maxAbs) * 100) / 100 : 0 }))
    .sort((a, b) => b.affinity - a.affinity || a.genre.localeCompare(b.genre));

  return { genres, signalCount };
}

/** Genres the user clearly likes, strongest first. */
export function favouriteGenres(profile: TasteProfile, max = 3): string[] {
  return profile.genres.filter((g) => g.affinity > 0).slice(0, max).map((g) => g.genre);
}

/**
 * Turns a free-text hint ("something like Hades", "a platformer") into genres
 * to focus on: a library title contributes its tags, a genre name itself.
 */
export function focusGenres(query: string | undefined, library: LibrarySignalGame[], knownGenres: string[]): string[] {
  const q = norm(query || "");
  if (!q) return [];

  const focus = new Map<string, string>();
  for (const game of library) {
    if (game.title && q.includes(norm(game.title))) {
      for (const tag of game.tags || []) focus.set(norm(tag), tag);
    }
  }
  for (const genre of knownGenres) {
    const g = norm(genre);
    // "platformer" matches "platformers", "rpg" matches "rpgs".
    if (new RegExp(`\\b${g.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}s?\\b`).test(q)) focus.set(g, genre);
  }
  return Array.from(focus.values());
}

function tasteMatch(genres: string[], profile: TasteProfile): { score: number } {
  if (profile.signalCount === 0 || genres.length === 0) return { score: 0.5 };
  const byKey = new Map(profile.genres.map((g) => [norm(g.genre), g.affinity]));
  const sum = genres.reduce((total, genre) => total + (byKey.get(norm(genre)) ?? 0), 0);
  return { score: (sum / genres.length + 1) / 2 };
}

function quality(rating?: number, criticScore?: number | null): number {
  if (criticScore) return criticScore / 100;
  if (rating) return rating / 5;
  return 0.5;
}

/** Genres nearly every game has; sharing only these says little about how two games play. */
const BROAD_GENRES = new Set(["action", "adventure", "rpg", "indie", "casual"]);

/** Play styles specific enough to link two games. */
const LINK_STYLES: Record<string, string> = {
  "souls-like": "Souls-like",
  roguelite: "Roguelite",
  roguelike: "Roguelike",
  metroidvania: "Metroidvania",
  deckbuilding: "Deckbuilder",
  jrpg: "JRPG",
  farming: "Farming",
};

/**
 * The games the user really plays: the only grounds for suggesting something on its own.
 * Best-liked first.
 */
export function playedGames(library: LibrarySignalGame[]): LibrarySignalGame[] {
  return library
    .filter(
      (g) =>
        g.progressStatus !== "dropped" &&
        !(typeof g.rating === "number" && g.rating <= 5) &&
        (g.progressStatus === "playing" || g.progressStatus === "completed" || g.playMinutes >= 30 || (g.rating ?? 0) >= 7),
    )
    .sort((a, b) => gameWeight(b) - gameWeight(a) || a.title.localeCompare(b.title));
}

export interface Link {
  anchor: string;
  /** 3 same series, 2 same studio, 1 same play style. */
  strength: number;
  reason: string;
}

function sameTitleSeries(a: string, b: string): boolean {
  const x = seriesOf(a);
  const y = seriesOf(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  // "God of War Ragnarok" follows "God of War"; one shared word isn't a series.
  return short.split(" ").length >= 2 && long.startsWith(`${short} `);
}

/** How a game connects to one the user plays: same series, then same studio, then same style. */
export function linkFor(
  game: { title: string; series?: string[]; developers?: string[]; styles?: string[] },
  played: LibrarySignalGame[],
): Link | undefined {
  const shared = (a: string[] = [], b: string[] = []) => a.find((x) => b.some((y) => norm(x) === norm(y)));
  let best: Link | undefined;
  for (const anchor of played) {
    if (norm(anchor.title) === norm(game.title)) continue;
    const studio = shared(game.developers, anchor.developers);
    const style = Object.keys(LINK_STYLES).find((s) => game.styles?.includes(s) && anchor.styles?.includes(s));
    let link: Link | undefined;
    if (shared(game.series, anchor.series) || sameTitleSeries(game.title, anchor.title)) {
      link = { anchor: anchor.title, strength: 3, reason: `Same series as ${anchor.title}` };
    } else if (studio) {
      link = { anchor: anchor.title, strength: 2, reason: `From ${studio}, like ${anchor.title}` };
    } else if (style) {
      link = { anchor: anchor.title, strength: 1, reason: `${LINK_STYLES[style]}, like ${anchor.title}` };
    }
    if (link && (!best || link.strength > best.strength)) best = link;
  }
  return best;
}

/** "like Hades": rank and explain by the named game. */
export interface LikeGame {
  title: string;
  tags: string[];
}

function likeOverlap(genres: string[], like?: LikeGame): number {
  if (!like || like.tags.length === 0) return 0;
  const own = new Set(genres.map(norm));
  const shared = like.tags.filter((t) => own.has(norm(t))).length;
  return shared / new Set([...own, ...like.tags.map(norm)]).size;
}

function likeReason(genres: string[], like?: LikeGame): string | null {
  if (!like) return null;
  const own = new Set(genres.map(norm));
  const shared = like.tags.filter((t) => own.has(norm(t)) && !BROAD_GENRES.has(norm(t)));
  return shared.length > 0 ? `Shares ${shared.slice(0, 2).join(" and ")} with ${like.title}` : null;
}

/** Games with no ending (farming, sandbox, survival, MMOs...) have no real length: Stardew Valley isn't "about 13h". */
const OPEN_ENDED = /\b(sandbox|simulation|farming|life sim|survival|crafting|building|mmo|massively multiplayer|open world survival|city builder|management)\b/i;

/** Under a few hours the figure comes from very few players, so treat it as unknown. */
const knownHours = (hours?: number, tags: string[] = []) =>
  hours && hours >= 3 && !tags.some((t) => OPEN_ENDED.test(t)) ? hours : undefined;

/** "Shorter than Hades: ..." when there's something to compare with; otherwise just "Short: ...". */
function lengthReason(hours: number | undefined, tags: string[], length?: LengthPreference, like?: LikeGame): string | null {
  const h = knownHours(hours, tags);
  if (!h || !length) return null;
  if (length === "long") return h >= 25 ? `Long: about ${h}h to finish` : null;
  if (h > 15) return null;
  return like ? `Shorter than ${like.title}: about ${h}h to finish` : `Short: about ${h}h to finish`;
}

function fitsLength(hours: number | undefined, length?: LengthPreference, tags: string[] = []): boolean {
  const h = knownHours(hours, tags);
  if (!length || !h) return true;
  if (typeof length === "object") return h <= length.maxHours;
  return length === "short" ? h <= 20 : h >= 25;
}

function overlapsFocus(genres: string[], focus: string[]): boolean {
  if (focus.length === 0) return true;
  const wanted = new Set(focus.map(norm));
  return genres.some((g) => wanted.has(norm(g)));
}

function finalScore(taste: number, qual: number, boost: number, personalized: boolean): number {
  const raw = personalized ? 0.65 * taste + 0.3 * qual + boost : 0.85 * qual + boost;
  return Math.max(0, Math.min(100, Math.round(raw * 100)));
}

/** "Platformer, as you asked": why a pick answers a request. */
const askedReason = (genres: string[], focus: string[]) => {
  const hit = genres.find((g) => focus.some((f) => norm(f) === norm(g)));
  return hit ? `${hit}, as you asked` : null;
};

export function rankBacklog(
  library: LibrarySignalGame[],
  profile: TasteProfile,
  options: {
    limit: number;
    focus?: string[];
    length?: LengthPreference;
    like?: LikeGame;
    session?: boolean;
    /** The user asked for something in particular, so matching that is reason enough. */
    hinted?: boolean;
    /** From the whole library, even when `library` is a filtered part of it. */
    played?: LibrarySignalGame[];
  },
): Recommendation[] {
  const personalized = profile.signalCount > 0;
  const focus = options.focus ?? [];
  const played = options.played ?? playedGames(library);

  return library
    .filter((g) => !options.like || norm(g.title) !== norm(options.like.title))
    .filter(
      (g) =>
        OPEN_STATUSES.includes(g.progressStatus) &&
        // A rated game is a verdict -- unless you're still playing it.
        (g.progressStatus === "playing" || g.rating === null || g.rating === undefined) &&
        overlapsFocus(g.tags || [], focus) &&
        fitsLength(g.avgHours, options.length, g.tags || []),
    )
    .map((game) => {
      const match = tasteMatch(game.tags || [], profile);
      const link = linkFor(game, played);
      const status =
        game.progressStatus === "playing"
          ? game.stale
            ? "You started it and haven't been back for a month"
            : "You're in the middle of it"
          : game.progressStatus === "paused"
            ? "On pause, whenever you want to go back"
            : game.progressStatus === "plan"
              ? "You marked it Plan to Play"
              : null;
      // Paused games get no push: "taking a break" means not right now.
      const boost =
        (game.progressStatus === "playing" ? (options.session ? 0.8 : game.stale ? 0.15 : 0.5) : game.progressStatus === "plan" ? 0.05 : 0) +
        (link ? link.strength * 0.1 : 0) +
        likeOverlap(game.tags || [], options.like) * 0.4;
      const reasons = [
        status,
        likeReason(game.tags || [], options.like),
        link?.reason,
        lengthReason(game.avgHours, game.tags || [], options.length, options.like),
        askedReason(game.tags || [], focus),
      ].filter((r): r is string => !!r);
      // A game with no status (a free claim, a fresh import) needs a real connection to show up.
      if (reasons.length === 0 && options.hinted) reasons.push("Fits what you asked for");

      return {
        source: "library" as const,
        gameId: game._id,
        igdbId: game.igdbId,
        title: game.title,
        imageURL: game.imageURL,
        genres: game.tags || [],
        status: game.progressStatus,
        score: finalScore(match.score, quality(game.communityRating, game.criticScore), boost, personalized),
        reasons,
      };
    })
    .filter((rec) => rec.reasons.length > 0)
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
    // The same game imported twice (two store entries) is still one suggestion.
    .filter((rec, index, all) => all.findIndex((other) => norm(other.title) === norm(rec.title)) === index)
    .slice(0, options.limit);
}

/** "Grand Theft Auto V" and "Grand Theft Auto: San Andreas" are both the series "grand theft auto". */
function seriesOf(title: string): string {
  return title
    .split(/[:\-–—]/)[0]
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\b(\d+|[ivx]+)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function rankDiscover(
  candidates: DiscoverCandidate[],
  library: LibrarySignalGame[],
  profile: TasteProfile,
  options: {
    limit: number;
    dismissed: Set<number>;
    focus?: string[];
    length?: LengthPreference;
    like?: LikeGame;
    tagLabel?: string;
    /** The style reason for this candidate, if it really has the style (else no style reason). */
    tagLabelFor?: (candidate: DiscoverCandidate) => string | undefined;
    /** Nothing was asked for: only games connected to one the user plays. */
    linkedOnly?: boolean;
  },
): Recommendation[] {
  const played = playedGames(library);
  const personalized = profile.signalCount > 0;
  const ownedIds = new Set(library.map((g) => g.igdbId).filter((id): id is number => typeof id === "number"));
  const ownedTitles = new Set(library.map((g) => norm(g.title)));
  const focus = options.focus ?? [];
  const seen = new Set<number>();

  // A dropped game's series isn't suggested either (no GTA: San Andreas right after dropping GTA V).
  const droppedSeries = library
    .filter((g) => g.progressStatus === "dropped")
    .map((g) => seriesOf(g.title))
    .filter((s) => s.split(" ").length >= 2);
  const eligible = candidates.filter((c) => {
    if (seen.has(c.id)) return false;
    seen.add(c.id);
    if (droppedSeries.some((s) => seriesOf(c.name).startsWith(s))) return false;
    return (
      !ownedIds.has(c.id) &&
      !ownedTitles.has(norm(c.name)) &&
      !options.dismissed.has(c.id) &&
      (c.similar || overlapsFocus(c.genres, focus)) &&
      fitsLength(c.avgHours, options.length, c.genres)
    );
  });
  // With a length limit, games whose length is known to fit come first; unknown lengths only fill gaps.
  const known = options.length ? eligible.filter((c) => knownHours(c.avgHours, c.genres)) : eligible;
  const pool = known.length >= options.limit ? known : eligible;

  const ranked = pool
    .map((c) => {
      const match = tasteMatch(c.genres, profile);
      const link = linkFor({ title: c.name, series: c.series, developers: c.developers, styles: c.tags }, played);
      const reasons = [
        c.similar && options.like ? `Similar to ${options.like.title}` : likeReason(c.genres, options.like),
        link?.reason,
        lengthReason(c.avgHours, c.genres, options.length, options.like),
        options.tagLabelFor ? options.tagLabelFor(c) ?? null : options.tagLabel ?? null,
        askedReason(c.genres, focus),
      ].filter((r): r is string => !!r);
      if (reasons.length === 0 && !options.linkedOnly) reasons.push("Fits what you asked for");
      const boost = likeOverlap(c.genres, options.like) * 0.4 + (c.similar ? 0.25 : 0) + (link ? link.strength * 0.2 : 0);

      return {
        link,
        rec: {
          source: "igdb" as const,
          igdbId: c.id,
          title: c.name,
          imageURL: c.imageURL,
          genres: c.genres,
          released: c.released,
          score: finalScore(match.score, quality(c.rating, c.criticScore), boost, personalized),
          reasons,
        },
      };
    })
    .filter((p) => !options.linkedOnly || !!p.link)
    .sort(
      (a, b) =>
        (options.linkedOnly ? b.link!.strength - a.link!.strength : 0) || b.rec.score - a.rec.score || a.rec.title.localeCompare(b.rec.title),
    );

  const unique = onePerSeries();
  const perAnchor = new Map<string, number>();
  const picks = ranked.filter((p) => unique(p.rec));
  if (!options.linkedOnly) return picks.map((p) => p.rec).slice(0, options.limit);
  // One favourite shouldn't lead with a long run of its own links, but they still fill empty places.
  const first: typeof picks = [];
  const later: typeof picks = [];
  for (const pick of picks) {
    const used = perAnchor.get(pick.link!.anchor) ?? 0;
    perAnchor.set(pick.link!.anchor, used + 1);
    (used < 3 ? first : later).push(pick);
  }
  return [...first, ...later].map((p) => p.rec).slice(0, options.limit);
}

/** One pick per series: "Darksiders" and "Darksiders Warmastered Edition" aren't two suggestions. */
function onePerSeries() {
  const taken: string[] = [];
  return (rec: { title: string }) => {
    const series = seriesOf(rec.title);
    // Same series when one name contains the other as whole words ("Tomb Raider" / "Rise of the Tomb Raider").
    const within = (a: string, b: string) => ` ${a} `.includes(` ${b} `);
    if (series && taken.some((t) => within(series, t) || within(t, series))) return false;
    taken.push(series);
    return true;
  };
}
