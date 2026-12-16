import axios, { type AxiosInstance } from "axios";
import AppError from "../../shared/errors/AppError";
import { cloudApiUrl, isCloud } from "../../shared/runtimeMode";
import { moduleLogger } from "../../shared/logging/logger";
import { db } from "../../db/client";
import { isId } from "../../db/ids";
import { TX_OPTIONS } from "../../db/tombstones";
import { createPersonalWorkspace, workspaceIdFor } from "../../db/workspace";
import { displayNameOf, findUserByEmail, findUserById, findUserByUsername, moveAccountId, type UserRow } from "../auth/userStore";
import { SYNCED, changedAt, rowsOf, syncedByName, type SyncedCollection } from "./syncCollections";
import { naturalFilters } from "./syncKeys";
import { fromWire, minimize, rowColumns, toWire } from "./syncWire";
import * as store from "./syncStore";
import { SERVER_TIME_HEADER, offsetFromServerTime } from "./syncClock";
import { pcNow } from "../../shared/clock";
import { isDeepStrictEqual } from "node:util";
import { noteRemoteChange } from "./remoteChanges";

const log = moduleLogger("sync");

// The cloud does several queries per pushed document, so a request of a thousand took longer than the PC waited (every round timed out
// while the cloud had applied the push, nothing was marked synced, and the pull never ran). A hundred finish in a few seconds even on a
// free-plan cloud; a round sends up to MAX_PUSH_BATCHES of them, so a first sync of a few thousand documents is still one round.
const PUSH_BATCH = 100;
const MAX_PUSH_BATCHES = 100; // 10,000 documents a round
const SYNC_EVERY_MS = 60_000;
const AFTER_CHANGE_MS = 4_000;
const HTTP_TIMEOUT_MS = 20_000;
const CLOUD_WAKE_TIMEOUT_MS = 90_000;
const ROUND_CALL_TIMEOUT_MS = 30_000;
// The window gaining focus asks for a round, so what was changed on the phone is there when the person looks. Never more often than this.
const FOCUS_SYNC_MIN_GAP_MS = 15_000;

/* ------------------------------------------------------------------ */
/* Talking to the cloud                                                 */
/* ------------------------------------------------------------------ */

function http(timeout = HTTP_TIMEOUT_MS): AxiosInstance {
  const base = cloudApiUrl();
  if (!base) throw new AppError("RoninArc Cloud isn't set up in this build.", 503);
  return axios.create({ baseURL: base, timeout });
}

/** A cloud error, in words for the person at the PC. */
function cloudError(error: any, fallback: string): AppError {
  if (error instanceof AppError) return error;
  const status = error?.response?.status;
  const body = error?.response?.data;
  const message = typeof body?.error === "string" ? body.error : body?.message || body?.error?.message;
  if (!status) return new AppError("Couldn't reach RoninArc Cloud. Check your internet connection and try again.", 503);
  return new AppError(message || fallback, status >= 500 ? 502 : status);
}

/** A cloud call with this PC's session, refreshing it once when it has expired. */
async function withCloud<T>(link: { id: string; accessToken: string; refreshToken: string }, call: (api: AxiosInstance) => Promise<T>, timeout = HTTP_TIMEOUT_MS): Promise<T> {
  const api = http(timeout);
  api.defaults.headers.common.Authorization = `Bearer ${link.accessToken}`;
  try {
    return await call(api);
  } catch (error: any) {
    if (error?.response?.status !== 401) throw error;
    try {
      const { data } = await http().post("/auth/refresh", { refreshToken: link.refreshToken });
      link.accessToken = data.accessToken ?? data.Data?.accessToken;
      link.refreshToken = data.refreshToken ?? data.Data?.refreshToken;
      await store.updateLink(link.id, { accessToken: link.accessToken, refreshToken: link.refreshToken });
    } catch (refreshError: any) {
      if (refreshError?.response?.status === 401 || refreshError?.response?.status === 404) {
        await store.updateLink(link.id, { needsSignIn: true, lastError: "Sign in to RoninArc Cloud again to keep syncing." });
        throw new AppError("Sign in to RoninArc Cloud again to keep syncing.", 401);
      }
      throw refreshError;
    }
    api.defaults.headers.common.Authorization = `Bearer ${link.accessToken}`;
    return call(api);
  }
}

const tokensFrom = (data: any) => ({
  accessToken: data?.accessToken ?? data?.Data?.accessToken,
  refreshToken: data?.refreshToken ?? data?.Data?.refreshToken,
});

/* ------------------------------------------------------------------ */
/* Applying the cloud's changes here                                    */
/* ------------------------------------------------------------------ */

/** Not on the cloud yet at its current version: never synced, or edited since. */
const isDirty = (row: any) => !row?.syncedUpdatedAt || +new Date(row.syncedUpdatedAt) !== +new Date(row.updatedAt);

/** What `tx` can do: a client or the transaction client of `db().$transaction(async (tx) => ...)`. */
type Runner = Pick<ReturnType<typeof db>, "$executeRawUnsafe">;

