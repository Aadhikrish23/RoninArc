import AppError from "../../shared/errors/AppError";
import { db } from "../../db/client";
import { isId } from "../../db/ids";
import { workspaceIdFor } from "../../db/workspace";
import { findUserById, isUniqueViolation } from "../auth/userStore";
import { SYNCED, changedAt, rowsOf, syncedByName, type SyncedCollection } from "./syncCollections";
import { naturalFilters } from "./syncKeys";
import { fromWire, rowColumns, toWire, unwrap } from "./syncWire";
import { moduleLogger } from "../../shared/logging/logger";

const log = moduleLogger("sync");

/** Pulls look back a little, so a change committed in the same instant as the cursor isn't missed. */
const PULL_OVERLAP_MS = 5000;
const PULL_LIMIT = 5000;
const PUSH_LIMIT = 5000;
/** A device's clock may run a little ahead; a document claiming to be from further on is treated as made now-ish. */
const MAX_CLOCK_AHEAD_MS = 5 * 60_000;

export interface PushBody {
  changes?: Record<string, any[]>;
  deletes?: { coll: string; id: any; deletedAt: any }[];
}

export interface PushResult {
  /** Ids the cloud took (by collection), with the version the device sent. */
  accepted: Record<string, { id: string; updatedAt: string }[]>;
  /** The cloud's newer version, for each pushed change it kept instead. */
  rejected: Record<string, any[]>;
  /** A device id merged into an existing one (the same game added on two devices). */
  remapped: { coll: string; from: string; to: string }[];
  deletesAccepted: string[];
}

const snake = (field: string) => field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/**
 * Ids in `ids` that belong to someone else: a pushed document may only point at the pusher's own
 * documents. (An id that doesn't exist at all points at nothing, so it exposes nothing.)
 */
async function foreignIds(target: SyncedCollection, ids: unknown[], userId: string): Promise<Set<string>> {
  const wanted = ids.filter(isId);
  if (wanted.length === 0) return new Set();
  const rows: { id: string }[] = await rowsOf(target).findMany({ where: { id: { in: wanted }, userId: { not: userId } }, select: { id: true } });
  return new Set(rows.map((r) => r.id));
}

/**
 * A device's changes since its last sync. Newer change wins (by when it was made on the
 * device); the same thing made twice offline is merged; ids that merged away are rewritten in
 * everything that points at them, in this push and in what the cloud already has.
 *
 * No transaction spans the push: each document is its own few statements, as before.
 */
export async function applyPush(userId: string, body: PushBody): Promise<PushResult> {
  const result: PushResult = { accepted: {}, rejected: {}, remapped: [], deletesAccepted: [] };
  const remap = new Map<string, string>(); // `${coll}:${from}` -> to
  const total = Object.values(body.changes ?? {}).reduce((n, docs) => n + (Array.isArray(docs) ? docs.length : 0), 0) + (body.deletes?.length ?? 0);
  if (total > PUSH_LIMIT) throw new AppError(`Too many changes in one push (max ${PUSH_LIMIT}).`, 413);
  const workspaceId = await workspaceIdFor(userId);

  for (const coll of SYNCED) {
    const incoming = body.changes?.[coll.name];
    if (!Array.isArray(incoming) || incoming.length === 0) continue;
    const rows = rowsOf(coll);
    for (const wire of incoming) {
      const doc = fromWire(coll, wire);
      if (!doc.id) continue;
      doc.userId = userId;
      // Points at an id that merged away earlier in this push: use the survivor.
      for (const ref of coll.refs ?? []) {
        const to = (id: any) => (id && remap.get(`${ref.coll}:${id}`)) || id;
        if (ref.array && Array.isArray(doc[ref.field])) doc[ref.field] = doc[ref.field].map(to);
        else if (doc[ref.field]) doc[ref.field] = to(doc[ref.field]);
      }
      // Every reference has to be to the pusher's own documents: a game, collection or note of
      // someone else's can't be attached to this account's data. Foreign ids are dropped from lists;
      // a document whose single reference is foreign isn't taken.
      let refsOk = true;
      for (const ref of coll.refs ?? []) {
        const target = syncedByName.get(ref.coll);
        const value = doc[ref.field];
        if (!target || value === undefined || value === null) continue;
        if (ref.array) {
          const foreign = await foreignIds(target, value, userId);
          if (foreign.size > 0) log.warn({ coll: coll.name, field: ref.field, dropped: foreign.size }, "sync: dropped references to documents this account doesn't own");
          doc[ref.field] = (value as string[]).filter((id) => !foreign.has(id));
        } else if ((await foreignIds(target, [value], userId)).size > 0) {
          log.warn({ coll: coll.name, field: ref.field }, "sync: skipped a document that points at something this account doesn't own");
          refsOk = false;
          break;
        }
      }
      if (!refsOk) continue;

      // A device can't claim a time far in the future to make its version win over every later edit.
      const sentAt = doc.updatedAt ?? new Date();
      const latest = new Date(Date.now() + MAX_CLOCK_AHEAD_MS);
      const authored = sentAt > latest ? latest : sentAt;
      const sentId: string = doc.id;

      let existing: any = await rows.findUnique({ where: { id: doc.id } });
      if (existing && existing.userId !== userId) continue; // someone else's id: ignore
      let mergedFrom: string | null = null;
      if (!existing) {
        for (const filter of naturalFilters(coll, doc)) {
          existing = await rows.findFirst({ where: { userId, ...filter } });
          if (existing) break;
        }
        if (existing) {
          mergedFrom = doc.id;
          remap.set(`${coll.name}:${sentId}`, existing.id);
          result.remapped.push({ coll: coll.name, from: sentId, to: existing.id });
          doc.id = existing.id;
          await rewriteRefs(coll.name, mergedFrom!, existing.id, userId);
        }
      }

      if (existing && changedAt(existing) >= authored && !mergedFrom) {
        (result.rejected[coll.name] ??= []).push(toWire(coll, existing));
        continue;
      }

      const now = new Date();
      let next: any = { ...doc, updatedAt: now, changedAt: authored, appliedAt: now };
      if (existing && mergedFrom) {
        // Same thing on two devices: keep the newer content, combine where that makes sense.
        const existingNewer = changedAt(existing) >= authored;
        const winner = existingNewer ? { ...existing } : next;
        const loser = existingNewer ? next : existing;
        next = coll.merge ? coll.merge(winner, loser) : winner;
        next = { ...next, id: existing.id, userId, updatedAt: now, changedAt: existingNewer ? changedAt(existing) : authored, appliedAt: now };
      }
      next.createdAt = next.createdAt ?? existing?.createdAt ?? authored;
      const data = rowColumns(coll, next, { userId, workspaceId });
      if (!data) {
        log.warn({ coll: coll.name }, "sync: skipped a document that lacks a required field");
        continue;
      }
      // The cloud never holds this-PC-only fields: an existing row keeps whatever it has.
      const update = { ...data };
      for (const f of coll.localOnly ?? []) delete update[f];
      try {
        await rows.upsert({ where: { id: next.id }, create: { id: next.id, ...data }, update });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        log.warn({ coll: coll.name }, "sync: skipped a document that clashes with another one of this account");
        continue;
      }
      (result.accepted[coll.name] ??= []).push({ id: sentId, updatedAt: authored.toISOString() });
    }
  }

  for (const del of body.deletes ?? []) {
    const coll = syncedByName.get(del?.coll);
    const id = unwrap(del?.id);
    if (!coll || !isId(id)) continue;
    const sentDeletedAt = new Date(unwrap(del.deletedAt) ?? Date.now());
    const latestDelete = new Date(Date.now() + MAX_CLOCK_AHEAD_MS);
    const deletedAt = Number.isNaN(+sentDeletedAt) ? new Date() : sentDeletedAt > latestDelete ? latestDelete : sentDeletedAt;
    const existing = await rowsOf(coll).findUnique({ where: { id } });
    if (!existing) {
      result.deletesAccepted.push(id);
      continue;
    }
    if (existing.userId !== userId) continue;
    if (changedAt(existing) > deletedAt) {
      // Edited elsewhere after this device deleted it: the edit wins, the device gets it back.
      (result.rejected[coll.name] ??= []).push(toWire(coll, existing));
      continue;
    }
    // Through the client, so the cloud records its own tombstone for the other devices.
    await rowsOf(coll).deleteMany({ where: { id, userId } });
    result.deletesAccepted.push(id);
  }
  return result;
}

