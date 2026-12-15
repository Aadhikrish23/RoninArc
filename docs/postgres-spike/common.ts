// Shared by the cloud and the PC: which collections sync, and the wire format. No database in here.
import { Prisma } from "./generated/client.ts";

export const OID = /^[0-9a-f]{24}$/i;
export const isId = (v: unknown) => typeof v === "string" && OID.test(v);

type Ref = { coll: string; field: string; array?: boolean };
export interface Coll {
  name: string;
  model: string; // Prisma delegate name
  fields: string[]; // scalar columns
  naturalKeys?: string[];
  localOnly?: string[];
  refs?: Ref[];
  merge?: (winner: any, loser: any) => any;
}
const fieldsOf = (e: Record<string, string>) => Object.keys(e);
export const unionIds = (a: string[] = [], b: string[] = []) => [...new Set([...a, ...b])];
const keepGameDbIds = (w: any, l: any) => ({ ...w, ...(w.igdbId == null && l.igdbId != null ? { igdbId: l.igdbId } : {}), ...(w.rawgId == null && l.rawgId != null ? { rawgId: l.rawgId } : {}) });

export const SYNCED: Coll[] = [
  { name: "games", model: "game", fields: fieldsOf(Prisma.GameScalarFieldEnum), naturalKeys: ["igdbId", "rawgId"], localOnly: ["exePath"], merge: keepGameDbIds },
  { name: "collections", model: "collection", fields: fieldsOf(Prisma.CollectionScalarFieldEnum), naturalKeys: ["name"], refs: [{ coll: "games", field: "gameIds", array: true }], merge: (w, l) => ({ ...w, gameIds: unionIds(w.gameIds, l.gameIds) }) },
  { name: "reviews", model: "review", fields: fieldsOf(Prisma.ReviewScalarFieldEnum), naturalKeys: ["gameId"], refs: [{ coll: "games", field: "gameId" }] },
  { name: "notes", model: "note", fields: fieldsOf(Prisma.NoteScalarFieldEnum), refs: [{ coll: "games", field: "gameId" }] },
  { name: "playSessions", model: "playSession", fields: fieldsOf(Prisma.PlaySessionScalarFieldEnum), refs: [{ coll: "games", field: "gameId" }] },
  { name: "activities", model: "activity", fields: fieldsOf(Prisma.ActivityScalarFieldEnum), refs: [{ coll: "games", field: "gameId" }, { coll: "collections", field: "collectionId" }] },
];
export const byName = new Map(SYNCED.map((c) => [c.name, c]));
const META = ["changedAt", "appliedAt", "syncedUpdatedAt"];
const LOCAL_META = ["syncedUpdatedAt"];
const ID_FIELDS = new Set(["_id", "id", "userId", "gameId", "collectionId", "gameIds"]);
const DATE_FIELDS = new Set(["createdAt", "updatedAt", "startedAt", "endedAt", "lastPlayedAt", "changedAt", "appliedAt"]);

// ---- wire format: Mongo extended JSON, as the phones and installed PCs send it today ----
export const unwrap = (v: any): any => {
  if (Array.isArray(v)) return v.map(unwrap);
  if (v && typeof v === "object") {
    if ("$oid" in v) return v.$oid;
    if ("$date" in v) return new Date(typeof v.$date === "object" ? Number(v.$date.$numberLong) : v.$date);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, unwrap(x)]));
  }
  return v;
};
/** wire doc -> DB row fields */
export const fromWire = (coll: Coll, wire: any, userId: string) => {
  const u = unwrap(wire);
  const doc: any = { id: u._id };
  for (const f of coll.fields) {
    if (f === "id" || f === "userId" || META.includes(f) || coll.localOnly?.includes(f)) continue;
    if (u[f] !== undefined) doc[f] = DATE_FIELDS.has(f) && u[f] ? new Date(u[f]) : u[f];
  }
  doc.userId = userId;
  return doc;
};
/** DB row -> wire doc */
export const toWire = (coll: Coll, row: any) => {
  const out: any = { _id: { $oid: row.id } };
  for (const [k, v] of Object.entries(row)) {
    if (k === "id" || LOCAL_META.includes(k) || coll.localOnly?.includes(k) || v === null || v === undefined) continue;
    out[k] = v instanceof Date ? { $date: v.toISOString() } : ID_FIELDS.has(k) ? (Array.isArray(v) ? v.map((x) => ({ $oid: x })) : { $oid: v }) : v;
  }
  return out;
};

export const changedAt = (row: any): Date => {
  const updated = row?.updatedAt ? new Date(row.updatedAt) : new Date(0);
  if (row?.appliedAt && row?.changedAt && +new Date(row.appliedAt) === +updated) return new Date(row.changedAt);
  return updated;
};

