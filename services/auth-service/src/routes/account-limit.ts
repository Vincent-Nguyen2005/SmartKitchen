import type { NextFunction, Request, RequestHandler, Response } from "express";

/**
 * Per-account limit on credential calls (login, register, OTP verify / resend, password reset), next to the gateway's
 * per-IP limit (apps/gateway/src/middleware/rate-limit.ts). The gateway does not read request bodies, so the account
 * (the e-mail in the body) is counted here, where the body is parsed. One in-memory fixed window per account and
 * route group; a successful login clears that account's login window. Calls without an e-mail pass (the controller
 * rejects them anyway). Limited: 429 { error: "RATE_LIMITED", retryAfterSeconds } with Retry-After, like the gateway.
 */
const numberEnv = (key: string, fallback: number): number => {
  const value = Number(process.env[key]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

export type AccountLimitOptions = { max?: number; windowMs?: number; now?: () => number; maxKeys?: number };

export type AccountLimiter = {
  /** Middleware for one route group (e.g. "login"); counts the body's e-mail. */
  guard: (group: string) => RequestHandler;
  /** Forget an account's window for a group (successful login). */
  reset: (group: string, email: string) => void;
};

export const accountKey = (group: string, email: unknown): string | null => {
  if (typeof email !== "string") return null;
  const normalized = email.trim().toLowerCase();
  return normalized ? `${group}:${normalized}` : null;
};

export function createAccountLimiter(options: AccountLimitOptions = {}): AccountLimiter {
  const max = options.max ?? numberEnv("AUTH_ACCOUNT_RATE_LIMIT_MAX", 10);
  const windowMs = options.windowMs ?? numberEnv("AUTH_ACCOUNT_RATE_LIMIT_WINDOW_MS", 15 * 60 * 1000);
  const now = options.now ?? Date.now;
  const maxKeys = options.maxKeys ?? 50_000;
  const windows = new Map<string, { count: number; resetAt: number }>();

  const prune = (at: number) => {
    for (const [key, window] of windows) if (window.resetAt <= at) windows.delete(key);
    // Still full (a flood of distinct e-mails): drop the oldest entries rather than grow without bound.
    while (windows.size >= maxKeys) {
      const oldest = windows.keys().next().value;
      if (oldest === undefined) break;
      windows.delete(oldest);
    }
  };

  return {
    guard: (group) => (request: Request, response: Response, next: NextFunction) => {
      const key = accountKey(group, (request.body as { email?: unknown } | undefined)?.email);
      if (!key) { next(); return; }
      const at = now();
      let window = windows.get(key);
      if (!window || window.resetAt <= at) {
        if (windows.size >= maxKeys) prune(at);
        window = { count: 0, resetAt: at + windowMs };
        windows.set(key, window);
      }
      window.count += 1;
      if (window.count > max) {
        const seconds = Math.max(1, Math.ceil((window.resetAt - at) / 1000));
        response.setHeader("Retry-After", String(seconds));
        response.status(429).json({ error: "RATE_LIMITED", retryAfterSeconds: seconds });
        return;
      }
      next();
    },
    reset: (group, email) => {
      const key = accountKey(group, email);
      if (key) windows.delete(key);
    },
  };
}
