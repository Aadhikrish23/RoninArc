import { Types } from "mongoose";
import { db } from "../../../../../db/client";
import { findGameRow, insertGames, updateGameRow, withMongoId, type GameInsert } from "../../../../library/gameStore";
import libraryServices from "../../../../library/libraryServices";
import Review from "../../../../review/Reviewmodel";
import Note from "../../../../notes/Notemodel";
import CollectionModel from "../../../../collection/CollectionModel";
import Activity from "../../../../activity/ActivityModel";
import { clearNotInterested } from "../../../../recommendation/RecommendationFeedback";
import reviewToolService from "../services/ReviewToolService";
import { IntentPlan } from "../../../intent/IntentPlan";
import { IntentType } from "../intent/IntentType";
import { IntentTargetType } from "../../../intent/IntentTargetType";
import { READ_ONLY, sameGame } from "../conversation/TargetGrounding";

/**
 * The assistant's last change, so "undo" and "no, I said the witcher" can put things back.
 * Covers what a chat message changes on a game: status, rating/review, notes added, and
 * games added, and what's in each collection (adds, removals, new collections).
 */

interface GameBefore {
  gameId: string;
  title: string;
  status: string;
  review: { rating: number; reviewText: string } | null;
}

export interface LastChange {
  at: Date;
  games: GameBefore[];
  /** Titles the plan was adding (not owned before). */
  adding: string[];
  /** Games the plan removed, kept whole so "undo" / "add it back" can restore them. */
  removed?: RemovedGame[];
  /** Every collection as it was, when the change moved games between collections or made one. */
  collections?: CollectionBefore[];
  /** Something undo can't restore happened after this change (a rename, an offer that ran). */
  untrackedAfter?: boolean;
}

interface CollectionBefore {
  id: string;
  name: string;
  gameIds: string[];
}

interface RemovedGame {
  game: Record<string, unknown>;
  review: { rating: number; reviewText: string } | null;
  notes: string[];
  collectionIds: string[];
}

const CHANGES = new Set<string>([
  IntentType.SetStatus, IntentType.CompleteGame, IntentType.RateGame, IntentType.ReviewGame,
  IntentType.DeleteReview, IntentType.AddNote, IntentType.AddGame, IntentType.RemoveGame,
  IntentType.OrganizeCollection, IntentType.CreateCollection,
]);
const COLLECTION_CHANGES = new Set<string>([IntentType.OrganizeCollection, IntentType.CreateCollection]);
/** How long "undo" reaches back. */
const UNDO_WINDOW_MS = 30 * 60 * 1000;

const lastChanges = new Map<string, LastChange>();

const STATUS_WORDS: Record<string, string> = {
  plan: "Plan to Play", playing: "Playing", paused: "Paused", completed: "Completed", dropped: "Dropped", none: "No Status",
};

