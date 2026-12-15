// Run against a copy of RoninArc 2.3.0 (git archive da3437a backend) with a throwaway mongod on :27555; writes wire-fixture.raw.json.
// Output committed as backend/test/fixtures/sync-wire-mongo.json (Task 10: the wire-format contract the Postgres port is tested against).
// Captures the sync wire format from the Mongo-era code (RoninArc 2.3.0, da3437a): what a PC pushes (EJSON of its
// documents), what the cloud answers to a push, and what a pull returns. Output: wire-fixture.json.
import fs from "node:fs";
import mongoose from "mongoose";
import usermodel from "./src/modules/auth/models/User";
import { applyPush, pull } from "./src/modules/sync/cloudSync";
import { SYNCED, forWire } from "./src/modules/sync/syncCollections";
import { Tombstone } from "./src/modules/sync/syncModels";

const { EJSON } = mongoose.mongo.BSON;
const oid = (hex: string) => new mongoose.Types.ObjectId(hex);
const d = (iso: string) => new Date(iso);
const USER = oid("6a0000000000000000000a01");

const G1 = oid("6a0000000000000000000b01"); // a game with every field
const G2 = oid("6a0000000000000000000b02"); // a game with only a title
const G3 = oid("6a0000000000000000000b03"); // a game with a RAWG id only
const C1 = oid("6a0000000000000000000c01");
const C2 = oid("6a0000000000000000000c02");

const T0 = d("2026-12-01T10:00:00.123Z");
const T1 = d("2026-12-02T11:30:45.678Z");
const stamps = { createdAt: T0, updatedAt: T1 };

const cases: Record<string, { label: string; doc: any }[]> = {
  games: [
    {
      label: "full",
      doc: {
        _id: G1, userId: USER, rawgId: 3328, igdbId: 1942, title: "The Witcher 3: Wild Hunt", description: "An open world RPG.",
        tags: ["RPG", "Open World"], styleTags: ["story-rich"],
        artwork: { selectedSource: "igdb", sources: { igdb: "https://images.example.com/igdb/w3.jpg", manual: "https://images.example.com/manual/w3.jpg" } },
        developer: "CD Projekt Red", exePath: "C:\\Games\\W3\\witcher3.exe", custom: true, priorMinutes: 90, lastPlayedAt: d("2026-11-30T20:15:00.000Z"),
        progressStatus: "playing",
        providers: {
          steam: { providerGameId: "292030", providerTitle: "The Witcher 3", owned: true, installed: true, launcher: "steam", installPath: "D:\\Steam\\w3", syncedAt: d("2026-12-01T09:00:00.000Z") },
          epic: { providerGameId: "abc", owned: true, installed: false, namespace: "ns", appName: "Sugar", productSlug: "w3", syncedAt: d("2026-12-01T09:00:01.000Z") },
        },
        provider: "steam", providerGameId: "292030", providerTitle: "The Witcher 3", normalizedTitle: "witcher 3 wild hunt", metadataSyncedAt: d("2026-12-01T09:30:00.000Z"),
        screenshots: ["https://images.example.com/s1.jpg"], trailers: ["https://videos.example.com/t1.mp4"], communityRating: 87.5, criticScore: 92,
        website: "https://thewitcher.com", playtime: 12.5, developers: ["CD Projekt Red"], series: ["The Witcher"], publishers: ["CD Projekt"],
        metadataState: { status: "complete", lastAttempt: d("2026-12-01T09:29:00.000Z"), lastSuccess: d("2026-12-01T09:30:00.000Z"), lastError: "none" },
        ...stamps,
      },
    },
    { label: "minimal", doc: { _id: G2, userId: USER, title: "Just A Title", ...stamps } },
    { label: "rawg-only", doc: { _id: G3, userId: USER, rawgId: 77, title: "Old Game", progressStatus: "completed", criticScore: null, ...stamps } },
  ],
  collections: [
    { label: "full", doc: { _id: C1, userId: USER, name: "Soulslikes", description: "Hard ones", gameIds: [G1, G2], ...stamps } },
    { label: "minimal", doc: { _id: C2, userId: USER, name: "Empty", ...stamps } },
  ],
  reviews: [
    { label: "full", doc: { _id: oid("6a0000000000000000000d01"), userId: USER, gameId: G1, rating: 8.5, reviewText: "Great.", ...stamps } },
    { label: "minimal", doc: { _id: oid("6a0000000000000000000d02"), userId: USER, gameId: G2, rating: 7, ...stamps } },
  ],
  notes: [{ label: "full", doc: { _id: oid("6a0000000000000000000e01"), userId: USER, gameId: G1, content: "Skip the side quests.", ...stamps } }],
  playSessions: [
    {
      label: "full",
      doc: { _id: oid("6a0000000000000000000f01"), userId: USER, gameId: G1, startedAt: d("2026-11-29T18:00:00.000Z"), endedAt: d("2026-11-29T19:30:00.000Z"), durationMinutes: 90, manual: true, precision: "month", ...stamps },
    },
    { label: "open", doc: { _id: oid("6a0000000000000000000f02"), userId: USER, gameId: G2, startedAt: d("2026-11-30T18:00:00.000Z"), ...stamps } },
  ],
  activities: [
    { label: "full", doc: { _id: oid("6a000000000000000000a001"), userId: USER, type: "GAME_ADDED_TO_COLLECTION", message: "Added a game to Soulslikes", gameId: G1, collectionId: C1, ...stamps } },
    { label: "minimal", doc: { _id: oid("6a000000000000000000a002"), userId: USER, type: "GAME_ADDED", message: "Added a game", ...stamps } },
  ],
  feedback: [
    { label: "igdb", doc: { _id: oid("6a000000000000000000a101"), userId: USER, igdbId: 555, title: "Not for me", ...stamps } },
    { label: "rawg", doc: { _id: oid("6a000000000000000000a102"), userId: USER, rawgId: 666, ...stamps } },
  ],
};

