import AppError from "../../shared/errors/AppError";
import { db } from "../../db/client";
import { TX_OPTIONS } from "../../db/tombstones";
import { isId } from "../../db/ids";
import { workspaceIdFor } from "../../db/workspace";
import { findUserById, isUniqueViolation } from "../auth/userStore";
import { SYNCED, changedAt, rowsOf, syncedByName, type SyncedCollection } from "./syncCollections";
import { naturalFilters } from "./syncKeys";
import { fromWire, rowColumns, toWire, unwrap } from "./syncWire";
import { offsetFromClientNow } from "./syncClock";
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
  /**
   * The sending PC's clock when it sent this push (ISO time). Optional: a PC before 3.0.0 doesn't send it. The cloud shifts the push's
   * times by the difference to its own clock, so a PC whose clock is off still compares fairly with the phone.
   */
  clientNow?: unknown;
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
 * Times from the device are shifted by how far its clock is from the cloud's (`clientNow` against `receivedAt`, when the push reached
 * the cloud); without a usable `clientNow` they are taken as sent, as before.
 *
 * No transaction spans the push: each document is its own few statements, as before.
 */
export async function applyPush(userId: string, body: PushBody, receivedAt: Date = new Date()): Promise<PushResult> {
  const offset = offsetFromClientNow(body.clientNow, receivedAt);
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
      // The device's time, in the cloud's clock (a document without one is as new as now).
      const sentAt = doc.updatedAt ? new Date(+doc.updatedAt + offset) : new Date();
      const latest = new Date(Date.now() + MAX_CLOCK_AHEAD_MS);
      const authored = sentAt > latest ? latest : sentAt;
      const sentId: string = doc.id;

      // The cloud's answer for a document it can't take: its own copy of the thing (the sender applies it, the cloud wins), or
      // the document itself when the cloud has nothing to show for it. Never silence: a sender marks what it sent as synced.
      const refuse = (row: any) => (result.rejected[coll.name] ??= []).push(row ? toWire(coll, row) : wire);

      const own: any = await rows.findUnique({ where: { id: doc.id } });
      if (own && own.userId !== userId) continue; // someone else's id: ignore
      if (own && changedAt(own) >= authored) {
        refuse(own);
        continue;
      }

      // The row this document becomes (its own, or the one it is "the same thing" as) and the rows that merge away into it.
      let target: any = own;
      let mergedFrom: string | null = null;
      if (!own) {
        for (const filter of naturalFilters(coll, doc)) {
          target = await rows.findFirst({ where: { userId, ...filter } });
          if (target) break;
        }
      } else if (coll.uniqueKeys) {
        // Its own row, but the key it now has (a collection renamed, a review moved to another game) belongs to another row:
        // that row is the same thing, and the unique index would refuse it anyway.
        for (const filter of naturalFilters(coll, doc)) {
          const clash = await rows.findFirst({ where: { userId, id: { not: doc.id }, ...filter } });
          if (clash) {
            target = clash;
            break;
          }
        }
      }
      if (target && target.id !== doc.id) mergedFrom = doc.id;

      const now = new Date();
      let next: any = { ...doc, updatedAt: now, changedAt: authored, appliedAt: now };
      const away: any[] = own && mergedFrom ? [own] : []; // rows that merge away: deleted (with a tombstone) in the same transaction
      if (target && mergedFrom) {
        // Same thing on two devices: keep the newer content, combine where that makes sense.
        const targetNewer = changedAt(target) >= authored;
        const winner = targetNewer ? { ...target } : next;
        const loser = targetNewer ? next : target;
        next = coll.merge ? coll.merge(winner, loser) : winner;
        next = { ...next, id: target.id, userId, updatedAt: now, changedAt: targetNewer ? changedAt(target) : authored, appliedAt: now };
        // The merged row's keys may belong to yet another row (a dismissed game known by its IGDB id on one row and its RAWG id on another).
        if (coll.uniqueKeys) {
          for (const filter of naturalFilters(coll, next)) {
            const clash = await rows.findFirst({ where: { userId, id: { notIn: [target.id, doc.id, ...away.map((r) => r.id)] }, ...filter } });
            if (!clash) continue;
            away.push(clash);
            next = { ...(coll.merge ? coll.merge(next, clash) : next), id: target.id, userId, updatedAt: now, changedAt: next.changedAt, appliedAt: now };
          }
        }
      }
      next.createdAt = next.createdAt ?? target?.createdAt ?? authored;
      const data = rowColumns(coll, next, { userId, workspaceId });
      if (!data) {
        log.warn({ coll: coll.name }, "sync: refused a document that lacks a required field");
        refuse(target);
        continue;
      }

      // Written under the owner's id only; the rows that merge away go in the same transaction, leaving tombstones for the other devices.
      const save = async (client: any) => {
        if (away.length) await client[coll.model].deleteMany({ where: { id: { in: away.map((r) => r.id) }, userId } });
        // The cloud never holds this-PC-only fields: an existing row keeps whatever it has.
        const update = { ...data };
        for (const f of coll.localOnly ?? []) delete update[f];
        const created = await client[coll.model].createMany({ data: [{ id: next.id, ...data }], skipDuplicates: true });
        if (created.count > 0) return true;
        // Already there: it is updated only if it is this account's. Nothing changed means the id is someone else's, or another unique key swallowed the insert.
        return (await client[coll.model].updateMany({ where: { id: next.id, userId }, data: update })).count > 0;
      };
      let saved: boolean;
      try {
        saved = away.length ? await db().$transaction(save, TX_OPTIONS) : await save(db());
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        saved = false;
      }
      if (!saved) {
        log.warn({ coll: coll.name }, "sync: refused a document that clashes with another one of this account");
        refuse(target ?? own);
        continue;
      }

      // Everything that pointed at a row that merged away now points at the survivor, here and in the rest of this push.
      if (mergedFrom) {
        remap.set(`${coll.name}:${sentId}`, target.id);
        result.remapped.push({ coll: coll.name, from: sentId, to: target.id });
        await rewriteRefs(coll.name, sentId, target.id, userId);
      }
      for (const row of away) {
        if (row.id === sentId) continue;
        remap.set(`${coll.name}:${row.id}`, target.id);
        result.remapped.push({ coll: coll.name, from: row.id, to: target.id });
        await rewriteRefs(coll.name, row.id, target.id, userId);
      }
      (result.accepted[coll.name] ??= []).push({ id: sentId, updatedAt: authored.toISOString() });
    }
  }

  for (const del of body.deletes ?? []) {
    const coll = syncedByName.get(del?.coll);
    const id = unwrap(del?.id);
    if (!coll || !isId(id)) continue;
    const given = unwrap(del.deletedAt);
    const sentDeletedAt = new Date(given ?? Date.now());
    const latestDelete = new Date(Date.now() + MAX_CLOCK_AHEAD_MS);
    // The device's time, in the cloud's clock (a delete without one is as new as now).
    const shifted = given === undefined || given === null ? sentDeletedAt : new Date(+sentDeletedAt + offset);
    const deletedAt = Number.isNaN(+shifted) ? new Date() : shifted > latestDelete ? latestDelete : shifted;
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
