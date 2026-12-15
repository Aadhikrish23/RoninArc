// localSync.ts (the PC side: applyRemote, applyRemoteDelete, pushOnce, syncRound) ported to Prisma.
// The cloud is reached through `transport` (HTTP in the real app); everything else is the same algorithm.
import { prisma } from "./db.ts";
import { SYNCED, byName, changedAt, fromWire, toWire, unwrap, isId, unionIds, type Coll } from "./common.ts";

const PUSH_BATCH = 1000;
export interface Transport {
  push(body: any): Promise<any>;
  pull(since?: string): Promise<any>;
}
const delegate = (c: Coll) => (prisma as any)[c.model];
const tableOf = (c: Coll) => `"${c.model[0].toUpperCase()}${c.model.slice(1)}"`;

const isDirty = (row: any) => !row?.syncedUpdatedAt || +new Date(row.syncedUpdatedAt) !== +new Date(row.updatedAt);

/** Everything here that pointed at `from` (an id merged away in the cloud) now points at `to`. */
async function rewriteLocalRefs(collName: string, from: string, to: string) {
  for (const c of SYNCED) {
    for (const ref of c.refs ?? []) {
      if (ref.coll !== collName) continue;
      if (ref.array) {
        // replace, then keep one copy if the list now holds the survivor twice
        await prisma.$executeRawUnsafe(
          `update ${tableOf(c)} set "${ref.field}" = array(select distinct on (x) x from unnest(array_replace("${ref.field}", $1, $2)) with ordinality t(x, n) order by x, n) where $1 = any("${ref.field}")`,
          from,
          to,
        );
      } else {
        await prisma.$executeRawUnsafe(`update ${tableOf(c)} set "${ref.field}" = $2 where "${ref.field}" = $1`, from, to); // raw: a rewrite is not an edit
      }
    }
  }
}

const naturalTwin = async (coll: Coll, next: any) => {
  for (const k of coll.naturalKeys ?? []) {
    if (next[k] == null) continue;
    const twin = await delegate(coll).findFirst({ where: { userId: next.userId, id: { not: next.id }, [k]: next[k] } });
    if (twin) return twin;
  }
  return null;
};

/** One document from the cloud. A newer edit made here wins and goes up on the next push. */
async function applyRemote(coll: Coll, wire: any) {
  const u = unwrap(wire);
  const incoming = fromWire(coll, wire, u.userId);
  const effective = changedAt({ updatedAt: u.updatedAt, appliedAt: u.appliedAt, changedAt: u.changedAt });
  const local = await delegate(coll).findUnique({ where: { id: incoming.id } });
  if (local && isDirty(local) && new Date(local.updatedAt) > effective) return;
  // Deleted here and the cloud hasn't heard yet: the copy coming down is the old one.
  if (!local && (await prisma.tombstone.findFirst({ where: { coll: coll.name, docId: incoming.id, pushed: false, deletedAt: { gte: effective } } }))) return;

  const next: any = { ...incoming, updatedAt: effective, syncedUpdatedAt: effective, changedAt: null, appliedAt: null };
  for (const f of coll.localOnly ?? []) if (local && local[f] !== undefined) next[f] = local[f]; // this PC's own fields stay
  const save = (row: any) => {
    const data = Object.fromEntries(coll.fields.filter((f) => row[f] !== undefined).map((f) => [f, row[f]]));
    return delegate(coll).upsert({ where: { id: row.id }, create: data, update: data });
  };

  // The same thing exists here under another id (made here offline, not pushed yet).
  const twin = local ? null : await naturalTwin(coll, next);
  if (!twin) return void (await save(next));
  if (isDirty(twin) && new Date(twin.updatedAt) > effective) return; // the push will merge it
  const merged = coll.merge ? coll.merge(next, twin) : next;
  for (const f of coll.localOnly ?? []) if (twin[f] !== undefined) merged[f] = twin[f]; // this PC's own fields survive the merge
  await delegate(coll).delete({ where: { id: twin.id } }); // raw delete: no tombstone, so it isn't pushed
  await rewriteLocalRefs(coll.name, twin.id, next.id);
  await save({ ...merged, syncedUpdatedAt: effective });
}

async function applyRemoteDelete(del: { coll: string; id: string; deletedAt: string }) {
  const coll = byName.get(del.coll);
  if (!coll || !isId(del.id)) return;
  const local = await delegate(coll).findUnique({ where: { id: del.id } });
  if (!local) return;
  if (isDirty(local) && new Date(local.updatedAt) > new Date(del.deletedAt)) return; // edited here after: keep it
  await delegate(coll).deleteMany({ where: { id: del.id } }); // not through the app client: no tombstone
}

