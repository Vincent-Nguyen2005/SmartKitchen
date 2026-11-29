import { Router } from "express";
import { AuthController } from "../controllers/auth.controller";
import { AuthService } from "../services/auth.service";
import { PrismaClient } from ".prisma/client-auth";
import { createAccountLimiter, type AccountLimiter } from "./account-limit";

/**
 * Credential routes are also limited per account (routes/account-limit.ts; per IP at the gateway). refresh, logout and
 * /me are not credential attempts: the gateway counts them in the normal per-user limit.
 */
export const createAuthRouter = (prisma: PrismaClient, controller = new AuthController(new AuthService(prisma)), limiter: AccountLimiter = createAccountLimiter()): Router => {
  const router = Router();

  router.post("/register", limiter.guard("register"), controller.register);
  router.post("/verify-otp", limiter.guard("otp"), controller.verifyOtp);
  router.post("/resend-otp", limiter.guard("otp"), controller.resendOtp);
  router.post("/password-reset/request", limiter.guard("password-reset"), controller.requestPasswordReset);
  router.post("/password-reset/verify", limiter.guard("password-reset"), controller.verifyPasswordResetCode);
  router.post("/password-reset/confirm", limiter.guard("password-reset"), controller.confirmPasswordReset);
  router.post("/login", limiter.guard("login"), (request, response, next) => {
    // A successful sign-in clears the account window (earlier typos do not count against the next session).
    response.on("finish", () => { if (response.statusCode === 200) limiter.reset("login", request.body?.email); });
    next();
  }, controller.login);
  router.post("/google", controller.google);
  router.post("/refresh", controller.refresh);
  router.post("/logout", controller.logout);
  router.get("/me", controller.me);
  router.patch("/me", controller.updateMe);

  return router;
};

export default createAuthRouter;
