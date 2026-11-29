const numberEnv = (key: string, fallback: number): number => {
  const value = Number(process.env[key]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

export const performanceConfig = {
  rateLimitWindowMs: numberEnv("RATE_LIMIT_WINDOW_MS", 60_000),
  /** Anonymous requests per IP and window. */
  rateLimitMax: numberEnv("RATE_LIMIT_MAX", 100),
  /** Signed-in requests per user and window (see middleware/rate-limit.ts). */
  userRateLimitMax: numberEnv("USER_RATE_LIMIT_MAX", 600),
  authRateLimitMax: numberEnv("AUTH_RATE_LIMIT_MAX", 20),
  cacheTtlMs: numberEnv("CACHE_TTL_SECONDS", 30) * 1000,
  cacheMaxItems: numberEnv("CACHE_MAX_ITEMS", 100),
  trustProxy: process.env.TRUST_PROXY === "true" ? 1 : false,
  /** A proxied request without an answer from the service in this time ends with 504. */
  proxyTimeoutMs: numberEnv("PROXY_TIMEOUT_MS", 120_000),
};

export const cacheablePrefixes = ["/api/recipes/health", "/api/notifications/promotions"];

export const isCacheableRoute = (url: string): boolean => {
  const pathname = new URL(url, "http://gateway").pathname;
  return cacheablePrefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
};
