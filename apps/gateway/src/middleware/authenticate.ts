import type { NextFunction, Request, Response } from "express";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { createSecretKey, type KeyObject } from "node:crypto";

/**
 * Matches services/auth-service/src/services/auth.service.ts:
 *   jwt.sign({ email, role }, JWT_SECRET, { subject: user.id, expiresIn: "15m" })
 * -> HS256 (jsonwebtoken default for a string secret), user id in `sub`,
 *    role in `role` (USER | ADMIN | SHIPPER), no iss/aud. Refresh tokens are opaque, not JWTs.
 */
export const ALLOWED_ALGORITHMS: jwt.Algorithm[] = ["HS256"];
export const KNOWN_ROLES = ["USER", "ADMIN", "SHIPPER"] as const;
const DEV_FALLBACK_SECRET = "development-only-secret"; // same fallback as auth-service, never used in production

export const IDENTITY_HEADERS = ["x-user-id", "x-user-role"] as const;

export const resolveJwtSecret = (env: NodeJS.ProcessEnv = process.env): string | null => {
  if (env.JWT_SECRET) return env.JWT_SECRET;
  return env.NODE_ENV === "production" ? null : DEV_FALLBACK_SECRET;
};

/**
 * The HMAC key as a KeyObject, built once per secret (QA 2026-11, M5). Given a string, jsonwebtoken 9 first tries
 * crypto.createPublicKey on it, which throws for an HMAC secret, then falls back to createSecretKey, on EVERY verify:
 * in a CPU profile under load that was the gateway's single most expensive function.
 */
const verificationKeys = new Map<string, KeyObject>();
export const verificationKey = (secret: string): KeyObject => {
  let key = verificationKeys.get(secret);
  if (!key) {
    key = createSecretKey(Buffer.from(secret, "utf8"));
    verificationKeys.set(secret, key);
  }
  return key;
};

type Verified = { token: string; payload: JwtPayload | string; expiryIgnored: boolean };
const VERIFIED = Symbol("verifiedAccessToken");

/**
 * jwt.verify (HS256 only) with the result kept on the request, so the rate limiter and authentication verify a token
 * once per request. A result obtained with ignoreExpiration is never reused for a check that needs an unexpired token.
 * Throws like jwt.verify; failures are not cached.
 */
export const verifyAccessToken = (request: Request, token: string, secret: string, ignoreExpiration = false): JwtPayload | string => {
  const holder = request as Request & { [VERIFIED]?: Verified };
  const cached = holder[VERIFIED];
  if (cached && cached.token === token && (ignoreExpiration || !cached.expiryIgnored)) return cached.payload;
  const payload = jwt.verify(token, verificationKey(secret), { algorithms: ALLOWED_ALGORITHMS, ignoreExpiration });
  holder[VERIFIED] = { token, payload, expiryIgnored: ignoreExpiration };
  return payload;
};

/** Routes where an invalid/expired token must never cause a 401 (login, refresh, health). */
export const isAuthExempt = (path: string): boolean =>
  path === "/health" || path === "/api/health" || path === "/api/auth" || path.startsWith("/api/auth/");

const unauthorized = (response: Response, message: string): void => {
  response.status(401).json({ error: "UNAUTHORIZED", message });
};

export const createAuthenticate = (secret: string | null = resolveJwtSecret()) =>
  (request: Request, response: Response, next: NextFunction): void => {
    // 1. Never trust identity headers supplied by the client.
    for (const header of IDENTITY_HEADERS) delete request.headers[header];

    // 2. Authorization is forwarded upstream unchanged; we only read it.
    const authorization = request.header("authorization");
    if (isAuthExempt(request.path)) { next(); return; }
    if (!authorization || !/^Bearer(\s|$)/i.test(authorization.trim())) { next(); return; } // anonymous / other schemes

    const token = authorization.trim().replace(/^Bearer\s*/i, "").trim();
    if (!token || !secret) { unauthorized(response, "Invalid access token"); return; }

    let payload: JwtPayload | string;
    try {
      payload = verifyAccessToken(request, token, secret);
    } catch (error) {
      unauthorized(response, error instanceof jwt.TokenExpiredError ? "Access token expired" : "Invalid access token");
      return;
    }
    if (typeof payload === "string" || typeof payload.sub !== "string" || payload.sub.length === 0) {
      unauthorized(response, "Invalid access token");
      return;
    }

    // 3. Identity comes only from the verified token.
    request.headers["x-user-id"] = payload.sub;
    const role = typeof payload.role === "string" ? payload.role : undefined;
    if (role && (KNOWN_ROLES as readonly string[]).includes(role)) request.headers["x-user-role"] = role;
    next();
  };
