import { isId } from "../../db/ids";
import type { FieldSpec, SyncedCollection } from "./syncCollections";

/**
 * The sync wire format: MongoDB extended JSON, as the phones and the PCs already in the field send and expect it.
 * `{ $oid }` for ids, `{ $date }` for dates, `_changedAt` / `_appliedAt` for the cloud's bookkeeping. Fixed by
 * test/fixtures/sync-wire-mongo.json, captured from the Mongo code before the port. No database in here.
 */

/** Dates go out as the BSON library wrote them: ISO text, without the `.000` of a whole second. */
export const wireDate = (d: Date): { $date: string } => ({ $date: d.toISOString().replace(/\.000Z$/, "Z") });

/** `{$oid}`, `{$date}` and the canonical number wrappers, undone everywhere; dates become Dates, ids strings. */
export function unwrap(v: any): any {
  if (Array.isArray(v)) return v.map(unwrap);
  if (v && typeof v === "object") {
    if (typeof v.$oid === "string") return v.$oid;
    if ("$date" in v) {
      const d = v.$date;
      return new Date(d && typeof d === "object" ? Number(d.$numberLong) : d);
    }
    if ("$numberLong" in v || "$numberInt" in v || "$numberDouble" in v) return Number(v.$numberLong ?? v.$numberInt ?? v.$numberDouble);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, unwrap(x)]));
  }
  return v;
}

const validDate = (v: unknown): Date | undefined => {
  const d = v instanceof Date ? v : typeof v === "string" || typeof v === "number" ? new Date(v) : undefined;
  return d && !Number.isNaN(+d) ? d : undefined;
};

/** Dates inside a JSON column are ISO text there, so a Date from the wire is turned back into text. */
const jsonSafe = (v: any): any => {
  if (v instanceof Date) return Number.isNaN(+v) ? null : v.toISOString();
  if (Array.isArray(v)) return v.map(jsonSafe);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, jsonSafe(x)]));
  return v;
};

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date);

/** One wire value as the column wants it; undefined when it isn't that kind (the column then takes its default). */
function coerce(spec: FieldSpec, v: any): unknown {
  if (v === undefined || v === null) return undefined;
  switch (spec.kind) {
    case "id":
      return isId(v) ? v : undefined;
    case "ids":
      return Array.isArray(v) ? v.filter(isId) : undefined;
    case "string":
      return typeof v === "string" ? v : undefined;
    case "strings":
      return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : undefined;
    case "int":
      return typeof v === "number" && Number.isFinite(v) ? Math.round(v) : undefined;
    case "float":
      return typeof v === "number" && Number.isFinite(v) ? v : undefined;
    case "bool":
      return typeof v === "boolean" ? v : undefined;
    case "date":
      return validDate(v);
    case "json":
      return plain(v) ? jsonSafe(v) : undefined;
  }
}

/**
 * A wire document as row fields: `id`, `userId`, the content columns, `createdAt`, `updatedAt`, and the cloud's
 * `changedAt` / `appliedAt`. Anything the columns don't know is dropped, and so are fields of the wrong type and the
 * this-PC-only ones. `updatedAt` is left undefined when it isn't a date (the caller decides).
 */
export function fromWire(coll: SyncedCollection, wire: any): Record<string, any> {
  const u = unwrap(wire) ?? {};
  const out: Record<string, any> = { id: isId(u._id) ? u._id : undefined, userId: isId(u.userId) ? u.userId : undefined };
  for (const [name, spec] of Object.entries(coll.fields)) {
    if (coll.localOnly?.includes(name)) continue;
    const value = coerce(spec, u[name]);
    if (value !== undefined) out[name] = value;
  }
  out.createdAt = validDate(u.createdAt);
  out.updatedAt = validDate(u.updatedAt);
  out.changedAt = validDate(u._changedAt);
  out.appliedAt = validDate(u._appliedAt);
  return out;
}

/** Empty objects are left out, as the Mongoose models did when saving (`providers: {}`, `artwork.sources: {}`). */
export const minimize = (v: any): any => {
  if (!plain(v)) return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    const m = minimize(x);
    if (plain(m) && Object.keys(m).length === 0) continue;
    out[k] = m;
  }
  return out;
};

/** Marks the ISO-text dates a json column holds (`paths`: `a.b`, `*` for any key) as {$date}. */
function wrapDates(value: any, paths: string[]): any {
  const copy = structuredClone(value);
  const visit = (node: any, parts: string[]) => {
    if (!plain(node)) return;
    const [head, ...rest] = parts;
    for (const key of head === "*" ? Object.keys(node) : [head]) {
      if (!(key in node)) continue;
      if (rest.length) visit(node[key], rest);
      else if (typeof node[key] === "string" && validDate(node[key])) node[key] = wireDate(new Date(node[key]));
    }
  };
  for (const path of paths) visit(copy, path.split("."));
  return copy;
}

/**
 * A row as the wire document: `_id`, `userId`, the content columns (empty ones left out, except the few the old documents
 * carried as `null`), `createdAt`, `updatedAt`, and `_changedAt` / `_appliedAt` when set. Never the this-PC-only fields,
 * the workspace or the PC's sync marker.
 */
export function toWire(coll: SyncedCollection, row: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = { _id: { $oid: row.id }, userId: { $oid: row.userId } };
  for (const [name, spec] of Object.entries(coll.fields)) {
    if (coll.localOnly?.includes(name)) continue;
    const v = row[name];
    if (v === null || v === undefined) {
      if (spec.nullOnWire) out[name] = null;
      continue;
    }
    switch (spec.kind) {
      case "id":
        out[name] = { $oid: v };
        break;
      case "ids":
        out[name] = (v as string[]).map((id) => ({ $oid: id }));
        break;
      case "date":
        out[name] = wireDate(v);
        break;
      case "json": {
        const m = minimize(v);
        if (plain(m) && Object.keys(m).length === 0) break;
        out[name] = spec.dates ? wrapDates(m, spec.dates) : m;
        break;
      }
      default:
        out[name] = v;
    }
  }
  out.createdAt = wireDate(row.createdAt);
  out.updatedAt = wireDate(row.updatedAt);
  if (row.changedAt) out._changedAt = wireDate(row.changedAt);
  if (row.appliedAt) out._appliedAt = wireDate(row.appliedAt);
  return out;
}

const clone = (v: unknown) => (v && typeof v === "object" ? structuredClone(v) : v);

/**
 * The data for writing a row: its id aside, every column of the collection, so that what the row (or the wire document) leaves
 * out is reset to the column's default, as replacing a Mongo document was. Undefined when a required field is missing.
 * `row` carries the camelCase fields (as `fromWire` makes them, or a stored row).
 */
export function rowColumns(
  coll: SyncedCollection,
  row: Record<string, any>,
  system: { userId: string; workspaceId: string },
): Record<string, any> | undefined {
  const data: Record<string, any> = {
    userId: system.userId,
    workspaceId: system.workspaceId,
    createdAt: row.createdAt ?? row.updatedAt,
    updatedAt: row.updatedAt,
    changedAt: row.changedAt ?? null,
    appliedAt: row.appliedAt ?? null,
    syncedUpdatedAt: row.syncedUpdatedAt ?? null,
  };
  for (const [name, spec] of Object.entries(coll.fields)) {
    const v = row[name];
    if (v !== undefined && v !== null) data[name] = v;
    else if (spec.required) return undefined;
    else data[name] = clone(spec.def ?? null);
  }
  return data;
}