const snake = (field: string) => field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** Points everything here that referenced `from` at `to` (an id merged away in the cloud). A rewrite is not an edit: updatedAt stays. */
async function rewriteLocalRefs(tx: Runner, collName: string, from: string, to: string) {
  for (const c of SYNCED) {
    for (const ref of c.refs ?? []) {
      if (ref.coll !== collName) continue;
      const column = snake(ref.field);
      if (ref.array) {
        // Replaced in place; the same game twice in a list after the merge: keep the first.
        await tx.$executeRawUnsafe(
          `UPDATE roninarc.${c.table} SET ${column} = array(
             SELECT x FROM (SELECT x, min(n) AS first FROM unnest(array_replace(${column}, $1::text, $2::text)) WITH ORDINALITY AS t(x, n) GROUP BY x) s ORDER BY first)
           WHERE $1::text = ANY(${column})`,
          from,
          to,
        );
      } else {
        await tx.$executeRawUnsafe(`UPDATE roninarc.${c.table} SET ${column} = $2 WHERE ${column} = $1`, from, to);
      }
    }
  }
}

/** The row of this user, under another id, that is "the same thing" as `next` (by natural key), if any. */
async function findTwin(coll: SyncedCollection, next: Record<string, any>, hasLocal: boolean): Promise<any | null> {
  if (!coll.naturalKeys) return null;
  // A change that renames/re-keys an existing row can only clash where the key is unique.
  if (hasLocal && !coll.uniqueKeys) return null;
  for (const filter of naturalFilters(coll, next)) {
    const twin = await rowsOf(coll).findFirst({ where: { userId: next.userId, id: { not: next.id }, ...filter } });
    // Without a unique index two rows of one key are legitimate (two games of one igdbId), unless the twin was made here
    // and not pushed yet: that one is the same thing added on two devices.
    if (twin && (coll.uniqueKeys || isDirty(twin))) return twin;
  }
  return null;
}

/**
 * How far the cloud's clock is ahead of this PC's (milliseconds, negative when behind), as last measured per account. This PC stamps its
 * edits with its own clock, the cloud stamps its documents with its own: to tell which of two edits of one document is later, this PC's
 * time is moved by this much first. Zero until the cloud has answered once (what this PC did before it measured).
 */
const clockOffsets = new Map<string, number>();
const clockOffsetOf = (userId: string) => clockOffsets.get(String(userId)) ?? 0;
/** Forgets what was measured for an account (it stopped syncing: a new link measures afresh). */
export const forgetClockOffset = (userId: string) => void clockOffsets.delete(String(userId));

/** Learns the offset from one cloud answer: `serverTime` is the cloud's clock when it answered, `sentAt`/`receivedAt` bracket the call here. */
function learnClockOffset(userId: string, serverTime: unknown, sentAt: Date, receivedAt: Date) {
  const offset = offsetFromServerTime(serverTime, sentAt, receivedAt);
  if (offset !== undefined) clockOffsets.set(String(userId), offset);
}

/**
 * Whether the cloud's version of a document says something other than this PC's copy (what the screens show), as opposed to the cloud
 * sending back what this PC pushed a moment ago. Times and sync bookkeeping do not count; an unset field is the same as a missing one.
 */
function differs(coll: SyncedCollection, local: Record<string, any>, next: Record<string, any>): boolean {
  // The wire leaves empty objects out (`artwork.sources: {}`), so a copy that came back through it is compared without them.
  const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null) || isDeepStrictEqual(minimize(a ?? null), minimize(b ?? null));
  for (const [name, spec] of Object.entries(coll.fields)) {
    if (coll.localOnly?.includes(name)) continue;
    const mine = local[name];
    const theirs = next[name] === undefined ? spec.def : next[name];
    if (!same(mine, theirs)) return true;
  }
  return false;
}

/** One document from the cloud. A newer edit made here wins and goes up on the next push. `clockOffset`: cloud clock minus this PC's. */
async function applyRemote(coll: SyncedCollection, wire: any, clockOffset = 0) {
  // When an edit made here happened, in the cloud's clock.
  const madeHere = (row: { updatedAt: Date | string }) => +new Date(row.updatedAt) + clockOffset;
  const remote = fromWire(coll, wire);
  if (!remote.id || !remote.userId) return;
  const effective = changedAt(remote);
  const rows = rowsOf(coll);
  const local: any = await rows.findUnique({ where: { id: remote.id } });
  if (local && isDirty(local) && madeHere(local) > +effective) return;
  // Deleted here and the cloud hasn't heard yet (it happened after this round's push): the copy
  // coming down is the old one. The delete goes up next round.
  if (!local && (await db().tombstone.findFirst({ where: { coll: coll.name, docId: remote.id, pushed: false, deletedAt: { gte: new Date(+effective - clockOffset) } }, select: { id: true } }))) return;

  const next: any = { ...remote, createdAt: remote.createdAt ?? effective, updatedAt: effective, syncedUpdatedAt: effective, changedAt: null, appliedAt: null };
  // Fields that belong to this PC (the game's location) are never taken from the cloud.
  for (const f of coll.localOnly ?? []) if (local && local[f] !== undefined) next[f] = local[f];
  const workspaceId = await workspaceIdFor(remote.userId);
  const save = (client: any, row: any) => {
    const data = rowColumns(coll, row, { userId: row.userId, workspaceId });
    if (!data) {
      log.warn({ coll: coll.name }, "sync: skipped a document from the cloud that lacks a required field");
      return undefined;
    }
    return client[coll.model].upsert({ where: { id: row.id }, create: { id: row.id, ...data }, update: data });
  };

  // The same thing exists here under another id (made here offline, not pushed yet).
  const twin = await findTwin(coll, next, !!local);
  if (!twin) {
    await save(db(), next);
    if (!local || differs(coll, local, next)) noteRemoteChange(remote.userId);
    return;
  }
  if (isDirty(twin) && madeHere(twin) > +effective) return; // the push will merge it
  const merged: any = coll.merge ? coll.merge(next, twin) : { ...next };
  for (const f of coll.localOnly ?? []) if (merged[f] === undefined && twin[f] !== undefined) merged[f] = twin[f];
  // One transaction (nothing in it waits on the network): the twin is never gone without the merged copy being there.
  await db().$transaction(async (tx) => {
    // Plain SQL: no tombstone, so this delete isn't pushed back.
    await tx.$executeRawUnsafe(`DELETE FROM roninarc.${coll.table} WHERE id = $1`, twin.id);
    await rewriteLocalRefs(tx, coll.name, twin.id, next.id);
    await save(tx, merged);
  }, TX_OPTIONS);
  noteRemoteChange(remote.userId);
}

