import type { PrismaClient } from "../generated/prisma/client";

/** The database has no TTL indexes (Mongo did); this does their job. */
const TOMBSTONE_KEEP_DAYS = 90;
const HOUR_MS = 60 * 60 * 1000;

type Runner = Pick<PrismaClient, "$executeRawUnsafe">;

/** Deletes expired refresh tokens, password resets and link codes, and tombstones older than 90 days. Returns rows removed per table. */
export async function purgeExpired(client: Runner, now: Date = new Date()): Promise<Record<string, number>> {
  const tombstoneCutoff = new Date(now.getTime() - TOMBSTONE_KEEP_DAYS * 86_400_000);
  const purge = (table: string, column: string, before: Date) =>
    client.$executeRawUnsafe(`DELETE FROM roninarc.${table} WHERE ${column} < $1::timestamptz`, before.toISOString());
  // One after another: on PGlite there is a single connection anyway.
  const result: Record<string, number> = {};
  result.refresh_tokens = await purge("refresh_tokens", "expires_at", now);
  result.password_resets = await purge("password_resets", "expires_at", now);
  result.link_codes = await purge("link_codes", "expires_at", now);
  result.tombstones = await purge("tombstones", "deleted_at", tombstoneCutoff);
  return result;
}

/** Runs `purgeExpired` now and every hour. A failed run is reported and tried again next hour; it never throws. */
export function startCleanup(
  client: Runner,
  onError: (error: unknown) => void = (error) => console.error("Expiry cleanup failed", error),
): NodeJS.Timeout {
  const run = () => {
    purgeExpired(client).catch(onError);
  };
  run();
  const timer = setInterval(run, HOUR_MS);
  timer.unref();
  return timer;
}
