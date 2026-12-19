import { AsyncLocalStorage } from "node:async_hooks";
import { db, onDbClose, type Db } from "./client";
import { newId } from "./ids";

/** A Prisma client or the transaction client of `db().$transaction(async (tx) => ...)`. */
type Tx = Pick<Db, "workspace" | "user">;

/**
 * Makes a user's personal workspace and points the user at it. Call it inside the transaction that creates the user (the user row
 * must exist by then), so an account never exists without its workspace. Returns the workspace id.
 */
export async function createPersonalWorkspace(tx: Tx, userId: string, name: string): Promise<string> {
  const id = newId();
  await tx.workspace.create({ data: { id, name: name || "Personal", ownerUserId: userId } });
  await tx.user.updateMany({ where: { id: userId }, data: { personalWorkspaceId: id } });
  return id;
}

const cache = new Map<string, string>();
const inFlight = new Map<string, Promise<string>>();

/** Forgets every remembered workspace id. `closeDb()` calls it; so do callers that delete or re-id an account. */
export function clearWorkspaceCache(): void {
  cache.clear();
  inFlight.clear();
}
onDbClose(clearWorkspaceCache);

/** Forgets one user's remembered workspace id (their account was deleted or moved to another id). */
export function forgetWorkspace(userId: string): void {
  cache.delete(userId);
  inFlight.delete(userId);
}

async function lookup(userId: string): Promise<string> {
  const user = await db().user.findUnique({ where: { id: userId }, select: { personalWorkspaceId: true, displayName: true, username: true } });
  if (!user) throw new Error("User not found");
  if (user.personalWorkspaceId) return user.personalWorkspaceId;
  // An account from before workspaces: it gets its own now.
  return db().$transaction(async (tx) => {
    const again = await tx.user.findUnique({ where: { id: userId }, select: { personalWorkspaceId: true } });
    if (again?.personalWorkspaceId) return again.personalWorkspaceId;
    return createPersonalWorkspace(tx, userId, user.displayName || user.username);
  });
}

/** Says which workspace a user's new rows go to, for a host that owns the workspaces. */
export type WorkspaceProvider = (userId: string) => string | Promise<string>;

let provider: WorkspaceProvider | null = null;

/** Replaces the `users` table lookup (and its cache); `null` goes back to it. */
export function useWorkspaceProvider(next: WorkspaceProvider | null): void {
  provider = next;
}

const context = new AsyncLocalStorage<string>();

/** Runs `fn` (one request or one job) in this workspace; `contextWorkspaceProvider` answers with it. */
export const runInWorkspace = <T>(workspaceId: string, fn: () => T): T => context.run(workspaceId, fn);

/**
 * The key for something remembered in memory about a person (a conversation, an undo history). Inside `runInWorkspace`
 * it carries the workspace too, so what was said in one workspace never shows in another. Standalone: the user id.
 */
export const scopedKey = (userId: string): string => {
  const workspaceId = context.getStore();
  return workspaceId ? `${workspaceId}:${userId}` : userId;
};

export const contextWorkspaceProvider: WorkspaceProvider = () => {
  const workspaceId = context.getStore();
  if (!workspaceId) throw new Error("No workspace for this call: run it inside runInWorkspace()");
  return workspaceId;
};

/**
 * The id of the user's personal workspace, which every row they own carries in `workspace_id`. Remembered per process, and
 * several callers asking at once share one lookup (and so one new workspace for an account that had none).
 */
export function workspaceIdFor(userId: string): Promise<string> {
  if (provider) return new Promise((resolve) => resolve(provider!(userId)));
  const known = cache.get(userId);
  if (known) return Promise.resolve(known);
  let pending = inFlight.get(userId);
  if (!pending) {
    pending = lookup(userId)
      .then((id) => {
        // Only if the cache was not cleared (or the database closed) meanwhile.
        if (inFlight.get(userId) === pending) cache.set(userId, id);
        return id;
      })
      .finally(() => {
        if (inFlight.get(userId) === pending) inFlight.delete(userId);
      });
    inFlight.set(userId, pending);
  }
  return pending;
}