export async function applyPull(data: any) {
  for (const coll of SYNCED) for (const doc of data.changes?.[coll.name] ?? []) await applyRemote(coll, doc);
  for (const del of data.deletes ?? []) await applyRemoteDelete(del);
}

/** Rows whose current version the cloud hasn't seen: updatedAt differs from the last synced version. */
const pendingWhere = (userId: string) => ({ userId, OR: [{ syncedUpdatedAt: null }, { NOT: { syncedUpdatedAt: { equals: undefined } } }] });
async function pendingRows(coll: Coll, userId: string, take?: number) {
  // Prisma can't compare two columns in `where`; use SQL for that one condition.
  const ids: { id: string }[] = await prisma.$queryRawUnsafe(
    `select id from ${tableOf(coll)} where "userId" = $1 and ("syncedUpdatedAt" is null or "syncedUpdatedAt" <> "updatedAt") order by "updatedAt" limit ${take ?? 1000000}`,
    userId,
  );
  return ids.length ? delegate(coll).findMany({ where: { id: { in: ids.map((r) => r.id) } } }) : [];
}
export async function pendingCounts(userId: string) {
  let changes = 0;
  for (const coll of SYNCED) changes += (await pendingRows(coll, userId)).length;
  return { changes, deletes: await prisma.tombstone.count({ where: { userId, pushed: false } }) };
}

async function pushOnce(transport: Transport, userId: string): Promise<boolean> {
  const changes: Record<string, any[]> = {};
  const sent: Record<string, { id: string; updatedAt: Date }[]> = {};
  let count = 0;
  for (const coll of SYNCED) {
    if (count >= PUSH_BATCH) break;
    const rows = await pendingRows(coll, userId, PUSH_BATCH - count);
    if (!rows.length) continue;
    changes[coll.name] = rows.map((r: any) => toWire(coll, r));
    sent[coll.name] = rows.map((r: any) => ({ id: r.id, updatedAt: r.updatedAt }));
    count += rows.length;
  }
  const tombs = count < PUSH_BATCH ? await prisma.tombstone.findMany({ where: { userId, pushed: false }, take: PUSH_BATCH - count }) : [];
  if (count === 0 && tombs.length === 0) return false;
  const deletes = tombs.map((t) => ({ coll: t.coll, id: t.docId, deletedAt: t.deletedAt.toISOString() }));
  const result = await transport.push({ changes, deletes });

  for (const r of result.remapped ?? []) {
    const coll = byName.get(r.coll);
    if (!coll || !isId(r.from) || !isId(r.to)) continue;
    await rewriteLocalRefs(r.coll, r.from, r.to);
    // This PC's copy becomes the survivor (same id), so its own fields (the game's .exe path) are kept;
    // the cloud's content arrives on the pull. If the survivor is already here, this copy just goes.
    if (await delegate(coll).findUnique({ where: { id: r.to } })) await delegate(coll).deleteMany({ where: { id: r.from } });
    else await prisma.$executeRawUnsafe(`update ${tableOf(coll)} set id = $2, "syncedUpdatedAt" = null where id = $1`, r.from, r.to);
  }
  for (const [name, list] of Object.entries(sent)) {
    const coll = byName.get(name)!;
    // Synced at the version sent; edited again meanwhile means it goes up next round.
    await Promise.all(list.map((d) => delegate(coll).updateMany({ where: { id: d.id, updatedAt: d.updatedAt }, data: { syncedUpdatedAt: d.updatedAt, updatedAt: d.updatedAt } })));
  }
  for (const [name, docs] of Object.entries(result.rejected ?? {})) {
    const coll = byName.get(name);
    if (coll) for (const doc of docs as any[]) await applyRemote(coll, doc);
  }
  if (tombs.length) await prisma.tombstone.updateMany({ where: { id: { in: tombs.map((t) => t.id) } }, data: { pushed: true } });
  return count + tombs.length >= PUSH_BATCH;
}

/** One sync round: push what changed here, then pull what changed there. Returns the new cursor. */
export async function syncRound(transport: Transport, userId: string, cursor?: string) {
  for (let i = 0; i < 50 && (await pushOnce(transport, userId)); i++);
  for (let i = 0; i < 50; i++) {
    const data = await transport.pull(cursor);
    await applyPull(data);
    cursor = data.cursor;
    if (!data.hasMore) break;
  }
  return cursor;
}
void pendingWhere;
void unionIds;
