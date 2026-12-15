import crypto from "node:crypto";
import path from "node:path";
import { MONGO_URL } from "../env";
import { cloudSql, pcSql } from "./sql";

// The backend's own driver (a mongoose dependency), so the tests add no package.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { MongoClient, ObjectId } = require(path.resolve(__dirname, "../../backend/node_modules/mongodb"));

/** The PC backend's database in the e2e run (see playwright.config.ts). */
const PC_DB = "RoninArc_e2e";

/**
 * Makes an account look like one created on a PC before email sign-in: no email and no display
 * name, only its old (internal) username. Returns that username.
 */
export async function makeLegacyPcAccount(email: string): Promise<string> {
  const [user] = await pcSql(`select id, username from roninarc.users where lower(email) = $1`, [email.toLowerCase()]);
  if (!user) throw new Error(`no PC account with ${email}`);
  const client = new MongoClient(MONGO_URL);
  try {
    await client.connect();
    // Sign-up starts a first sync in the background; let it finish, or it would bring the email back.
    const links = client.db(PC_DB).collection("synclinks");
    const userId = new ObjectId(user.id as string);
    for (let i = 0; i < 50; i++) {
      const l = await links.findOne({ userId });
      if (!l || l.lastSyncAt) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    await pcSql(`update roninarc.users set email = null, display_name = null where id = $1`, [user.id]);
    // Accounts that old never had a cloud account: drop the link made at sign-up, or a sync would bring the email back.
    await links.deleteMany({ userId });
    return user.username as string;
  } finally {
    await client.close();
  }
}

/** Makes a game look untouched for this many days: added, and marked Playing, that long ago. */
export async function ageGame(gameId: string, days: number) {
  const then = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  // The game and its activity entries are rows in PostgreSQL.
  await pcSql(`update roninarc.games set created_at = $2 where id = $1`, [gameId, then.toISOString()]);
  await pcSql(`update roninarc.activities set created_at = $2 where game_id = $1`, [gameId, then.toISOString()]);
}

/** A collection written straight into the table, as a bug or a bypass of the API could (its game ids need not be the user's). */
export const insertCollection = async (dbName: string, c: { userId: string; name: string; gameIds: string[] }): Promise<void> => {
  await sqlFor(dbName)(
    `insert into roninarc.collections (id, user_id, workspace_id, name, game_ids, created_at, updated_at)
     select $1, id, personal_workspace_id, $3, $4::text[], now(), now() from roninarc.users where id = $2`,
    [crypto.randomBytes(12).toString("hex"), c.userId, c.name, c.gameIds],
  );
};

/** An activity written straight into the table, as a bug or a bypass of the API could (even for a game that is not the user's). */
export const insertActivity = async (dbName: string, a: { userId: string; type: string; message: string; gameId: string }): Promise<void> => {
  await sqlFor(dbName)(
    `insert into roninarc.activities (id, user_id, workspace_id, type, message, game_id, created_at, updated_at)
     select $1, id, personal_workspace_id, $3, $4, $5, now(), now() from roninarc.users where id = $2`,
    [crypto.randomBytes(12).toString("hex"), a.userId, a.type, a.message, a.gameId],
  );
};

/** The cloud's database in the e2e run (see playwright.config.ts). */
export const CLOUD_DB = "RoninArc_cloud_e2e";
export const PC_DATABASE = PC_DB;

async function withDb<T>(dbName: string, fn: (db: any, ObjectId: any) => Promise<T>): Promise<T> {
  const client = new MongoClient(MONGO_URL);
  try {
    await client.connect();
    return await fn(client.db(dbName), ObjectId);
  } finally {
    await client.close();
  }
}

/** Names of a collection's indexes (MongoDB). */
export const indexNames = (dbName: string, coll: string): Promise<string[]> =>
  withDb(dbName, async (db) => (await db.collection(coll).indexes()).map((i: any) => i.name as string));

/** The SQL runner for one of the suite's two databases: RoninArc Cloud's (CLOUD_DB) or the PC backend's (anything else). */
const sqlFor = (dbName: string) => (dbName === CLOUD_DB ? cloudSql : pcSql);

/** Names of a PostgreSQL table's indexes (in the roninarc schema) on the PC backend or the cloud. */
export const pgIndexNames = async (dbName: string, table: string): Promise<string[]> =>
  (await sqlFor(dbName)(`select indexname from pg_indexes where schemaname = 'roninarc' and tablename = $1`, [table])).map((r) => r.indexname as string);

/** The stored refresh-token values for an account. */
export const storedRefreshTokens = async (dbName: string, userId: string): Promise<string[]> =>
  (await sqlFor(dbName)(`select token from roninarc.refresh_tokens where user_id = $1`, [userId])).map((r) => r.token as string);

/** A refresh token stored the old way (raw), as accounts had before tokens were hashed. */
export const insertLegacyRefreshToken = async (dbName: string, userId: string, token: string): Promise<void> => {
  await sqlFor(dbName)(
    `insert into roninarc.refresh_tokens (id, user_id, workspace_id, token, expires_at, created_at, updated_at)
     select $1, id, personal_workspace_id, $3, now() + interval '1 day', now(), now() from roninarc.users where id = $2`,
    [crypto.randomBytes(12).toString("hex"), userId, token],
  );
};

/** A play session written straight into the table, as a bug or a bypass of the API could (even for a game that is not the user's). */
export const insertPlaySession = async (
  dbName: string,
  s: { userId: string; gameId: string; startedAt: Date; endedAt?: Date | null; durationMinutes: number },
): Promise<void> => {
  await sqlFor(dbName)(
    `insert into roninarc.play_sessions (id, user_id, workspace_id, game_id, started_at, ended_at, duration_minutes, created_at, updated_at)
     select $1, id, personal_workspace_id, $3, $4, $5, $6, now(), now() from roninarc.users where id = $2`,
    [crypto.randomBytes(12).toString("hex"), s.userId, s.gameId, s.startedAt.toISOString(), (s.endedAt ?? null)?.toISOString() ?? null, s.durationMinutes],
  );
};

/** Writes a document straight into a collection, as a bug or a bypass of the API could. Ids may be hex strings. */
export const insertRaw = (dbName: string, coll: string, doc: Record<string, any>): Promise<void> =>
  withDb(dbName, async (db, ObjectId) => {
    const fix = (v: any): any =>
      typeof v === "string" && /^[0-9a-f]{24}$/.test(v) ? new ObjectId(v) : Array.isArray(v) ? v.map(fix) : v;
    await db.collection(coll).insertOne(Object.fromEntries(Object.entries(doc).map(([k, v]) => [k, fix(v)])));
  });
