// cloudSync.ts (applyPush + pull + rewriteRefs) ported from Mongoose/raw collections to Prisma.
// Same algorithm and same wire format ({$oid}/{$date}), so phones and PCs already in the field keep syncing.
import { prisma } from "./cloudDb.ts";
import { SYNCED, byName, changedAt, fromWire, toWire, unwrap, isId } from "./common.ts";

const PULL_OVERLAP_MS = 5000;
const PULL_LIMIT = 5000;
const MAX_CLOCK_AHEAD_MS = 5 * 60_000;

const delegate = (c: any) => (prisma as any)[c.model];
const foreignIds = async (target: Coll, ids: string[], userId: string) =>
  new Set((await delegate(target).findMany({ where: { id: { in: ids.filter(isId) }, userId: { not: userId } }, select: { id: true } })).map((r: any) => r.id));

const naturalFilters = (c: Coll, doc: any) => (c.naturalKeys ?? []).filter((k) => doc[k] != null).map((k) => ({ [k]: doc[k] }));

async function rewriteRefs(collName: string, from: string, to: string, userId: string) {
  const now = new Date();
  for (const c of SYNCED) {
    for (const ref of c.refs ?? []) {
      if (ref.coll !== collName) continue;
      const table = `"${c.model[0].toUpperCase()}${c.model.slice(1)}"`;
      if (ref.array) await prisma.$executeRawUnsafe(`update ${table} set "${ref.field}" = array_replace("${ref.field}", $1, $2), "updatedAt" = $3 where "userId" = $4 and $1 = any("${ref.field}")`, from, to, now, userId);
      else await (prisma as any)[c.model].updateMany({ where: { userId, [ref.field]: from }, data: { [ref.field]: to, updatedAt: now } });
    }
  }
}

export interface PushBody { changes?: Record<string, any[]>; deletes?: { coll: string; id: any; deletedAt: any }[] }
export async function applyPush(userId: string, body: PushBody) {
  const result = { accepted: {} as Record<string, any[]>, rejected: {} as Record<string, any[]>, remapped: [] as any[], deletesAccepted: [] as string[] };
  const remap = new Map<string, string>();
  for (const coll of SYNCED) {
    for (const wire of body.changes?.[coll.name] ?? []) {
      const doc = fromWire(coll, wire, userId);
      if (!isId(doc.id)) continue;
      for (const ref of coll.refs ?? []) {
        const to = (id: any) => (id && remap.get(`${ref.coll}:${id}`)) || id;
        if (ref.array && Array.isArray(doc[ref.field])) doc[ref.field] = doc[ref.field].map(to);
        else if (doc[ref.field]) doc[ref.field] = to(doc[ref.field]);
      }
      let refsOk = true;
      for (const ref of coll.refs ?? []) {
        const target = byName.get(ref.coll)!;
        const value = doc[ref.field];
        if (value === undefined || value === null) continue;
        if (ref.array) {
          const good = (Array.isArray(value) ? value : []).filter(isId);
          const foreign = await foreignIds(target, good, userId);
          doc[ref.field] = good.filter((id: string) => !foreign.has(id));
        } else if (!isId(value) || (await foreignIds(target, [value], userId)).size > 0) { refsOk = false; break; }
      }
      if (!refsOk) continue;

      const sentAt = doc.updatedAt ? new Date(doc.updatedAt) : new Date();
      const latest = new Date(Date.now() + MAX_CLOCK_AHEAD_MS);
      const authored = Number.isNaN(+sentAt) ? new Date() : sentAt > latest ? latest : sentAt;
      const sentId = doc.id;

      let existing: any = await delegate(coll).findUnique({ where: { id: doc.id } });
      if (existing && existing.userId !== userId) continue;
      let mergedFrom: string | null = null;
      if (!existing) {
        for (const filter of naturalFilters(coll, doc)) {
          existing = await delegate(coll).findFirst({ where: { userId, ...filter } });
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
      if (existing && changedAt(existing) >= authored && !mergedFrom) { (result.rejected[coll.name] ??= []).push(toWire(coll, existing)); continue; }

      const now = new Date();
      let next: any = { ...doc, updatedAt: now, changedAt: authored, appliedAt: now };
      if (existing && mergedFrom) {
        const existingNewer = changedAt(existing) >= authored;
        const winner = existingNewer ? { ...existing } : next;
        const loser = existingNewer ? next : existing;
        next = coll.merge ? coll.merge(winner, loser) : winner;
        next = { ...next, id: existing.id, userId, updatedAt: now, changedAt: existingNewer ? changedAt(existing) : authored, appliedAt: now };
      }
      if (!next.createdAt) next.createdAt = existing?.createdAt ?? authored;
      const data = Object.fromEntries(coll.fields.filter((f) => next[f] !== undefined && !(coll.localOnly ?? []).includes(f) || (f === "exePath" && existing)).filter((f) => next[f] !== undefined).map((f) => [f, next[f]]));
      await delegate(coll).upsert({ where: { id: next.id }, create: data, update: data });
      (result.accepted[coll.name] ??= []).push({ id: sentId, updatedAt: authored.toISOString() });
    }
  }
  for (const del of body.deletes ?? []) {
    const coll = byName.get(del?.coll);
    const id = unwrap({ id: del?.id }).id;
    if (!coll || !isId(id)) continue;
    const sent = new Date(unwrap({ d: del.deletedAt }).d ?? Date.now());
    const latest = new Date(Date.now() + MAX_CLOCK_AHEAD_MS);
    const deletedAt = Number.isNaN(+sent) ? new Date() : sent > latest ? latest : sent;
    const existing = await delegate(coll).findUnique({ where: { id } });
    if (!existing) { result.deletesAccepted.push(id); continue; }
    if (existing.userId !== userId) continue;
    if (changedAt(existing) > deletedAt) { (result.rejected[coll.name] ??= []).push(toWire(coll, existing)); continue; }
    await prisma.$transaction([delegate(coll).deleteMany({ where: { id, userId } }), prisma.tombstone.create({ data: { coll: coll.name, docId: id, userId, deletedAt: new Date() } })]);
    result.deletesAccepted.push(id);
  }
  return result;
}

export async function pull(userId: string, sinceRaw?: string) {
  const serverTime = new Date();
  const since = sinceRaw && !Number.isNaN(Date.parse(sinceRaw)) ? new Date(Date.parse(sinceRaw) - PULL_OVERLAP_MS) : new Date(0);
  const changes: Record<string, any[]> = {};
  let hasMore = false, cursor = serverTime;
  for (const coll of SYNCED) {
    const rows = await delegate(coll).findMany({ where: { userId, updatedAt: { gt: since } }, orderBy: { updatedAt: "asc" }, take: PULL_LIMIT });
    if (rows.length === PULL_LIMIT) { hasMore = true; const last = rows[rows.length - 1].updatedAt as Date; if (last < cursor) cursor = last; }
    if (rows.length) changes[coll.name] = rows.map((r: any) => toWire(coll, r));
  }
  const tombs = await prisma.tombstone.findMany({ where: { userId, deletedAt: { gt: since } }, orderBy: { deletedAt: "asc" }, take: PULL_LIMIT });
  return { serverTime: serverTime.toISOString(), cursor: cursor.toISOString(), hasMore, changes, deletes: tombs.map((t) => ({ coll: t.coll, id: t.docId, deletedAt: t.deletedAt.toISOString() })) };
}