async function applyRemoteDelete(del: { coll: string; id: string; deletedAt: string }, clockOffset = 0) {
  const coll = syncedByName.get(del.coll);
  if (!coll || !isId(del.id)) return;
  const local: any = await rowsOf(coll).findUnique({ where: { id: del.id } });
  if (!local) return;
  if (isDirty(local) && +new Date(local.updatedAt) + clockOffset > +new Date(del.deletedAt)) return; // edited here after: keep it
  // Plain SQL: no tombstone, so this delete isn't pushed back.
  await db().$executeRawUnsafe(`DELETE FROM roninarc.${coll.table} WHERE id = $1`, del.id);
  noteRemoteChange(local.userId);
}

/**
 * The cloud account's name, email and password hash, so this PC signs in offline with the cloud password.
 * `askedAt` is when the pull that brought it was asked for: an account edit made here since then (the person changed their
 * name while the answer was on its way) is newer than this copy, and the next round brings the cloud's own.
 */
async function applyProfile(user: any, askedAt?: Date) {
  if (!user?.id || !isId(user.id)) return;
  if (askedAt) {
    const mine = await db().user.findUnique({ where: { id: user.id }, select: { updatedAt: true } });
    if (mine && mine.updatedAt > askedAt) return;
  }
  const set: { passwordHash: string; email: string | null; displayName?: string; username?: string } = { passwordHash: user.passwordHash, email: user.email ?? null };
  if (user.displayName) set.displayName = user.displayName;
  if (user.username) {
    const taken = await findUserByUsername(String(user.username));
    if (!taken || taken.id === user.id) set.username = String(user.username).toLowerCase();
  }
  await db().user.updateMany({ where: { id: user.id }, data: set });
  if (user.phoneLinkedAt) {
    await db().syncLink.updateMany({ where: { userId: user.id, phoneLinkedAt: null }, data: { phoneLinkedAt: new Date(user.phoneLinkedAt) } });
  }
}

/** `clockOffset`: the cloud's clock minus this PC's, in ms (see clockOffsets): this PC's own edit times are moved by it before they are compared with the cloud's. */
export async function applyPull(data: any, askedAt?: Date, clockOffset = 0) {
  for (const coll of SYNCED) for (const doc of data.changes?.[coll.name] ?? []) await applyRemote(coll, doc, clockOffset);
  for (const del of data.deletes ?? []) await applyRemoteDelete(del, clockOffset);
  if (data.user) await applyProfile(data.user, askedAt);
}

/* ------------------------------------------------------------------ */
/* One sync round: push what changed here, then pull what changed there */
/* ------------------------------------------------------------------ */

/** Ids of this user's rows whose current version the cloud hasn't seen (never synced, or edited since), oldest first. */
async function pendingIds(coll: SyncedCollection, userId: string, take?: number): Promise<string[]> {
  const rows: { id: string }[] = await db().$queryRawUnsafe(
    `SELECT id FROM roninarc.${coll.table} WHERE user_id = $1 AND synced_updated_at IS DISTINCT FROM updated_at ORDER BY updated_at, id${take ? " LIMIT " + Math.floor(take) : ""}`,
    userId,
  );
  return rows.map((r) => r.id);
}

