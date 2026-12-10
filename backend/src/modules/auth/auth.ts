import express from "express";
import type { Request, Response, NextFunction } from "express";
import authcontroller from "./authcontroller";
import authMiddleware from "./authMiddleware";
import { rateLimit } from "../../shared/rateLimit";
import usermodel from "./models/User";
import AppError from "../../shared/errors/AppError";
import { cloudApiUrl, isCloud } from "../../shared/runtimeMode";
import { requestPasswordReset } from "./passwordReset";
import { cloudError, cloudHttp } from "../sync/localSync";

const authRouter = express.Router();
authRouter.get("/me", authMiddleware, authcontroller.getCurrentUser);
authRouter.post("/register", authcontroller.registerUser);

authRouter.post("/login", authcontroller.loginUser);

authRouter.post("/refresh", authcontroller.refreshToken);

authRouter.post("/logout", authcontroller.logoutUser);
// Signed in and want a new password: no need to know the current one. The link goes to the
// account's own email, and opening it proves it is them (same page and rules as "Forgot password").
authRouter.post(
  "/password-link",
  authMiddleware,
  rateLimit({ windowMs: 15 * 60_000, max: 5, message: "Too many requests. Try again in a few minutes.", key: (req) => String((req as any).user?.id) }),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user: any = await usermodel.findById((req as any).user?.id).lean();
      if (!user) throw new AppError("User not found", 404);
      if (!user.email) throw new AppError("Add an email to your account first; the link is sent there.", 400);
      if (isCloud()) {
        await requestPasswordReset(user.email);
      } else {
        if (!cloudApiUrl()) throw new AppError("Changing the password by email needs RoninArc Cloud, which isn't set up in this build.", 503);
        try {
          await cloudHttp(10_000).post("/auth/forgot-password", { identifier: user.email });
        } catch (error) {
          throw cloudError(error, "Couldn't ask RoninArc Cloud for a link.");
        }
      }
      const [name, domain] = String(user.email).split("@");
      res.json({ Status: "Success", Message: `We emailed a link to ${name.slice(0, 2)}***@${domain}. Open it to set a new password.` });
    } catch (error) {
      next(error);
    }
  },
);
authRouter.patch(
  "/change-password",
  authMiddleware,
  authcontroller.changePassword,
);
// An account from before email sign-in adds its email (password-confirmed).
authRouter.patch(
  "/email",
  authMiddleware,
  rateLimit({ windowMs: 15 * 60_000, max: 10, message: "Too many tries. Wait a few minutes.", key: (req) => String((req as any).user?.id) }),
  authcontroller.setEmail,
);
authRouter.patch("/name", authMiddleware, authcontroller.setName);
authRouter.delete("/account", authMiddleware, authcontroller.deleteAccount);
authRouter.post("/logout-all", authMiddleware, authcontroller.logoutAllDevices);

export default authRouter;