async function main() {
  await mongoose.connect("mongodb://127.0.0.1:27555/wire_capture");
  await mongoose.connection.dropDatabase();
  await usermodel.create({ _id: USER, username: "capture", displayName: "Capture", email: "capture@example.com", passwordHash: "x", createdAt: T0 });
  for (const c of SYNCED) await c.model.syncIndexes();

  const out: any = { source: "RoninArc 2.3.0 (da3437a) sync code on MongoDB", pushed: {}, pushResult: {}, pulled: {}, rejected: {}, deletes: {}, userId: String(USER) };

  // 1. What a PC sends: its documents as Mongoose made them, through forWire + EJSON.
  for (const c of SYNCED) {
    const list = cases[c.name];
    await c.model.create(list.map((x) => x.doc), { timestamps: false });
    const raw = await c.model.collection.find({ userId: USER }).sort({ _id: 1 }).toArray();
    out.pushed[c.name] = raw.map((r) => EJSON.serialize(forWire(c, r)));
    out.pushed[`${c.name}__raw_keys_with_exe`] = raw.map((r) => Object.keys(r));
  }
  // The cloud starts empty.
  for (const c of SYNCED) await c.model.collection.deleteMany({});

  // 2. What the cloud answers to that push.
  const pushed: Record<string, any[]> = {};
  for (const c of SYNCED) pushed[c.name] = out.pushed[c.name];
  const result = await applyPush(String(USER), { changes: pushed, deletes: [] });
  out.pushResult = JSON.parse(JSON.stringify(result));

  // 3. What a pull returns.
  const pulled: any = await pull(String(USER));
  out.pulled = JSON.parse(JSON.stringify(pulled));

  // 4. A stale push: the cloud keeps its newer copy and sends it back.
  const stale = JSON.parse(JSON.stringify(out.pushed.games[0]));
  stale.updatedAt = { $date: "2020-01-01T00:00:00.000Z" };
  const staleResult = await applyPush(String(USER), { changes: { games: [stale], collections: [JSON.parse(JSON.stringify(out.pushed.collections[0])) ].map((x) => ({ ...x, updatedAt: { $date: "2020-01-01T00:00:00.000Z" } })) }, deletes: [] });
  out.rejected = JSON.parse(JSON.stringify(staleResult));

  // 5. A delete: what a PC sends (its tombstone) and what the cloud hands out.
  const del = await applyPush(String(USER), { changes: {}, deletes: [{ coll: "notes", id: "6a0000000000000000000e01", deletedAt: new Date(Date.now() + 1000).toISOString() }] });
  out.deletes.pushResult = JSON.parse(JSON.stringify(del));
  const afterDelete: any = await pull(String(USER));
  out.deletes.pulled = JSON.parse(JSON.stringify(afterDelete.deletes));

  // 6. A natural-key merge: the same game added on another device under a new id.
  const twin = JSON.parse(JSON.stringify(out.pushed.games[0]));
  twin._id = { $oid: "6a0000000000000000000b99" };
  twin.updatedAt = { $date: new Date(Date.now() + 5000).toISOString() };
  const merged = await applyPush(String(USER), { changes: { games: [twin] }, deletes: [] });
  out.merged = JSON.parse(JSON.stringify(merged));
  const afterMerge: any = await pull(String(USER));
  out.mergedGame = afterMerge.changes.games.find((g: any) => g._id.$oid === "6a0000000000000000000b01");

  void Tombstone;
  fs.writeFileSync("wire-fixture.raw.json", JSON.stringify(out, null, 2));
  await mongoose.disconnect();
  console.log("captured", Object.keys(out));
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
