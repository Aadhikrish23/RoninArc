import express from "express";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";
import { closeDb, db, useDb } from "../db/client";
import { setSyncHooks } from "../db/syncHooks";
import { contextWorkspaceProvider, runInWorkspace, useWorkspaceProvider } from "../db/workspace";
import { resetConfigSource, setConfigSource } from "../shared/config";
import { useHostLogger } from "../shared/logging/logger";
import authMiddleware, { useAuthenticator } from "../modules/auth/authMiddleware";
import { profiles, useProfileStore } from "../modules/profile/profileStore";
import AppError from "../shared/errors/AppError";
import library_router from "../modules/library/library";
import igdbRouter from "../modules/igdb/igdb";
import dashboardRouter from "../modules/dashboard/dashboard";
import reviewRouter from "../modules/review/review";
import collectionRoutes from "../modules/collection/collectionRoutes";
import activityRouter from "../modules/activity/activity";
import playSessionRoutes from "../modules/playSession/playSession";
import noteRouter from "../modules/notes/notes";
import recommendationRouter from "../modules/recommendation/recommendation";
import { aiRoutes } from "../modules/ai";
import { useOwnershipKey } from "../modules/providers/epic/epicLibraryService";
import type { HinaModule, ModuleContext } from "./contract";
import { withoutBatching } from "./noBatching";
import { problemErrors, problemResponses } from "./problems";
import { hinaProfileStore } from "./profileStore";
import { providerRouter, registerResync } from "./resync";
import { createTools } from "./tools";

/** Dates travel to Postgres without a zone, so the session must be in UTC whatever the server's own setting is. */
class UtcPool extends pg.Pool {
  constructor(config?: pg.PoolConfig) {
    super({ ...config, options: "-c TimeZone=UTC" });
  }
}

/** What differs from the standalone defaults. AI request logs are files holding what the person typed: none here. */
const FIXED_SETTINGS: Record<string, string> = { AI_LOG: "off" };

/** RoninArc as a Hina module: the same services and routes as the standalone server, on the host's database, identity and jobs. */
export async function createModule(ctx: ModuleContext): Promise<HinaModule> {
  setConfigSource((key) => FIXED_SETTINGS[key] ?? ctx.config[key]);
  useHostLogger(ctx.logger);
  // One database for every device: there is nothing to send deletions to.
  setSyncHooks({ tombstones: false });
  useWorkspaceProvider(contextWorkspaceProvider);
  useProfileStore(hinaProfileStore);
  useOwnershipKey("workspace_id, user_id, catalog_item_id");
  useAuthenticator((req, _res, next) => {
    let who;
    try {
      who = ctx.auth.getAuth(req);
    } catch (error) {
      next(error);
      return;
    }
    req.user = { id: who.userId, name: who.displayName?.trim() ?? "" };
    runInWorkspace(who.workspaceId, next);
  });
  useDb(withoutBatching(new PrismaClient({ adapter: new PrismaPg(ctx.db.createPool(UtcPool), { schema: ctx.db.schema }) })));

  const router = express.Router();
  router.use(problemResponses, authMiddleware);
  // The name for the top bar: the one the person chose in RoninArc, until then the name Hina has for them (empty in development
  // and test identities). Editing it changes it here only, never in Hina.
  router.get("/me", async (req, res, next) => {
    try {
      const chosen = await profiles().displayName(req.user.id);
      res.json({ Status: "Success", Data: { name: chosen || req.user?.name || "" } });
    } catch (error) {
      next(error);
    }
  });
  router.patch("/me", express.json(), async (req, res, next) => {
    try {
      const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
      if (!name || name.length > 60) throw new AppError("Enter a name of up to 60 characters.", 400);
      await profiles().setDisplayName(req.user.id, name);
      res.json({ Status: "Success", Data: { name, displayName: name, email: null } });
    } catch (error) {
      next(error);
    }
  });
  router.use("/game", library_router);
  router.use("/igdb", igdbRouter);
  router.use("/dashboard", dashboardRouter);
  router.use("/review", reviewRouter);
  router.use("/collection", collectionRoutes);
  router.use("/activity", activityRouter);
  router.use("/play-session", playSessionRoutes);
  router.use("/notes", noteRouter);
  router.use("/recommendations", recommendationRouter);
  router.use("/provider", providerRouter(ctx));
  router.use("/ai", aiRoutes);
  router.use(problemErrors);

  const idle = registerResync(ctx);

  return {
    router: router as unknown as HinaModule["router"],
    tools: createTools(ctx),
    async health() {
      try {
        await db().$queryRawUnsafe("SELECT 1");
        return { ok: true };
      } catch {
        return { ok: false };
      }
    },
    async onShutdown() {
      await idle();
      await closeDb();
      useAuthenticator(null);
      useProfileStore(null);
      useOwnershipKey("user_id, catalog_item_id");
      useWorkspaceProvider(null);
      setSyncHooks({ tombstones: true });
      resetConfigSource();
    },
  };
}
