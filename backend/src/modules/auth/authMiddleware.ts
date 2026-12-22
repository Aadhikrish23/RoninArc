import type { Request, Response, NextFunction, RequestHandler } from "express";
import jwt from "jsonwebtoken";
import AppError from "../../shared/errors/AppError";
import { moduleLogger } from "../../shared/logging/logger";
import { attachUserToRequestContext } from "../../shared/logging/requestLogger";
import { isCloud } from "../../shared/runtimeMode";
import { get } from "../../shared/config";
import { tokensValidAfter } from "./tokenCutoff";

const log = moduleLogger("auth");
interface JwtPayload {
  id: string;
  name: string;
  iat?: number;
}

const ownTokens = (req: Request, res: Response, next: NextFunction) => {
  

  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
  
    return next(new AppError("Not authenticated", 401));
  }

  const token = authHeader.split(" ")[1];
 

  const JWT_SECRET = get("JWT_SECRET");
 

  if (!JWT_SECRET) {
    
    return next(new AppError("Server config error: JWT_SECRET missing", 500));
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET) as JwtPayload;
   

    const id = payload.id;
    const name = payload.name;

    req.user = { id, name };
    attachUserToRequestContext(id);
    if (!isCloud()) return next();
    // Cloud: tokens from before a password change or reset no longer work.
    tokensValidAfter(id)
      .then((cutoff) => (cutoff && (payload.iat ?? 0) * 1000 < cutoff ? next(new AppError("Invalid or expired token", 401)) : next()))
      .catch(next);
  } catch (error) {
    log.debug({ reason: error instanceof Error ? error.name : "unknown" }, "JWT verification failed");
    return next(new AppError("Invalid or expired token", 401));
  }
};

let authenticator: RequestHandler = ownTokens;

/** A host that signs people in itself sets `req.user` with its own check; `null` goes back to this app's tokens. */
export function useAuthenticator(next: RequestHandler | null): void {
  authenticator = next ?? ownTokens;
}

/** What every route mounts: looks the check up per request, so it can be replaced after the routes are built. */
const authMiddleware = (req: Request, res: Response, next: NextFunction) => authenticator(req, res, next);

export default authMiddleware;
