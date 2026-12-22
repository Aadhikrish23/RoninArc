import express from "express";
import authMiddleware from "../modules/auth/authMiddleware";
import providerController from "../modules/providers/providerController";
import ProviderRegistry from "../modules/providers/shared/ProviderRegistry";
import { contextWorkspaceProvider, runInWorkspace } from "../db/workspace";
import AppError from "../shared/errors/AppError";
import type { ModuleContext } from "./contract";

export const RESYNC_JOB = "provider-resync";

interface ResyncPayload {
  workspaceId: string;
  userId: string;
  providerId: string;
}

/**
 * Re-reading a linked store's library as a `ctx.jobs` job. Returns a function that waits for runs in progress.
 * Runs for one person and store queue up: two at once would see each other's half-written ownership list.
 */
export function registerResync(ctx: ModuleContext): () => Promise<void> {
  const queues = new Map<string, Promise<unknown>>();

  ctx.jobs.handle(RESYNC_JOB, async (payload) => {
    const { workspaceId, userId, providerId } = payload as ResyncPayload;
    const key = `${workspaceId}:${userId}:${providerId}`;
    const run = (queues.get(key) ?? Promise.resolve()).then(() =>
      // A job runs outside any request: `forEachWorkspace` is how the database learns whose rows it may see.
      ctx.db.forEachWorkspace(async (ws) => {
        if (ws !== workspaceId) return;
        await runInWorkspace(ws, async () => {
          const provider = ProviderRegistry.get(providerId);
          if ((await provider.getStatus(userId)).connected) await provider.resync(userId, {});
        });
      }),
    );
    const tail = run.catch(() => undefined);
    queues.set(key, tail);
    void tail.then(() => queues.get(key) === tail && queues.delete(key));
    await run;
  });

  return async () => void (await Promise.all(queues.values()));
}

/** Linked stores. Connecting one needs the desktop sign-in window and reading this PC's games needs a PC: standalone only. */
export function providerRouter(ctx: ModuleContext): express.Router {
  const router = express.Router();
  router.use(authMiddleware);
  router.get("/:providerId/status", providerController.getStatus);
  router.delete("/:providerId/disconnect", providerController.disconnect);
  router.post("/:providerId/resync", async (req, res, next) => {
    try {
      const providerId = String(req.params.providerId);
      const provider = ProviderRegistry.get(providerId);
      if (!(await provider.getStatus(req.user.id)).connected) throw new AppError("This store account is not connected.", 400);
      const workspaceId = contextWorkspaceProvider(req.user.id) as string;
      const payload: ResyncPayload = { workspaceId, userId: req.user.id, providerId };
      await ctx.jobs.enqueue(RESYNC_JOB, payload);
      res.status(202).json({ Status: "Success", Data: { queued: true } });
    } catch (error) {
      next(error);
    }
  });
  return router;
}
