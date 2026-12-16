import express from "express";
import type { Request, Response, NextFunction } from "express";
import authMiddleware from "../auth/authMiddleware";
import * as authServices from "../auth/authService";
import AppError from "../../shared/errors/AppError";
import { isCloud } from "../../shared/runtimeMode";
import { rateLimit } from "../../shared/rateLimit";
import { applyPush, pull } from "./cloudSync";
import { SERVER_TIME_HEADER } from "./syncClock";
import * as localSync from "./localSync";
import * as syncStore from "./syncStore";
import { remoteChangeState } from "./remoteChanges";
import { cloudApiUrl } from "../../shared/runtimeMode";

const PC_PASSWORD_HASH = /^\$2[aby]\$1[0-2]\$[./A-Za-z0-9]{53}$/;

const syncRouter = express.Router();
// When a request reached the cloud (before its body is read): a PC's `clientNow` is compared with this.
syncRouter.use((_req: Request, res: Response, next: NextFunction) => {
  res.locals.receivedAt = new Date();
  next();
});
// Pushes can carry a whole library on first link.
syncRouter.use(express.json({ limit: "15mb" }));

const userId = (req: Request) => String((req as any).user?.id);
const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

if (isCloud()) {
  // A PC creating the cloud account for its existing library keeps its account id.
  syncRouter.post(
    "/register",
    rateLimit({ windowMs: 60 * 60_000, max: 10, message: "Too many sign-ups from this network. Try again later." }),
    wrap(async (req, res) => {
      const { username, displayName, password, passwordHash, email, userId: id } = req.body ?? {};
      if (typeof email !== "string" || !email.trim()) throw new AppError("Email and password are required", 400);
      if (passwordHash !== undefined) {
        // The PC's account keeps its password. The cost is capped: every sign-in pays it.
        if (typeof passwordHash !== "string" || !PC_PASSWORD_HASH.test(passwordHash) || typeof id !== "string") {
          throw new AppError("That password can't be used for a cloud account.", 400);
        }
      } else if (typeof password !== "string") {
        throw new AppError("Email and password are required", 400);
      }
      // PCs before 1.0.3 send only `username`: it's their name, and their handle if it's free here.
      const name = typeof displayName === "string" && displayName.trim() ? displayName : typeof username === "string" ? username : "";
      const data = await authServices.registerUser(name, passwordHash ? "" : password, email, {
        id: typeof id === "string" ? id : undefined,
        passwordHash,
        handle: typeof username === "string" ? username : undefined,
      });
      res.status(201).json({ Status: "Success", Data: data });
    }),
  );
  syncRouter.post(
    "/push",
    authMiddleware,
    wrap(async (req, res) => {
      const result = await applyPush(userId(req), req.body ?? {}, res.locals.receivedAt);
      // The cloud's clock for the PC, beside the answer (the answer's own shape is the wire contract and stays as it was).
      res.set(SERVER_TIME_HEADER, new Date().toISOString());
      res.json(result);
    }),
  );
  syncRouter.get("/pull", authMiddleware, wrap(async (req, res) => res.json(await pull(userId(req), typeof req.query.since === "string" ? req.query.since : undefined))));
} else {
  syncRouter.get("/status", authMiddleware, wrap(async (req, res) => res.json(await localSync.status(userId(req)))));
  // What the open window polls every few seconds: has a sync round written something that came from the cloud? One in-memory counter and
  // one small lookup of the link. `linked` false (or `available` false) tells the window to stop asking.
  syncRouter.get(
    "/changes",
    authMiddleware,
    wrap(async (req, res) => {
      const id = userId(req);
      const available = !!cloudApiUrl();
      res.json({ available, linked: available && (await syncStore.hasLink(id, { needsSignIn: false })), ...remoteChangeState(id) });
    }),
  );
  // The window gained focus: a round now (never more often than every 15 s; the round runs on after this answers).
  syncRouter.post(
    "/soon",
    authMiddleware,
    wrap(async (req, res) => {
      res.status(202).json({ started: await localSync.syncOnFocus(userId(req)) });
    }),
  );
  // The app syncs by itself (a minute apart, and shortly after a change). This runs one cycle right away, for diagnostics and tests; nothing in the UI uses it.
  syncRouter.post(
    "/now",
    authMiddleware,
    wrap(async (req, res) => {
      await localSync.syncNow(userId(req));
      res.json(await localSync.status(userId(req)));
    }),
  );
}

export default syncRouter;
