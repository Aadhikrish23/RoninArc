import { db } from "../../db/client";
import { newId } from "../../db/ids";
import { workspaceIdFor } from "../../db/workspace";
import { isUniqueViolation } from "../auth/userStore";

/** Sync's own small tables: this PC's link to the cloud, "sync was asked for" intents, and the cloud's per-user daily AI count. */

export type LinkRow = NonNullable<Awaited<ReturnType<typeof findLink>>>;

export const findLink = (userId: string) => db().syncLink.findUnique({ where: { userId } });

export const hasLink = async (userId: string, where: { needsSignIn?: boolean } = {}) =>
  (await db().syncLink.count({ where: { userId, ...where } })) > 0;

export const updateLink = (id: string, data: Record<string, unknown>) => db().syncLink.updateMany({ where: { id }, data });

export const deleteLinks = (userId: string) => db().syncLink.deleteMany({ where: { userId } });

/** The accounts on this PC that sync (the scheduler visits each). */
export const syncingUserIds = async () => (await db().syncLink.findMany({ where: { needsSignIn: false }, select: { userId: true } })).map((l) => l.userId);

/** This PC's session with the cloud for an account: created, or renewed (a new sign-in clears "needs sign in"). */
export async function saveLink(
  userId: string,
  cloud: { cloudUrl: string; username: string; email: string | null },
  tokens: { accessToken: string; refreshToken: string },
): Promise<void> {
  const data = { cloudUrl: cloud.cloudUrl, cloudUsername: cloud.username, cloudEmail: cloud.email, ...tokens, needsSignIn: false, lastError: null };
  const renew = () => db().syncLink.updateMany({ where: { userId }, data });
  if ((await renew()).count > 0) return;
  try {
    await db().syncLink.create({ data: { id: newId(), userId, workspaceId: await workspaceIdFor(userId), ...data, cursor: null } });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    await renew(); // two requests linked at once
  }
}

export const findIntent = (userId: string) => db().syncIntent.findUnique({ where: { userId } });

/** "Sync with my other devices" was asked for: remembered, waiting for internet (attention null). Keeps what an earlier ask recorded. */
export async function ensureIntent(userId: string): Promise<void> {
  try {
    if ((await db().syncIntent.count({ where: { userId } })) > 0) return;
    await db().syncIntent.create({ data: { id: newId(), userId, workspaceId: await workspaceIdFor(userId), attention: null } });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
  }
}

export const setIntent = (userId: string, data: { attention: string | null; message: string | null }) => db().syncIntent.updateMany({ where: { userId }, data });

export const deleteIntents = (userIds: string[]) => db().syncIntent.deleteMany({ where: { userId: { in: userIds } } });

/** Intents still waiting for internet (no attention needed): the scheduler retries them. */
export const waitingIntentUserIds = async () => (await db().syncIntent.findMany({ where: { attention: null }, select: { userId: true } })).map((i) => i.userId);

/** Counts one more use for the user today (UTC) and returns the new count. One statement, so requests at once don't lose counts. */
export async function countUse(userId: string, kind: string, day: string): Promise<number> {
  const rows: { count: number }[] = await db().$queryRawUnsafe(
    `INSERT INTO roninarc.daily_usages (id, user_id, workspace_id, day, kind, count) VALUES ($1, $2, $3, $4, $5, 1)
     ON CONFLICT (user_id, kind, day) DO UPDATE SET count = roninarc.daily_usages.count + 1 RETURNING count`,
    newId(),
    userId,
    await workspaceIdFor(userId),
    day,
    kind,
  );
  return Number(rows[0].count);
}
