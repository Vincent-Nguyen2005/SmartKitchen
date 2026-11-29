import assert from "node:assert/strict";
import { test } from "node:test";
import { PrismaClient } from ".prisma/client-auth";
import { AuthService, AuthServiceError } from "./auth.service";
import { MailService } from "./mail.service";
import { hashOtp, OTP_MAX_ATTEMPTS, OTP_TTL_MS, otpMatches } from "./otp";

const SECRET = "otp-test-secret-with-more-than-32-characters";

test("OTP hash: salted per code, peppered by the secret, constant-time match; legacy plain codes never match", () => {
  const first = hashOtp("123456", SECRET);
  const second = hashOtp("123456", SECRET);
  assert.match(first, /^v2\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  assert.notEqual(first, second); // a new salt every time
  assert.equal(first.includes("123456"), false);
  assert.equal(otpMatches(first, "123456", SECRET), true);
  assert.equal(otpMatches(first, "654321", SECRET), false);
  assert.equal(otpMatches(first, "123456", "another-secret-another-secret-12345"), false); // pepper matters
  assert.equal(otpMatches("123456", "123456", SECRET), false); // a plain code from before the migration
  assert.equal(otpMatches(null, "123456", SECRET), false);
  assert.equal(otpMatches("v2$zz$yy", "123456", SECRET), false);
});

/** One pending user behind the real AuthService (Prisma stubbed, enough for verifyOtp / resendOtp). */
const pending = () => {
  const user = {
    id: "22222222-2222-4222-8222-222222222222", email: "pending@example.com", isVerified: false, passwordHash: "x", fullName: null,
    avatarUrl: null, role: "USER", phone: null, disabledAt: null,
    otpCodeHash: hashOtp("123456", SECRET) as string | null, otpExpiresAt: new Date(Date.now() + OTP_TTL_MS) as Date | null, otpAttempts: 0,
  };
  const matches = (where: Record<string, any>) => Object.entries(where).every(([key, value]) => {
    const cell = (user as Record<string, any>)[key];
    if (value && typeof value === "object" && "lt" in value) return cell < value.lt;
    if (value && typeof value === "object" && "gt" in value) return cell > value.gt;
    return cell === value;
  });
  const prisma = {
    user: {
      findUnique: async () => user,
      findUniqueOrThrow: async () => user,
      update: async ({ data }: { data: Record<string, unknown> }) => Object.assign(user, data),
      updateMany: async ({ where, data }: { where: Record<string, any>; data: Record<string, any> }) => {
        if (!matches(where)) return { count: 0 };
        for (const [key, value] of Object.entries(data)) (user as Record<string, any>)[key] = value && typeof value === "object" && "increment" in value ? (user as Record<string, any>)[key] + value.increment : value;
        return { count: 1 };
      },
    },
    refreshToken: { create: async () => ({ id: "t1" }), findMany: async () => [], deleteMany: async () => ({ count: 0 }) },
    session: { create: async () => ({}), count: async () => 0, deleteMany: async () => ({ count: 0 }) },
    $transaction: async (run: unknown) => (Array.isArray(run) ? Promise.all(run) : (run as (tx: unknown) => Promise<unknown>)(prisma)),
  };
  const mail = { sendOtpEmail: async () => undefined } as unknown as MailService;
  return { service: new AuthService(prisma as unknown as PrismaClient, SECRET, mail), user };
};
const code = async (promise: Promise<unknown>) => { try { await promise; return "ok"; } catch (error) { return error instanceof AuthServiceError ? error.code : "other"; } };

test(`verify-otp: ${OTP_MAX_ATTEMPTS} wrong codes invalidate the code (even the right one fails afterwards); resend starts over`, async () => {
  const { service, user } = pending();
  for (let attempt = 1; attempt < OTP_MAX_ATTEMPTS; attempt += 1) {
    assert.equal(await code(service.verifyOtp(user.email, "000000")), "INVALID_OTP");
    assert.equal(user.otpAttempts, attempt);
  }
  assert.equal(await code(service.verifyOtp(user.email, "000000")), "OTP_ATTEMPTS_EXCEEDED");
  assert.equal(user.otpCodeHash, null);
  assert.equal(await code(service.verifyOtp(user.email, "123456")), "INVALID_OTP");
  // The resend cooldown still applies right after (the expiry was kept), then a new code with a fresh counter.
  assert.equal(await code(service.resendOtp(user.email)), "OTP_RESEND_COOLDOWN");
  user.otpExpiresAt = new Date(Date.now() - 1000);
  assert.equal(await code(service.resendOtp(user.email)), "ok");
  assert.equal(user.otpAttempts, 0);
  assert.match(user.otpCodeHash ?? "", /^v2\$/);
});

test("verify-otp: the right code verifies, clears the hash and the counter; an expired code is refused", async () => {
  const { service, user } = pending();
  assert.equal(await code(service.verifyOtp(user.email, "000000")), "INVALID_OTP");
  assert.equal(await code(service.verifyOtp(user.email, "123456")), "ok");
  assert.equal(user.isVerified, true);
  assert.equal(user.otpCodeHash, null);
  assert.equal(user.otpAttempts, 0);
  const expired = pending();
  expired.user.otpExpiresAt = new Date(Date.now() - 1000);
  assert.equal(await code(expired.service.verifyOtp(expired.user.email, "123456")), "OTP_EXPIRED");
});
