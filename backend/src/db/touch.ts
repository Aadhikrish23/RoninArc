import { pcNow } from "../shared/clock";

/** Stamps `updatedAt` on a user edit. Synced models have no @updatedAt, so every user-driven write goes through this. */
export function touch<T>(data: T): T & { updatedAt: Date } {
  return { ...data, updatedAt: pcNow() };
}
