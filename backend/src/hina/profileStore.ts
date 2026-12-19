import { db } from "../db/client";
import { contextWorkspaceProvider } from "../db/workspace";
import { providersFromJson, type ProfileStore } from "../modules/profile/profileStore";

/** The workspace of the request, tool call or job being served. */
const workspace = (userId: string) => contextWorkspaceProvider(userId) as string;

interface Row {
  providers: unknown;
  display_name: string | null;
}

async function row(userId: string): Promise<Row | undefined> {
  const rows = await db().$queryRawUnsafe<Row[]>(
    `SELECT providers, display_name FROM roninarc.profile WHERE workspace_id = $1::uuid AND user_id = $2::uuid`,
    workspace(userId),
    userId,
  );
  return rows[0];
}

/** One statement each, as on the `users` table: two writers never overwrite each other's stores. */
const upsert = (userId: string, key: string, value: object, merge: boolean) =>
  db().$executeRawUnsafe(
    `INSERT INTO roninarc.profile (workspace_id, user_id, providers) VALUES ($1::uuid, $2::uuid, jsonb_build_object($3::text, $4::jsonb))
     ON CONFLICT (workspace_id, user_id) DO UPDATE SET
       providers = jsonb_set(profile.providers, ARRAY[$3]::text[], ${merge ? "COALESCE(profile.providers -> $3::text, '{}'::jsonb) || $4::jsonb" : "$4::jsonb"}),
       updated_at = now()`,
    workspace(userId),
    userId,
    key,
    JSON.stringify(value),
  );

export const hinaProfileStore: ProfileStore = {
  readProviders: async (userId) => providersFromJson((await row(userId))?.providers),
  setProvider: async (userId, key, value) => void (await upsert(userId, key, value, false)),
  patchProvider: async (userId, key, patch) => void (await upsert(userId, key, patch, true)),
  clearProvider: async (userId, key) =>
    void (await db().$executeRawUnsafe(
      `UPDATE roninarc.profile SET providers = providers - $3::text, updated_at = now() WHERE workspace_id = $1::uuid AND user_id = $2::uuid`,
      workspace(userId),
      userId,
      key,
    )),
  displayName: async (userId) => (await row(userId))?.display_name?.trim() ?? "",
  setDisplayName: async (userId, name) =>
    void (await db().$executeRawUnsafe(
      `INSERT INTO roninarc.profile (workspace_id, user_id, display_name) VALUES ($1::uuid, $2::uuid, $3)
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET display_name = EXCLUDED.display_name, updated_at = now()`,
      workspace(userId),
      userId,
      name,
    )),
};
