// Read-only diagnosis for the cutover dry run. Prints only types, lengths and counts, never values.
// Usage (PowerShell, in E:\RoninArc\backend): node scripts/diag-ids.mjs $atlas test 69382aa7a647d4f8ec7b9662
// Temporary: delete after the cutover question is settled.
import { MongoClient, ObjectId } from "mongodb";

const [uri, dbName, docId] = process.argv.slice(2);
if (!uri || !dbName) {
  console.error("usage: node scripts/diag-ids.mjs <uri> <db> [gamelibraries _id]");
  process.exit(2);
}
const HEX = /^[0-9a-fA-F]{24}$/;
const shape = (v) => {
  if (v === undefined) return "missing";
  if (v === null) return "null";
  if (v instanceof ObjectId) return "ObjectId";
  if (typeof v === "string") return HEX.test(v) ? "string(24-hex)" : `string(len ${v.length}, ${v.length === 0 ? "empty" : /^[0-9]+$/.test(v) ? "digits" : /^[0-9a-f-]{36}$/i.test(v) ? "uuid-like" : "other"})`;
  return typeof v === "object" ? `object(${v.constructor?.name ?? "?"})` : typeof v;
};

const client = new MongoClient(uri, { readPreference: "secondaryPreferred", serverSelectionTimeoutMS: 20000 });
try {
  await client.connect();
  const db = client.db(dbName);
  const users = new Set((await db.collection("users").find({}, { projection: { _id: 1 } }).toArray()).map((u) => String(u._id)));
  console.log(`users: ${users.size}`);
  for (const { name } of await db.listCollections().toArray()) {
    const counts = {};
    let orphans = 0;
    for await (const d of db.collection(name).find({}, { projection: { userId: 1 } })) {
      if (!("userId" in d) && name === "users") continue;
      const s = shape(d.userId);
      counts[s] = (counts[s] ?? 0) + 1;
      if ((s === "ObjectId" || s === "string(24-hex)") && !users.has(String(d.userId).toLowerCase())) orphans++;
    }
    if (Object.keys(counts).length) console.log(`${name}: userId shapes ${JSON.stringify(counts)}; pointing at no existing user: ${orphans}`);
  }
  // Games written by an old schema with "userid" (lower-case) instead of "userId".
  const legacy = { shapes: {}, owners: new Set(), matchUser: 0, noUser: 0, withIgdbId: 0, dates: [] };
  for await (const d of db.collection("gamelibraries").find({ userId: { $exists: false } })) {
    const s = shape(d.userid);
    legacy.shapes[s] = (legacy.shapes[s] ?? 0) + 1;
    if (s === "ObjectId" || s === "string(24-hex)") {
      const id = String(d.userid).toLowerCase();
      legacy.owners.add(id);
      if (users.has(id)) legacy.matchUser++;
      else legacy.noUser++;
    }
    if (d.igdbId != null) legacy.withIgdbId++;
    if (d.createdAt instanceof Date) legacy.dates.push(d.createdAt.toISOString().slice(0, 10));
  }
  legacy.dates.sort();
  console.log(`games without userId: "userid" shapes ${JSON.stringify(legacy.shapes)}; distinct owners ${legacy.owners.size}; owner is an existing user: ${legacy.matchUser}; owner has no account: ${legacy.noUser}; with igdbId: ${legacy.withIgdbId}; created ${legacy.dates[0] ?? "?"} to ${legacy.dates.at(-1) ?? "?"}`);
  // Does any other collection use a lower-case "userid"?
  for (const { name } of await db.listCollections().toArray()) {
    const n = await db.collection(name).countDocuments({ userid: { $exists: true } });
    if (n) console.log(`${name}: ${n} document(s) have a lower-case "userid" field`);
  }
  if (docId && HEX.test(docId)) {
    const d = await db.collection("gamelibraries").findOne({ _id: new ObjectId(docId) });
    if (!d) console.log("that document was not found");
    else {
      console.log(`document ${docId}: userId is ${shape(d.userId)}`);
      console.log(`its fields: ${Object.keys(d).sort().join(", ")}`);
      console.log(`created: ${d.createdAt instanceof Date ? d.createdAt.toISOString().slice(0, 10) : shape(d.createdAt)}, updated: ${d.updatedAt instanceof Date ? d.updatedAt.toISOString().slice(0, 10) : shape(d.updatedAt)}`);
    }
  }
} finally {
  await client.close();
}