async function pendingCounts(userId: string) {
  let changes = 0;
  for (const coll of SYNCED) {
    const [row]: { n: number }[] = await db().$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM roninarc.${coll.table} WHERE user_id = $1 AND synced_updated_at IS DISTINCT FROM updated_at`,
      userId,
    );
    changes += Number(row.n);
  }
  const deletes = await db().tombstone.count({ where: { userId, pushed: false } });
  return { changes, deletes };
}

/** Rows of this user by id, in the order of `ids`. */
async function rowsById(coll: SyncedCollection, ids: string[]): Promise<any[]> {
  if (ids.length === 0) return [];
  const rows: any[] = await rowsOf(coll).findMany({ where: { id: { in: ids } } });
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
}

/** An id merged away in the cloud: this PC's copy goes, and the fields only this PC has (the game's location) move to the survivor. */
export async function applyRemap(r: { coll: string; from: string; to: string }, userId?: string) {
  const coll = syncedByName.get(r.coll);
  if (!coll || !isId(r.from) || !isId(r.to)) return;
  // Nothing in here waits on the network.
  let owner = userId;
  await db().$transaction(async (tx) => {
    await rewriteLocalRefs(tx, r.coll, r.from, r.to);
    // The cloud's copy arrives on the pull; this one merged into it. Per-PC fields exist only here, so they move to the
    // survivor instead of being lost with this copy.
    const delegate = (tx as any)[coll.model];
    const mine: any = await delegate.findUnique({ where: { id: r.from } });
    owner = mine?.userId ?? owner;
    await tx.$executeRawUnsafe(`DELETE FROM roninarc.${coll.table} WHERE id = $1`, r.from); // plain SQL: no tombstone
    if (!mine || !coll.localOnly?.length) return;
    const kept: Record<string, any> = {};
    for (const f of coll.localOnly) if (mine[f] !== undefined && mine[f] !== null && mine[f] !== "") kept[f] = mine[f];
    if (!Object.keys(kept).length) return;
    const survivor: any = await delegate.findUnique({ where: { id: r.to } });
    if (survivor) {
      const missing = Object.fromEntries(Object.entries(kept).filter(([f]) => survivor[f] === undefined || survivor[f] === null || survivor[f] === ""));
      if (Object.keys(missing).length) await delegate.update({ where: { id: r.to }, data: missing });
    } else {
      // Stand-in under the cloud's id, marked synced: the pull replaces it and keeps these fields.
      const data = rowColumns(coll, { ...mine, syncedUpdatedAt: mine.updatedAt }, { userId: mine.userId, workspaceId: mine.workspaceId });
      if (data) await delegate.create({ data: { id: r.to, ...data } });
    }
  }, TX_OPTIONS);
  // An id changed under the open screens (a game's page, a collection's list): they load again.
  if (owner) noteRemoteChange(owner);
}

/** Marks rows synced at the version that was sent; one edited again meanwhile has a newer updatedAt and goes up next round. */
async function markSynced(coll: SyncedCollection, sent: { id: string; updatedAt: Date }[]) {
  if (sent.length === 0) return;
  await db().$executeRawUnsafe(
    `UPDATE roninarc.${coll.table} AS t SET synced_updated_at = v.at FROM unnest($1::text[], $2::timestamptz[]) AS v(id, at) WHERE t.id = v.id AND t.updated_at = v.at`,
    sent.map((s) => s.id),
    sent.map((s) => s.updatedAt.toISOString()),
  );
}

/**
 * How long each cloud call of one round waits. The first call may be the one that wakes a sleeping free-plan cloud (it takes up to
 * about a minute), so it gets the long wait; once the cloud has answered it is awake and a call that takes more than 30 s is a real stall.
 */
export function roundTimeouts(): () => number {
  let first = true;
  return () => {
    const timeout = first ? CLOUD_WAKE_TIMEOUT_MS : ROUND_CALL_TIMEOUT_MS;
    first = false;
    return timeout;
  };
}

async function pushOnce(link: store.LinkRow, userId: string, timeoutFor: () => number): Promise<boolean> {
  const changes: Record<string, any[]> = {};
  const sent: Record<string, { id: string; updatedAt: Date }[]> = {};
  let count = 0;
  for (const coll of SYNCED) {
    if (count >= PUSH_BATCH) break;
    const rows = await rowsById(coll, await pendingIds(coll, userId, PUSH_BATCH - count));
    if (!rows.length) continue;
    changes[coll.name] = rows.map((r) => toWire(coll, r));
    sent[coll.name] = rows.map((r) => ({ id: r.id, updatedAt: r.updatedAt as Date }));
    count += rows.length;
  }
  const tombstones = count < PUSH_BATCH ? await db().tombstone.findMany({ where: { userId, pushed: false }, orderBy: { deletedAt: "asc" }, take: PUSH_BATCH - count }) : [];
  if (count === 0 && tombstones.length === 0) return false;

  const deletes = tombstones.map((t) => ({ coll: t.coll, id: t.docId, deletedAt: t.deletedAt.toISOString() }));
  let sentAt = pcNow();
  let receivedAt = sentAt;
  const answer = await withCloud(
    link,
    async (api) => {
      // This PC's clock, just before sending: the cloud shifts the times in this push by how far it is from its own. A cloud from before
      // 3.0.0 ignores the field. (A refreshed session sends again, so the time is taken again.)
      sentAt = pcNow();
      const response = await api.post("/sync/push", { changes, deletes, clientNow: sentAt.toISOString() });
      receivedAt = pcNow();
      return response;
    },
    timeoutFor(),
  );
  const result: any = answer.data;
  learnClockOffset(userId, answer.headers?.[SERVER_TIME_HEADER], sentAt, receivedAt);
  const clockOffset = clockOffsetOf(userId);

  for (const r of result.remapped ?? []) await applyRemap(r, userId);
  for (const [name, list] of Object.entries(sent)) await markSynced(syncedByName.get(name)!, list);
  for (const [name, docs] of Object.entries(result.rejected ?? {})) {
    const coll = syncedByName.get(name);
    if (coll) for (const doc of docs as any[]) await applyRemote(coll, doc, clockOffset);
  }
  if (tombstones.length) await db().tombstone.updateMany({ where: { id: { in: tombstones.map((t) => t.id) } }, data: { pushed: true } });
  return count + tombstones.length >= PUSH_BATCH;
}

/** One account's rounds: the one running now, and at most one more waiting behind it. */
interface Rounds {
  active: Promise<void>;
  queued?: Promise<void>;
}
const rounds = new Map<string, Rounds>();

/**
 * Push, then pull. Never two at once for one user. A request during a round waits for it and then runs its own (the running one
 * may have started before the latest change), but never more than ONE such follow-up waits: every request made while a round runs
 * (and none is queued yet) shares it, so a slow or unreachable cloud, where one round can last minutes, never builds a queue. Whoever
 * gets the follow-up still gets a round that starts after their call. Failures are recorded on the link, not thrown.
 */
export function syncNow(userIdRaw: string): Promise<void> {
  const key = String(userIdRaw);
  const current = rounds.get(key);
  if (!current) {
    const entry: Rounds = { active: syncRound(key) };
    rounds.set(key, entry);
    watch(key, entry);
    return entry.active;
  }
  if (current.queued) return current.queued;
  // A round that ended badly never stops the follow-up from running.
  const queued = current.active
    .catch(() => undefined)
    .then(() => {
      current.queued = undefined;
      current.active = syncRound(key);
      watch(key, current);
      return current.active;
    });
  current.queued = queued;
  return queued;
}

/** Forgets the account's entry when its round is over and nothing waits. A promise of its own that never rejects (nobody awaits it). */
function watch(key: string, entry: Rounds) {
  const round = entry.active;
  void round
    .catch(() => undefined)
    .finally(() => {
      if (entry.active === round && !entry.queued && rounds.get(key) === entry) rounds.delete(key);
    });
}

function syncRound(key: string): Promise<void> {
  lastRoundAt.set(key, Date.now());
  return (async () => {
    let link: store.LinkRow | null = null;
    try {
      link = await store.findLink(key);
      if (!link || link.needsSignIn) return;
      const timeoutFor = roundTimeouts();
      // Each batch is marked synced as soon as the cloud has taken it: a later batch that fails leaves the earlier ones done.
      for (let i = 0; i < MAX_PUSH_BATCHES && (await pushOnce(link, key, timeoutFor)); i++);
      let cursor = link.cursor ? new Date(link.cursor).toISOString() : undefined;
      for (let i = 0; i < 50; i++) {
        const askedAt = new Date();
        let sentAt = pcNow();
        let receivedAt = sentAt;
        const data: any = await withCloud(
          link,
          async (api) => {
            sentAt = pcNow();
            const response = await api.get("/sync/pull", { params: cursor ? { since: cursor } : {} });
            receivedAt = pcNow();
            return response.data;
          },
          timeoutFor(),
        );
        learnClockOffset(key, data?.serverTime, sentAt, receivedAt);
        await applyPull(data, askedAt, clockOffsetOf(key));
        cursor = data.cursor;
        if (!data.hasMore) break;
      }
      await store.updateLink(link.id, { cursor: cursor ? new Date(cursor) : null, lastSyncAt: new Date(), lastError: null });
    } catch (error: any) {
      const message = cloudError(error, "Sync failed.").message;
      log.warn({ err: error?.message ?? String(error) }, "sync round failed");
      // Recording the failure can fail too (the database itself is what broke): that is only logged, never thrown out of the round.
      if (link) await store.updateLink(link.id, { lastError: message }).catch((updateError: any) => log.warn({ err: updateError?.message ?? String(updateError) }, "sync: couldn't record the failure on the link"));
    }
  })();
}

/** When the last round of each account started (or was asked for by the window): a focus request is judged by it. */
const lastRoundAt = new Map<string, number>();
/** Tests only: no round counts as recent. */
export const forgetRecentRounds = () => lastRoundAt.clear();

/**
 * The window gained focus: sync now, so a change made on the phone is on screen without waiting for the minute's tick. Not when the
 * account doesn't sync, while a round is running (it brings the news itself), or when any round started in the last 15 seconds (a free-plan
 * cloud isn't hammered by someone switching windows). Resolves true when a round was started; the round runs on by itself.
 */
export async function syncOnFocus(userIdRaw: string): Promise<boolean> {
  const key = String(userIdRaw);
  if (isCloud() || !cloudApiUrl()) return false;
  if (rounds.has(key) || Date.now() - (lastRoundAt.get(key) ?? 0) < FOCUS_SYNC_MIN_GAP_MS) return false;
  // Claimed before the first await: two requests at once start one round.
  lastRoundAt.set(key, Date.now());
  if (!(await store.hasLink(key, { needsSignIn: false }))) {
    lastRoundAt.delete(key);
    return false;
  }
  void syncNow(key).catch(() => undefined);
  return true;
}

const pendingTimers = new Map<string, NodeJS.Timeout>();

/** After a change here: sync a few seconds later (several quick changes go up together). */
export function syncSoon(userId: string) {
  if (isCloud() || !cloudApiUrl()) return;
  clearTimeout(pendingTimers.get(userId));
  pendingTimers.set(
    userId,
    setTimeout(() => {
      pendingTimers.delete(userId);
      void store.hasLink(userId).then((linked) => (linked ? syncNow(userId) : undefined)).catch(() => undefined);
    }, AFTER_CHANGE_MS),
  );
}

let scheduler: NodeJS.Timeout | undefined;

let ticking = false;

/**
 * One visit of the scheduler: sync every linked account on this PC (picks up phone changes, retries offline). Skipped (false) while the
 * previous visit is still running: with a cloud that answers slowly, ticks must not pile up behind each other.
 */
export async function schedulerTick(): Promise<boolean> {
  if (ticking) return false;
  ticking = true;
  try {
    for (const userId of await store.syncingUserIds()) await syncNow(userId);
    // "Sync with my other devices" ticked while offline: try again now.
    for (const userId of await store.waitingIntentUserIds()) await autoLink(userId).catch(() => undefined);
    return true;
  } finally {
    ticking = false;
  }
}

/** Every minute, sync every linked account on this PC. */
export function startSyncScheduler() {
  if (isCloud() || !cloudApiUrl() || scheduler) return;
  setTimeout(() => void schedulerTick().catch(() => {}), 5_000);
  scheduler = setInterval(() => void schedulerTick().catch(() => {}), SYNC_EVERY_MS);
}

/* ------------------------------------------------------------------ */
/* Linking this PC's account to the cloud                               */
/* ------------------------------------------------------------------ */

export async function status(userIdRaw: string) {
  const userId = String(userIdRaw);
  const link = await store.findLink(userId);
  return {
    available: !!cloudApiUrl(),
    linked: !!link,
    cloudUsername: link?.cloudUsername ?? null,
    /** What this PC signs in to the cloud with ("Syncing as ..."). */
    cloudEmail: link ? link.cloudEmail ?? (await findUserById(userIdRaw))?.email ?? null : null,
    lastSyncAt: link?.lastSyncAt ?? null,
    lastError: link?.lastError ?? null,
    needsSignIn: !!link?.needsSignIn,
    pending: link ? await pendingCounts(userId) : { changes: 0, deletes: 0 },
  };
}

const isTaken = (error: any) => error instanceof AppError && error.statusCode === 409;
// No answer, or the cloud still waking up (its host answers 502/503 meanwhile).
const isOffline = (error: any) => error instanceof AppError && (error.statusCode === 503 || error.statusCode === 502);

export const EMAIL_TAKEN_MESSAGE = "That email already has a RoninArc Cloud account. Enter its password to sync with it.";
export const NEEDS_EMAIL_MESSAGE = "Add your email to turn on sync.";

/**
 * "Sync with my other devices", ticked at sign-in. Links this account as if "Sync to cloud" was
 * pressed; never fails the sign-in.
 *  - Offline: remembered, and the scheduler tries again every minute.
 *  - The email already has a cloud account: with the password just typed, try signing in to it
 *    (it's usually the same person, e.g. who signed up on the phone first) and merge. Otherwise
 *    it "needs attention": Settings asks for that account's password.
 *  - No email yet (an account from before email sign-in): waits until one is added.
 * `moved`/`session` as for link(): the account id changed, so the app signs in afresh.
 */
export async function autoLink(userIdRaw: string, password?: string) {
  const userId = String(userIdRaw);
  if (!cloudApiUrl()) return { result: "unavailable" as const, moved: false, userId: userIdRaw, status: await status(userIdRaw) };
  if (await store.hasLink(userId)) return { result: "linked" as const, moved: false, userId: userIdRaw, status: await status(userIdRaw) };
  await store.ensureIntent(userId);

  const account = await findUserById(userIdRaw);
  if (!account?.email) {
    await store.setIntent(userId, { attention: "needs-email", message: NEEDS_EMAIL_MESSAGE });
    return { result: "needs-attention" as const, moved: false, userId: userIdRaw, status: await status(userIdRaw) };
  }

  try {
    const done = await link(userIdRaw, { mode: "create" });
    return { result: "linked" as const, ...done };
  } catch (error: any) {
    if (isOffline(error)) {
      await store.setIntent(userId, { attention: null, message: error.message });
      return { result: "waiting" as const, moved: false, userId: userIdRaw, status: await status(userIdRaw) };
    }
    if (isTaken(error) && password) {
      // The same person's cloud account? Their email, with the password they just typed.
      try {
        const done = await link(userIdRaw, { mode: "signin", email: String(account.email), password });
        return { result: "linked" as const, ...done };
      } catch {
        /* a different password: ask the person */
      }
    }
    await store.setIntent(userId, {
      attention: isTaken(error) ? "email-taken" : "failed",
      message: isTaken(error) ? EMAIL_TAKEN_MESSAGE : error?.message ?? "Couldn't turn on sync.",
    });
    return { result: "needs-attention" as const, moved: false, userId: userIdRaw, status: await status(userIdRaw) };
  }
}

/** An email was just added: a "Sync with my other devices" that waited for one tries again. */
export async function autoLinkIfWaiting(userIdRaw: string) {
  const intent = await store.findIntent(String(userIdRaw));
  if (intent && (intent.attention === "needs-email" || intent.attention === null)) await autoLink(userIdRaw);
}

/** The person chose not to sync after all ("Not now" on the notice, or "Stop syncing"). */
export async function dropAutoLink(userIdRaw: string) {
  await store.deleteIntents([String(userIdRaw)]);
  return status(userIdRaw);
}

const saveLink = (userId: string, cloud: { username: string; email: string | null }, tokens: { accessToken: string; refreshToken: string }) =>
  store.saveLink(userId, { cloudUrl: cloudApiUrl()!, username: cloud.username || cloud.email || "account", email: cloud.email }, tokens);

/**
 * Every local record of `from` moves to `to` (this PC's account takes the cloud account's id). The Postgres rows (games, notes,
 * Epic ownership, tombstones, ...) move inside `moveAccountId`, in the same transaction as the account row.
 */
async function moveLocalAccount(from: string, to: string) {
  await store.deleteLinks(from);
  await moveAccountId(from, to);
}

/** An account id from the cloud, as the 24-hex id every record here uses. */
function cloudAccountId(raw: unknown): string {
  const id = String(raw ?? "").toLowerCase();
  if (!isId(id)) throw new AppError("RoninArc Cloud sent back an account this PC can't use.", 502);
  return id;
}

/**
 * Link this PC's account.
 *  - "create": a new cloud account with this account's id, email and password; everything here
 *    goes up. Whatever isn't given comes from this PC's account, so its password works on the
 *    phone too.
 *  - "signin": an existing cloud account (by email); this PC's data moves to it and merges.
 * Returns `moved` when the account id changed (the app must sign in again with new tokens).
 */
export async function link(userIdRaw: string, input: { mode: "create" | "signin"; email?: string; password?: string }) {
  if (isCloud()) throw new AppError("Not available in the cloud.", 400);
  const userId = String(userIdRaw);
  if (await store.hasLink(userId, { needsSignIn: false })) throw new AppError("This account already syncs with RoninArc Cloud.", 409);
  const account = await findUserById(userIdRaw);
  const email = String(input.email?.trim() || account?.email || "").toLowerCase();
  if (!email) throw new AppError(NEEDS_EMAIL_MESSAGE, 400);
  const password = String(input.password ?? "");

  let cloudId: string;
  let tokens: { accessToken: string; refreshToken: string };
  let cloudHandle = "";
  try {
    if (input.mode === "create") {
      const secret = password ? { password } : { passwordHash: account?.passwordHash };
      // Long: a cloud that's been idle can take this long to wake up.
      const { data } = await http(CLOUD_WAKE_TIMEOUT_MS).post("/sync/register", {
        email,
        displayName: account ? displayNameOf(account) : undefined,
        // This PC's handle, kept in the cloud when it's free there.
        username: account?.username,
        ...secret,
        userId: String(userId),
      });
      tokens = tokensFrom(data);
      // Never trust that the account is ours: pushing into another would mix two libraries.
      const me = await http().get("/auth/me", { headers: { Authorization: `Bearer ${tokens.accessToken}` } });
      if (String(me.data?.Data?.id) !== String(userId)) throw new AppError(EMAIL_TAKEN_MESSAGE, 409);
      cloudHandle = String(me.data?.Data?.username ?? "");
      cloudId = userId;
    } else {
      const { data } = await http().post("/auth/login", { email, password });
      tokens = tokensFrom(data);
      const me = await http().get("/auth/me", { headers: { Authorization: `Bearer ${tokens.accessToken}` } });
      cloudId = cloudAccountId(me.data?.Data?.id ?? me.data?.id ?? me.data?.data?.id);
      cloudHandle = String(me.data?.Data?.username ?? "");
    }
  } catch (error) {
    throw cloudError(error, input.mode === "create" ? "Couldn't create the cloud account." : "Couldn't sign in to RoninArc Cloud.");
  }

  const moved = cloudId !== userId;
  if (moved) await moveLocalAccount(userId, cloudId);
  await saveLink(cloudId, { username: cloudHandle || account?.username || "", email }, tokens);
  await store.deleteIntents([userId, cloudId]);
  await syncNow(cloudId);
  return { moved, userId: cloudId, status: await status(cloudId) };
}

/** Sign in again after the cloud refused this PC's session (e.g. the password was changed). */
export async function reconnect(userIdRaw: string, password: string) {
  const userId = String(userIdRaw);
  const existing = await store.findLink(userId);
  if (!existing) throw new AppError("This account doesn't sync with RoninArc Cloud.", 404);
  try {
    const account = await findUserById(userIdRaw);
    const email = existing.cloudEmail || account?.email;
    // The cloud signs in by email only; a link from before email sign-in uses the account's email.
    if (!email) throw new AppError(NEEDS_EMAIL_MESSAGE, 400);
    const { data } = await http().post("/auth/login", { email, password });
    await saveLink(userId, { username: existing.cloudUsername, email }, tokensFrom(data));
  } catch (error) {
    throw cloudError(error, "Couldn't sign in to RoninArc Cloud.");
  }
  await syncNow(userId);
  return status(userId);
}

/** Stop syncing. Everything stays on this PC; the cloud keeps its copy. */
export async function unlink(userIdRaw: string) {
  const userId = String(userIdRaw);
  const existing = await store.findLink(userId);
  if (existing) {
    await axios.post(`${cloudApiUrl()}/auth/logout`, { refreshToken: existing.refreshToken }, { timeout: 8000 }).catch(() => {});
    await store.deleteLinks(userId);
  }
  forgetClockOffset(userId);
  // Everything counts as not yet synced again, and the deletions the cloud never heard of are forgotten.
  for (const coll of SYNCED) await rowsOf(coll).updateMany({ where: { userId }, data: { syncedUpdatedAt: null } });
  await db().tombstone.deleteMany({ where: { userId } });
  return status(userId);
}

/**
 * Sign-in on this PC with a cloud account (a new PC, or a password reset through the cloud).
 * Returns the local user to sign in, or undefined when the cloud can't vouch for these details.
 */
export async function signInThroughCloud(email: string, password: string): Promise<UserRow | undefined> {
  if (isCloud() || !cloudApiUrl()) return undefined;
  let tokens: { accessToken: string; refreshToken: string };
  let cloudId: string;
  let cloud: any;
  try {
    // Short: this also runs on a wrong password, and offline that shouldn't keep anyone waiting.
    const { data } = await http(8_000).post("/auth/login", { email, password });
    tokens = tokensFrom(data);
    const me = await http(8_000).get("/auth/me", { headers: { Authorization: `Bearer ${tokens.accessToken}` } });
    cloud = me.data?.Data ?? {};
    cloudId = cloudAccountId(cloud.id ?? me.data?.id ?? me.data?.data?.id);
  } catch {
    return undefined;
  }
  const cloudEmail = String(cloud.email || email).toLowerCase();
  const local = await findUserById(cloudId);
  if (!local) {
    // Another account on this PC already uses the email: never mix two people's libraries.
    if (await findUserByEmail(cloudEmail)) return undefined;
    // A new PC: this account's library comes down from the cloud. The handle is internal; if this
    // PC already has it, a variant does (the next pull doesn't overwrite a taken one).
    let handle = String(cloud.username || cloudEmail.split("@")[0]).toLowerCase();
    if (await findUserByUsername(handle)) handle = `${handle}-${cloudId.slice(-6)}`;
    const created = { id: cloudId, username: handle, displayName: cloud.displayName || null, email: cloudEmail, passwordHash: "" };
    await db().$transaction(async (tx) => {
      await tx.user.create({ data: created });
      await createPersonalWorkspace(tx, created.id, created.displayName || handle);
    });
  }
  await saveLink(cloudId, { username: String(cloud.username ?? ""), email: cloudEmail }, tokens);
  await syncNow(cloudId);
  return (await findUserById(cloudId)) ?? undefined;
}

/** The PC's own cloud session for this account, for actions the cloud must do first. */
export async function cloudSession(userIdRaw: string) {
  const link = await store.findLink(String(userIdRaw));
  return link && !link.needsSignIn ? link : undefined;
}

/**
 * Creating an account on a PC makes the cloud account first (same id, email, name and password
 * hash), so an email is unique everywhere and the library follows the person to any device.
 * Needs the internet: with none, nothing is created. Returns the cloud session; the caller makes
 * the local account with the same id, then calls adoptCloudSession().
 */
export async function createCloudAccount(input: { id: string; email: string; displayName: string; handle: string; passwordHash: string }) {
  if (!cloudApiUrl()) throw new AppError("RoninArc Cloud isn't set up in this build.", 503);
  try {
    // Long: a cloud that's been idle can take this long to wake up.
    const { data } = await http(CLOUD_WAKE_TIMEOUT_MS).post("/sync/register", {
      email: input.email,
      displayName: input.displayName,
      username: input.handle,
      passwordHash: input.passwordHash,
      userId: input.id,
    });
    return tokensFrom(data);
  } catch (error: any) {
    if (!error?.response) {
      throw new AppError("Creating an account needs an internet connection. Connect to the internet and try again.", 503);
    }
    throw cloudError(error, "Couldn't create your RoninArc Cloud account. Try again.");
  }
}

/** The local account now exists: remember its cloud session and start syncing. */
export async function adoptCloudSession(userIdRaw: string, cloud: { handle: string; email: string }, tokens: { accessToken: string; refreshToken: string }) {
  await saveLink(String(userIdRaw), { username: cloud.handle, email: cloud.email }, tokens);
  void syncNow(userIdRaw).catch((error) => log.warn({ err: error }, "first sync after sign-up failed; the scheduler retries"));
}

/**
 * Sign-in on a PC: an account that isn't linked yet (made before sign-up created the cloud account
 * too), or whose cloud session was refused (the password changed elsewhere), gets linked quietly
 * with the password just typed. Never fails, never blocks the sign-in, and never moves the account
 * to another id: if the cloud has a different account for the email, nothing happens.
 */
export async function ensureLinked(userIdRaw: string, password: string) {
  if (isCloud() || !cloudApiUrl()) return;
  const existing = await store.findLink(String(userIdRaw));
  try {
    if (existing?.needsSignIn) {
      await reconnect(userIdRaw, password);
    } else if (!existing) {
      const account = await findUserById(userIdRaw);
      if (account?.email) await link(userIdRaw, { mode: "create" });
    }
  } catch (error) {
    log.warn({ err: error }, "couldn't link this account to RoninArc Cloud at sign-in; it retries at the next one");
  }
}

export { withCloud, cloudError, http as cloudHttp };
