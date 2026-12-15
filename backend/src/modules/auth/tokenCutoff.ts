import { db } from "../../db/client";
import { isId } from "../../db/ids";

/**
 * In the cloud, a password change or reset signs every device out at once: access tokens
 * issued before it stop working too, not just refresh tokens (a stolen token dies with the
 * reset). The cutoff is cached briefly per user; the cloud runs as one instance, so a change
 * here clears the cache straight away.
 */
const cache = new Map<string, { cutoff: number; until: number }>();
const TTL_MS = 60_000;

export async function tokensValidAfter(userId: string): Promise<number> {
  const hit = cache.get(userId);
  if (hit && hit.until > Date.now()) return hit.cutoff;
  const user = isId(userId) ? await db().user.findUnique({ where: { id: userId }, select: { tokensValidAfter: true } }) : null;
  const cutoff = user?.tokensValidAfter ? user.tokensValidAfter.getTime() : 0;
  cache.set(userId, { cutoff, until: Date.now() + TTL_MS });
  return cutoff;
}

/** Every token issued before now stops working (password changed, reset, "log out everywhere"). */
export async function cutOffTokens(userId: string) {
  // Whole seconds, like a JWT's `iat`: a token issued in this same second still works.
  const now = new Date(Math.floor(Date.now() / 1000) * 1000);
  if (isId(userId)) await db().user.updateMany({ where: { id: String(userId) }, data: { tokensValidAfter: now } });
  cache.delete(String(userId));
}