/** What the plan is about to change, captured before it runs. Undefined when it changes nothing undoable. */
export async function snapshotBefore(userId: string, plan: IntentPlan): Promise<LastChange | undefined> {
  const intents = plan.intents.filter((i) => CHANGES.has(i.type));
  if (intents.length === 0) return undefined;
  const owned = (await db().game.findMany({ where: { userId }, select: { title: true } })).map((g) => g.title);
  const names = intents.flatMap((i) => (i.targets ?? []).filter((t) => t.type === IntentTargetType.Game || t.type === IntentTargetType.Library).map((t) => t.name));
  const ownedTitles = [...new Set(names.map((n) => owned.find((t) => sameGame(n, t))).filter((t): t is string => !!t))];
  const adding = intents
    .filter((i) => i.type === IntentType.AddGame)
    .map((i) => i.targets?.[0]?.name ?? "")
    .filter((n) => n && !owned.some((t) => sameGame(n, t)));

  const uid = new Types.ObjectId(userId);
  const games = (await db().game.findMany({ where: { userId, title: { in: ownedTitles } }, select: { id: true, title: true, progressStatus: true } })).map(withMongoId);
  const reviews = (await Review.find({ userId: uid, gameId: { $in: games.map((g) => g._id) } }).lean()) as any[];

  // A removal deletes the game with its review, notes and collection places: keep a copy.
  const removing = new Set(
    intents
      .filter((i) => i.type === IntentType.RemoveGame)
      .flatMap((i) => (i.targets ?? []).map((t) => owned.find((o) => sameGame(t.name, o))))
      .filter((t): t is string => !!t),
  );
  const removed: RemovedGame[] = [];
  for (const title of removing) {
    const found = await db().game.findFirst({ where: { userId, title }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    if (!found) continue;
    const game = withMongoId(found);
    const review = reviews.find((r) => String(r.gameId) === String(game._id)) ?? ((await Review.findOne({ userId: uid, gameId: game._id }).lean()) as any);
    const notes = ((await Note.find({ userId: uid, gameId: game._id }).sort({ createdAt: 1 }).lean()) as any[]).map((n) => n.content as string);
    const collections = (await CollectionModel.find({ userId: uid, gameIds: game._id }).select("_id").lean()) as any[];
    removed.push({
      game,
      review: review ? { rating: review.rating, reviewText: review.reviewText ?? "" } : null,
      notes,
      collectionIds: collections.map((c) => String(c._id)),
    });
  }

  // Collections are few and small: keep them all, so undo can put each back exactly.
  const collections = intents.some((i) => COLLECTION_CHANGES.has(i.type))
    ? ((await CollectionModel.find({ userId: uid }).select("_id name gameIds").lean()) as any[]).map((c) => ({
        id: String(c._id),
        name: c.name as string,
        gameIds: (c.gameIds ?? []).map(String),
      }))
    : undefined;

  return {
    at: new Date(),
    adding,
    removed,
    collections,
    games: games.map((g) => {
      const review = reviews.find((r) => String(r.gameId) === String(g._id));
      return {
        gameId: String(g._id),
        title: g.title,
        status: g.progressStatus || "none",
        review: review ? { rating: review.rating, reviewText: review.reviewText ?? "" } : null,
      };
    }),
  };
}

/**
 * Earlier changes, newest first, so "undo the gta thing" still finds GTA after a note and a
 * rating came later (the playtester was told "nothing I can undo" two messages after dropping it).
 */
const olderChanges = new Map<string, LastChange[]>();
const HISTORY = 10;

export function rememberChange(userId: string, change: LastChange) {
  const previous = lastChanges.get(userId);
  if (previous) olderChanges.set(userId, [previous, ...(olderChanges.get(userId) ?? [])].slice(0, HISTORY));
  lastChanges.set(userId, change);
}

const touches = (change: LastChange, pick: (title: string) => boolean) =>
  change.games.some((g) => pick(g.title)) || change.adding.some((t) => pick(t)) || (change.removed ?? []).some((r) => pick(String(r.game.title)));

/** A change undo can't put back (collection moves, renames): "undo" must not reach past it. */
/**
 * Something undo can't put back just happened. The earlier change stays undoable by name
 * ("undo the gta thing" after a rename), but a plain "undo that" no longer reaches past it:
 * the player would expect it to undo the newer thing.
 */
export function forgetChange(userId: string) {
  const change = lastChanges.get(userId);
  if (change) lastChanges.set(userId, { ...change, untrackedAfter: true });
}

/** Does the plan change anything undo can't restore? */
export function hasUntrackedChanges(plan: IntentPlan): boolean {
  return plan.intents.some((i) => !CHANGES.has(i.type) && !READ_ONLY.has(i.type) && i.type !== IntentType.AskQuestion && i.type !== IntentType.Help);
}

/** The last undoable change, unless something untracked came after it (corrections and plain undo). */
export function lastChange(userId: string): LastChange | undefined {
  const change = recentChange(userId);
  return change && !change.untrackedAfter ? change : undefined;
}

/** Games an earlier change touched when a plain "undo" can't reach it (something untracked came after). */
export function changeBehindUntracked(userId: string): string[] {
  const change = recentChange(userId);
  if (!change?.untrackedAfter) return [];
  return [...change.games.map((g) => g.title), ...change.adding, ...(change.removed ?? []).map((r) => String(r.game.title))];
}

function recentChange(userId: string): LastChange | undefined {
  const change = lastChanges.get(userId);
  return change && Date.now() - change.at.getTime() < UNDO_WINDOW_MS ? change : undefined;
}

/** Did this change actually alter the picked game (added, removed, or its status, rating or notes now differ)? */
async function changedGame(userId: string, change: LastChange, pick: (title: string) => boolean): Promise<boolean> {
  if (change.adding.some(pick) || (change.removed ?? []).some((r) => pick(String(r.game.title)))) return true;
  const uid = new Types.ObjectId(userId);
  for (const before of change.games.filter((g) => pick(g.title))) {
    const game = await findGameRow(userId, before.gameId);
    if (game && (game.progressStatus || "none") !== before.status) return true;
    const review = (await Review.findOne({ userId: uid, gameId: before.gameId }).lean()) as any;
    if (!!review !== !!before.review || (review && before.review && review.rating !== before.review.rating)) return true;
    if (await Note.exists({ userId: uid, gameId: before.gameId, createdAt: { $gte: change.at } })) return true;
  }
  return false;
}

/** Puts back what the last change touched. Returns a description of what was undone. */
export async function undoLastChange(userId: string, only?: string): Promise<string | undefined> {
  // "undo the cod one": just that game; the rest of the change stays (and stays undoable).
  const pick = (title: string) => !only || sameGame(only, title) || sameGame(title, only);
  // Naming the game reaches past later changes (and a later rename) to the one that touched it;
  // a plain "undo" is only ever the latest change.
  const latest = only ? recentChange(userId) : lastChange(userId);
  const older = (olderChanges.get(userId) ?? []).filter((c) => Date.now() - c.at.getTime() < UNDO_WINDOW_MS);
  let change = latest;
  if (only) {
    // "undo the minecraft change" after Minecraft was also put in a collection: that later change
    // didn't alter Minecraft itself, so keep looking back for the one that did.
    const candidates = [latest, ...older].filter((c): c is LastChange => !!c && touches(c, pick));
    change = undefined;
    for (const c of candidates) {
      if (await changedGame(userId, c, pick)) {
        change = c;
        break;
      }
    }
    change ??= candidates[0];
  }
  if (!change) return undefined;
  const isLatest = change === latest;
  const games = change.games.filter((g) => pick(g.title));
  const adding = change.adding.filter((t) => pick(t));
  const removedPicked = (change.removed ?? []).filter((r) => pick(String(r.game.title)));
  // Collections go back on a plain "undo" only; "undo the hades one" is about that game.
  const collectionsBefore = only ? undefined : change.collections;
  if (only && games.length === 0 && adding.length === 0 && removedPicked.length === 0) return undefined;
  const keptGames = change.games.filter((g) => !games.includes(g));
  const keptAdding = change.adding.filter((t) => !adding.includes(t));
  const rest = keptGames.length > 0 || keptAdding.length > 0
    ? { ...change, games: keptGames, adding: keptAdding, collections: collectionsBefore ? undefined : change.collections }
    : undefined;
  if (isLatest) {
    if (rest) lastChanges.set(userId, rest);
    else lastChanges.delete(userId);
  } else {
    olderChanges.set(userId, (olderChanges.get(userId) ?? []).flatMap((c) => (c === change ? (rest ? [rest] : []) : [c])));
  }
  const uid = new Types.ObjectId(userId);
  const done: string[] = [];

  for (const before of games) {
    const game = await findGameRow(userId, before.gameId);
    if (!game) continue;
    const parts: string[] = [];
    if ((game.progressStatus || "none") !== before.status) {
      // Put the status back as if it never changed: no new "marked as" entry, and the entries the
      // undone change made go too (the dashboard dates "planned" games by them).
      await updateGameRow(userId, before.gameId, { progressStatus: before.status });
      await Activity.deleteMany({ userId: uid, gameId: before.gameId, type: "STATUS_CHANGED", createdAt: { $gte: change.at } });
      parts.push(`status back to ${STATUS_WORDS[before.status] ?? before.status}`);
    }
    const review = (await Review.findOne({ userId: uid, gameId: before.gameId }).lean()) as any;
    const sameReview = review && before.review && review.rating === before.review.rating && (review.reviewText ?? "") === before.review.reviewText;
    if (!before.review && review) {
      await reviewToolService.deleteReview(userId, before.gameId);
      parts.push("rating removed");
    } else if (before.review && !sameReview) {
      await reviewToolService.upsertReview(userId, before.gameId, before.review.rating, before.review.reviewText);
      parts.push(`rating back to ${before.review.rating}/10`);
    }
    const notes = await Note.deleteMany({ userId: uid, gameId: before.gameId, createdAt: { $gte: change.at } });
    if (notes.deletedCount) parts.push(notes.deletedCount === 1 ? "new note removed" : "new notes removed");
    if (parts.length > 0) done.push(`${before.title}: ${parts.join(", ")}`);
  }

  for (const title of adding) {
    const added = (await db().game.findMany({ where: { userId, createdAt: { gte: change.at } }, select: { id: true, title: true, rawgId: true, igdbId: true } })).map(withMongoId);
    const game = added.find((g) => sameGame(title, g.title) || sameGame(g.title, title));
    if (!game) continue;
    await libraryServices.deleteGame(userId, game.id);
    // Undoing an add isn't "not interested".
    await clearNotInterested(uid, { rawgId: game.rawgId, igdbId: game.igdbId });
    done.push(`${game.title}: removed from your library again`);
  }

  for (const gone of change.removed ?? []) {
    if (only && !pick(String(gone.game.title))) continue;
    const { id: _id, _id: _legacyId, userId: _owner, workspaceId: _workspace, updatedAt, changedAt, appliedAt, syncedUpdatedAt, ...fields } = gone.game as any;
    // Keeps its original createdAt, so it doesn't jump to the front of "Recently Added".
    const [backId] = await insertGames(userId, [fields as GameInsert]);
    const back = (await findGameRow(userId, backId))!;
    // The removal didn't stick, so the activity feed shouldn't say it happened.
    await Activity.deleteMany({ userId: uid, type: "GAME_REMOVED", message: `Removed ${back.title} from library`, createdAt: { $gte: change.at } });
    // Removing marked it "not interested"; it's back, so that goes.
    await clearNotInterested(uid, { rawgId: back.rawgId, igdbId: back.igdbId });
    if (gone.review) await reviewToolService.upsertReview(userId, back.id, gone.review.rating, gone.review.reviewText);
    for (const content of gone.notes) await Note.create({ userId: uid, gameId: back.id, content });
    if (gone.collectionIds.length) {
      await CollectionModel.updateMany({ _id: { $in: gone.collectionIds }, userId: uid }, { $addToSet: { gameIds: back.id } });
    }
    done.push(`${back.title}: back in your library${gone.review || gone.notes.length ? " with its review and notes" : ""}`);
  }

  if (collectionsBefore) {
    const now = (await CollectionModel.find({ userId: uid }).select("_id name gameIds createdAt").lean()) as any[];
    for (const c of now) {
      const before = collectionsBefore.find((b) => b.id === String(c._id));
      if (!before) {
        // Made by the undone change.
        if (c.createdAt >= change.at) {
          await CollectionModel.deleteOne({ _id: c._id, userId: uid });
          done.push(`The "${c.name}" collection is gone again`);
        }
        continue;
      }
      const ids = (c.gameIds ?? []).map(String);
      const same = ids.length === before.gameIds.length && ids.every((id: string) => before.gameIds.includes(id));
      if (same) continue;
      // Games deleted from the library since then can't go back into a collection.
      const stillOwned = (await db().game.findMany({ where: { userId, id: { in: before.gameIds } }, select: { id: true } })).map((g) => g.id);
      await CollectionModel.updateOne({ _id: c._id, userId: uid }, { $set: { gameIds: stillOwned } });
      done.push(`"${c.name}" collection back to how it was`);
    }
  }

  return done.length > 0 ? `I've undone that. ${done.join(". ")}.` : "There was nothing left to undo.";
}

/** For corrections: did the last change touch this game? */
export function lastChangeTouched(userId: string, title: string): boolean {
  const change = lastChange(userId);
  return !!change && (change.games.some((g) => sameGame(title, g.title)) || change.adding.some((t) => sameGame(title, t)));
}
