import { AsyncLocalStorage } from "node:async_hooks";

/** The workspace of the current request or job, when whoever starts the backend sets one. */
const context = new AsyncLocalStorage<string>();

/** Runs `fn` (one request or one job) in this workspace. */
export const runInWorkspace = <T>(workspaceId: string, fn: () => T): T => context.run(workspaceId, fn);

export const currentWorkspace = (): string | undefined => context.getStore();

/**
 * The key for something remembered in memory about a person (a conversation, an undo history). Inside `runInWorkspace`
 * it carries the workspace too, so what was said in one workspace never shows in another. Standalone: the user id.
 */
export const scopedKey = (userId: string): string => {
  const workspaceId = context.getStore();
  return workspaceId ? `${workspaceId}:${userId}` : userId;
};