/** Everything that pointed at a merged-away id now points at the survivor. */
async function rewriteRefs(collName: string, from: string, to: string, userId: string) {
  const now = new Date().toISOString();
  for (const c of SYNCED) {
    for (const ref of c.refs ?? []) {
      if (ref.coll !== collName) continue;
      const column = snake(ref.field);
      if (ref.array) {
        await db().$executeRawUnsafe(
          `UPDATE roninarc.${c.table} SET ${column} = array_replace(${column}, $1::text, $2::text), updated_at = $3::timestamptz WHERE user_id = $4 AND $1::text = ANY(${column})`,
          from,
          to,
          now,
          userId,
        );
      } else {
        await db().$executeRawUnsafe(
          `UPDATE roninarc.${c.table} SET ${column} = $2, updated_at = $3::timestamptz WHERE user_id = $4 AND ${column} = $1`,
          from,
          to,
          now,
          userId,
        );
      }
    }
  }
}

/** What changed for this user since `since` (server time), plus the profile a PC needs to sign in offline. */
export async function pull(userId: string, sinceRaw?: string) {
  const serverTime = new Date();
  const since = sinceRaw && !Number.isNaN(Date.parse(sinceRaw)) ? new Date(Date.parse(sinceRaw) - PULL_OVERLAP_MS) : new Date(0);
  const changes: Record<string, any[]> = {};
  let hasMore = false;
  let cursor = serverTime;
  for (const coll of SYNCED) {
    const docs: any[] = await rowsOf(coll).findMany({ where: { userId, updatedAt: { gt: since } }, orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: PULL_LIMIT });
    if (docs.length === PULL_LIMIT) {
      hasMore = true;
      const last = docs[docs.length - 1].updatedAt as Date;
      if (last < cursor) cursor = last;
    }
    if (docs.length) changes[coll.name] = docs.map((d) => toWire(coll, d));
  }
  const tombstones = await db().tombstone.findMany({ where: { userId, deletedAt: { gt: since } }, orderBy: { deletedAt: "asc" }, take: PULL_LIMIT });
  const user = await findUserById(userId);
  if (!user) throw new AppError("User not found", 404);
  return {
    serverTime: serverTime.toISOString(),
    cursor: cursor.toISOString(),
    hasMore,
    changes,
    deletes: tombstones.map((t) => ({ coll: t.coll, id: t.docId, deletedAt: t.deletedAt.toISOString() })),
    // A PC linked to this account signs in offline with the cloud password.
    user: { id: user.id, username: user.username, displayName: user.displayName ?? null, email: user.email ?? null, passwordHash: user.passwordHash, phoneLinkedAt: user.phoneLinkedAt ?? null },
  };
}
