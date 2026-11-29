import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

/**
 * E-mail verification codes (pure; covered by otp.test.ts). The database never holds a usable code:
 * - Stored form: `v2$<salt>$<hmac>`: HMAC-SHA256 keyed by the service secret (JWT_SECRET, the pepper) over a random
 *   per-code salt and the code. A database read reveals nothing that can be typed in.
 * - Compare in constant time; anything not in the v2 form (e.g. a plain code from before) never matches.
 * - At most OTP_MAX_ATTEMPTS wrong tries per code: then the code is invalidated and the user requests a new one
 *   (the resend cooldown still applies).
 */
export const OTP_TTL_MS = 5 * 60 * 1000;
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
const PREFIX = "v2";

export const generateOtp = (): string => randomInt(100000, 1000000).toString();

const mac = (secret: string, salt: string, code: string): string => createHmac("sha256", secret).update(`otp:${salt}:${code}`).digest("hex");

/** The stored form of a code (new random salt each time). */
export function hashOtp(code: string, secret: string, salt: string = randomBytes(16).toString("hex")): string {
  return `${PREFIX}$${salt}$${mac(secret, salt, code)}`;
}

/** Whether `supplied` is the code behind `stored` (constant time; legacy / malformed values never match). */
export function otpMatches(stored: string | null | undefined, supplied: string, secret: string): boolean {
  const parts = (stored ?? "").split("$");
  if (parts.length !== 3 || parts[0] !== PREFIX || !/^[0-9a-f]{32}$/.test(parts[1]) || !/^[0-9a-f]{64}$/.test(parts[2])) return false;
  const expected = Buffer.from(parts[2], "hex");
  const actual = Buffer.from(mac(secret, parts[1], supplied), "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
