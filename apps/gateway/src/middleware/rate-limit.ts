import rateLimit from "express-rate-limit";
import type { Request, Response } from "express";
import { performanceConfig } from "../config/performance";
import { verifyAccessToken } from "./authenticate";

/**
 * Rate limits (express-rate-limit, in memory, one window of RATE_LIMIT_WINDOW_MS):
 * - /api (global): a signed-in request counts for its USER (verified access token: `user:<sub>`), up to
 *   USER_RATE_LIMIT_MAX per window; anonymous requests count per IP, up to RATE_LIMIT_MAX. Keying by user matters
 *   because phones behind one Wi-Fi / NAT (and Docker Desktop's port forwarding) reach the gateway from ONE address:
 *   per IP, a family's devices shared a single small bucket.
 * - /api/auth credential calls only (POST login, register, google, verify-otp, resend-otp, password-reset/*) per IP,
 *   up to AUTH_RATE_LIMIT_MAX (auth-service adds a per-account limit on the e-mail: routes/account-limit.ts).
 *   refresh, logout and /me (GET / PATCH) are normal calls in the global limit, per user. The app sends a refresh with
 *   its (possibly expired) access token, whose verified signature still names the user, so it uses that user's bucket
 *   instead of a small per-IP one shared by every device behind the same NAT.
 * - Health checks are never limited.
 * - A limited request gets 429 { error: "RATE_LIMITED", retryAfterSeconds } and a Retry-After header with the
 *   seconds left in the window (the app waits that long, at most a few seconds, and retries once).
 */
const skipHealth = (request: Request): boolean =>
  request.path === "/health" || request.path === "/api/health";

type Limited = Request & { rateLimit?: { resetTime?: Date }; limitUser?: string | null };

/** The request path as routed (decoded, backslashes and repeated slashes collapsed), for the path checks below. */
const pathOf = (request: Request): string => {
  const raw = (request.originalUrl || request.url || "").split("?")[0];
  let decoded = raw;
  try { decoded = decodeURIComponent(raw); } catch { /* malformed: the gateway rejects it later */ }
  return decoded.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
};

/** Session calls where an expired (but genuinely signed) access token still names the user for the limit. */
const SESSION_PATH = /^\/api\/auth\/(refresh|logout)\/?$/i;

/** The verified user id of the request's access token (cached on the request), or null. */
export const limitUserOf = (request: Request, secret: string | null): string | null => {
  const cached = (request as Limited).limitUser;
  if (cached !== undefined) return cached;
  let user: string | null = null;
  const authorization = request.header("authorization")?.trim() ?? "";
  if (secret && /^Bearer\s+\S/i.test(authorization)) {
    try {
      // ignoreExpiration, for the limit key only: a refresh happens because the access token expired. Identity headers
      // are still set only from unexpired tokens (middleware/authenticate.ts) and the refresh itself needs a valid
      // refresh token. The verification is shared with authenticate (one verify per request).
      const payload = verifyAccessToken(request, authorization.replace(/^Bearer\s+/i, ""), secret, SESSION_PATH.test(pathOf(request)));
      if (typeof payload !== "string" && typeof payload.sub === "string" && payload.sub) user = payload.sub;
    } catch {
      user = null;
    }
  }
  (request as Limited).limitUser = user;
  return user;
};

/** Seconds until the request's window resets (at least 1). */
export const retryAfterSeconds = (request: Request, now: number = Date.now()): number => {
  const reset = (request as Limited).rateLimit?.resetTime?.getTime();
  return reset ? Math.max(1, Math.ceil((reset - now) / 1000)) : Math.ceil(performanceConfig.rateLimitWindowMs / 1000);
};

const handler = (request: Request, response: Response): void => {
  const seconds = retryAfterSeconds(request);
  response.setHeader("Retry-After", String(seconds));
  response.status(429).json({ error: "RATE_LIMITED", retryAfterSeconds: seconds });
};

export const createGlobalRateLimiter = (secret: string | null = null) => rateLimit({
  windowMs: performanceConfig.rateLimitWindowMs,
  limit: (request: Request) => (limitUserOf(request, secret) ? performanceConfig.userRateLimitMax : performanceConfig.rateLimitMax),
  keyGenerator: (request: Request) => {
    const user = limitUserOf(request, secret);
    return user ? `user:${user}` : `ip:${request.ip ?? "unknown"}`;
  },
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: skipHealth,
  handler,
});

/** Credential attempts under /api/auth (case-insensitive and trailing-slash tolerant, like Express routing). */
const CREDENTIAL_PATH = /^\/api\/auth\/(login|register|google|verify-otp|resend-otp|password-reset\/(request|verify|confirm))\/?$/i;
export const isCredentialRequest = (request: Request): boolean =>
  request.method.toUpperCase() === "POST" && CREDENTIAL_PATH.test(pathOf(request));

export const createAuthRateLimiter = () => rateLimit({
  windowMs: performanceConfig.rateLimitWindowMs,
  limit: performanceConfig.authRateLimitMax,
  keyGenerator: (request: Request) => `ip:${request.ip ?? "unknown"}`,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  // Only credential attempts count here; refresh, logout and /me are in the per-user global limit.
  skip: (request: Request) => !isCredentialRequest(request),
  handler,
});
