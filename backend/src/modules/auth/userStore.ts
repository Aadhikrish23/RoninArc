import { db } from "../../db/client";
import { isId } from "../../db/ids";
import { isUniqueViolation } from "../../db/errors";
import { forgetWorkspace } from "../../db/workspace";

/** One account row, as Prisma returns it (`id` is the 24-hex id every other collection's `userId` refers to). */
export type UserRow = NonNullable<Awaited<ReturnType<typeof findUserById>>>;

/** What the app calls this person: their display name, or (older accounts) their username. */
export function displayNameOf(user: { displayName?: string | null; username?: string | null } | null | undefined): string {
  return (user?.displayName || user?.username || "").trim();
}

/** The account with this id; null when there is none or the id is not an id. */
export function findUserById(id: unknown) {
  if (!isId(id)) return Promise.resolve(null);
  return db().user.findUnique({ where: { id } });
}

/**
 * The account with this email, ignoring case (older accounts may have stored it with capitals). The comparison is on
 * lower(email), the same expression the unique index `users_email_unique_ci` is on, so it uses that index.
 */
export async function findUserByEmail(email: string) {
  const rows = await db().$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM roninarc.users WHERE lower(email) = lower($1) LIMIT 1`, email.trim());
  return rows[0] ? findUserById(rows[0].id) : null;
}

/** The account with this internal handle (handles are stored lower-case). */
export function findUserByUsername(username: string) {
  return db().user.findUnique({ where: { username: username.trim().toLowerCase() } });
}

export { isUniqueViolation };

/**
 * Removes the account's own rows: the account, its sign-in tokens and reset links, its personal workspace, and the data it
 * owns that is in Postgres (games, play sessions, notes, reviews, collections, activities, recommendation feedback, Epic ownership, the
 * deletion records sync keeps) in the same transaction as the user row. The records go by plain SQL, with no sync tombstones: the whole account is going, so there is nobody left to tell.
 */
export async function deleteAccountRows(userId: string): Promise<void> {
  if (!isId(userId)) return;
  await db().$transaction(async (tx) => {
    await tx.refreshToken.deleteMany({ where: { userId } });
    await tx.passwordReset.deleteMany({ where: { userId } });
    await tx.$executeRawUnsafe(`DELETE FROM roninarc.games WHERE user_id = $1`, userId);
    await tx.$executeRawUnsafe(`DELETE FROM roninarc.play_sessions WHERE user_id = $1`, userId);
    for (const table of ["notes", "reviews", "collections", "activities", "recommendation_feedbacks"]) {
      await tx.$executeRawUnsafe(`DELETE FROM roninarc.${table} WHERE user_id = $1`, userId);
    }
    await tx.epicOwnership.deleteMany({ where: { userId } });
    await tx.tombstone.deleteMany({ where: { userId } });
    await tx.workspace.deleteMany({ where: { ownerUserId: userId } });
    await tx.user.deleteMany({ where: { id: userId } });
  });
  forgetWorkspace(userId);
}

/* ------------------------------------------------------------------ */
/* Linked game accounts (users.providers, a JSON column)                */
/* ------------------------------------------------------------------ */

export type ProviderKey = "epic" | "steam";

export interface EpicProvider {
  epicAccountId: string;
  displayName: string;
  refreshToken: string;
  accessToken?: string;
  accessTokenExpiresAt?: Date;
  connectedAt?: Date;
  lastSyncAt?: Date;
}

export interface SteamProvider {
  steamId64: string;
  displayName: string;
  connectedAt?: Date;
  lastSyncAt?: Date;
  /** App ids the desktop found in the store session that the Web API hides (free games, demos). */
  extraAppIds?: number[];
}

export interface Providers {
  epic?: EpicProvider;
  steam?: SteamProvider;
}

/** The JSON column keeps dates as ISO strings; the code that reads them wants Dates, as Mongoose gave. */
function reviveDates<T extends Record<string, unknown>>(value: T): T {
  const out: Record<string, unknown> = { ...value };
  for (const [key, v] of Object.entries(out)) {
    if (key.endsWith("At") && typeof v === "string" && !Number.isNaN(Date.parse(v))) out[key] = new Date(v);
  }
  return out as T;
}

/** The user's linked game accounts. A provider that is not linked is absent (never an empty object). */
export async function readProviders(userId: string): Promise<Providers> {
  const user = await findUserById(userId);
  return providersFromJson(user?.providers);
}

/** The stored JSON of linked accounts, as `readProviders` returns it. */
export function providersFromJson(json: unknown): Providers {
  const raw = (json ?? {}) as Record<string, Record<string, unknown> | null>;
  const out: Providers = {};
  if (raw.epic) out.epic = reviveDates(raw.epic) as unknown as EpicProvider;
  if (raw.steam) out.steam = reviveDates(raw.steam) as unknown as SteamProvider;
  return out;
}

/**
 * The three writers below are one SQL statement each, so two of them for the same user (a sync stamping `lastSyncAt` while a
 * token refresh saves a token) never overwrite each other's keys. They do not touch a user that does not exist.
 */

/** Replaces one provider's whole record (connecting). */
export async function setProvider(userId: string, key: ProviderKey, value: object): Promise<void> {
  if (!isId(userId)) return;
  await db().$executeRawUnsafe(
    `UPDATE roninarc.users SET providers = jsonb_set(COALESCE(providers, '{}'::jsonb), ARRAY[$2]::text[], $3::jsonb), updated_at = now() WHERE id = $1`,
    userId,
    key,
    JSON.stringify(value),
  );
}

/** Sets some fields of one provider's record, creating it if needed (a token refresh, a sync time). */
export async function patchProvider(userId: string, key: ProviderKey, patch: object): Promise<void> {
  if (!isId(userId)) return;
  await db().$executeRawUnsafe(
    `UPDATE roninarc.users SET providers = jsonb_set(COALESCE(providers, '{}'::jsonb), ARRAY[$2]::text[], COALESCE(providers -> $2::text, '{}'::jsonb) || $3::jsonb), updated_at = now() WHERE id = $1`,
    userId,
    key,
    JSON.stringify(patch),
  );
}

/** Removes one provider's record (disconnecting). */
export async function clearProvider(userId: string, key: ProviderKey): Promise<void> {
  if (!isId(userId)) return;
  await db().$executeRawUnsafe(`UPDATE roninarc.users SET providers = COALESCE(providers, '{}'::jsonb) - $2::text, updated_at = now() WHERE id = $1`, userId, key);
}

/**
 * A PC account takes the cloud account's id (linking to an existing cloud account): the account row and its personal
 * workspace move to the new id (and so do its games, play sessions, notes, reviews, collections, activities, Epic ownership and sync tombstones), its sign-in tokens are dropped (the app signs in again with new ones). Does nothing if
 * there is no account with the old id.
 */
export async function moveAccountId(from: string, to: string): Promise<void> {
  await db().$transaction(async (tx) => {
    await tx.refreshToken.deleteMany({ where: { userId: from } });
    await tx.$executeRawUnsafe(`UPDATE roninarc.users SET id = $2 WHERE id = $1`, from, to);
    // The rows keep their workspace: it moves with its owner. Games, play sessions, notes, reviews, collections, activities and recommendation feedback are synced
    // records, so their sync marker is cleared (the cloud account has not seen them) and they count as changed.
    await tx.$executeRawUnsafe(`UPDATE roninarc.games SET user_id = $2, synced_updated_at = NULL WHERE user_id = $1`, from, to);
    for (const table of ["play_sessions", "notes", "reviews", "collections", "activities", "recommendation_feedbacks"]) {
      await tx.$executeRawUnsafe(`UPDATE roninarc.${table} SET user_id = $2, synced_updated_at = NULL WHERE user_id = $1`, from, to);
    }
    await tx.$executeRawUnsafe(`UPDATE roninarc.epic_ownerships SET user_id = $2 WHERE user_id = $1`, from, to);
    await tx.$executeRawUnsafe(`UPDATE roninarc.tombstones SET user_id = $2 WHERE user_id = $1`, from, to);
    await tx.workspace.updateMany({ where: { ownerUserId: from }, data: { ownerUserId: to } });
  });
  forgetWorkspace(from);
  forgetWorkspace(to);
}
