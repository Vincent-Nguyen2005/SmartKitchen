/**
 * Regression tests: Quên mật khẩu and registration each send their own email (purpose, subject, code), resends replace
 * only the code of the same purpose. The mail service is a recording fake: no real email is ever sent.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { PrismaClient } from ".prisma/client-auth";
import { AuthService, AuthServiceError } from "./auth.service";
import { CODE_EMAILS, MailService } from "./mail.service";
import { hashOtp, OTP_TTL_MS } from "./otp";

const SECRET = "test-secret-for-code-emails";
type Sent = { purpose: "verification" | "reset"; to: string; code: string };

/** One user row behind the real AuthService, with BOTH the registration (otp*) and reset (reset*) codes. */
const setup = (options: { isVerified: boolean }) => {
  const user: Record<string, any> = {
    id: "33333333-3333-4333-8333-333333333333", email: "qa-user@example.test", isVerified: options.isVerified, passwordHash: "old-hash",
    fullName: null, avatarUrl: null, role: "USER", phone: null, disabledAt: null,
    otpCodeHash: options.isVerified ? null : hashOtp("123456", SECRET), otpExpiresAt: options.isVerified ? null : new Date(Date.now() + OTP_TTL_MS), otpAttempts: 0,
    resetCodeHash: null, resetExpiresAt: null, resetRequestedAt: null, resetAttempts: 0,
  };
  const matches = (where: Record<string, any>) => Object.entries(where).every(([key, value]) => {
    const cell = user[key];
    if (value && typeof value === "object" && "lt" in value) return cell < value.lt;
    if (value && typeof value === "object" && "gt" in value) return cell !== null && cell > value.gt;
    return cell === value;
  });
  const apply = (data: Record<string, any>) => {
    for (const [key, value] of Object.entries(data)) user[key] = value && typeof value === "object" && "increment" in value ? user[key] + value.increment : value;
  };
  const prisma = {
    user: {
      findUnique: async ({ where }: { where: { email?: string; id?: string } }) => (where.email === user.email || where.id === user.id ? { ...user } : null),
      findUniqueOrThrow: async () => ({ ...user }),
      update: async ({ data }: { data: Record<string, any> }) => { apply(data); return { ...user }; },
      updateMany: async ({ where, data }: { where: Record<string, any>; data: Record<string, any> }) => {
        if (!matches(where)) return { count: 0 };
        apply(data);
        return { count: 1 };
      },
    },
    refreshToken: { create: async () => ({ id: "t1" }), findMany: async () => [], deleteMany: async () => ({ count: 0 }) },
    session: { create: async () => ({}), count: async () => 0, deleteMany: async () => ({ count: 0 }), findFirst: async () => null, updateMany: async () => ({ count: 0 }) },
    $transaction: async (run: unknown) => (Array.isArray(run) ? Promise.all(run) : (run as (tx: unknown) => Promise<unknown>)(prisma)),
  };
  const sent: Sent[] = [];
  const mail = {
    sendOtpEmail: async (to: string, code: string) => { sent.push({ purpose: "verification", to, code }); },
    sendPasswordResetEmail: async (to: string, code: string) => { sent.push({ purpose: "reset", to, code }); },
  } as unknown as MailService;
  const service = new AuthService(prisma as unknown as PrismaClient, SECRET, mail);
  /** Lets the 60 s resend cooldowns pass. */
  const afterCooldown = () => {
    if (user.resetRequestedAt) user.resetRequestedAt = new Date(Date.now() - 61_000);
    if (user.otpExpiresAt) user.otpExpiresAt = new Date(Date.now() - 61_000 + OTP_TTL_MS);
  };
  return { service, user, sent, afterCooldown };
};
const code = async (promise: Promise<unknown>) => { try { await promise; return "ok"; } catch (error) { return error instanceof AuthServiceError ? error.code : "other"; } };

test("Quên mật khẩu: request and 'Gửi lại mã' both send the RESET email to the same address; the old reset code stops working", async () => {
  const { service, user, sent, afterCooldown } = setup({ isVerified: true });
  await service.requestPasswordReset("QA-USER@example.test");
  afterCooldown();
  await service.requestPasswordReset("qa-user@example.test"); // "Gửi lại mã"
  assert.deepEqual(sent.map((mail) => mail.purpose), ["reset", "reset"]);
  assert.ok(sent.every((mail) => mail.to === user.email));
  assert.ok(sent.every((mail) => /^\d{8}$/.test(mail.code)));
  assert.notEqual(sent[0].code, sent[1].code);
  assert.equal(await code(service.verifyPasswordResetCode(user.email, sent[0].code)), "INVALID_RESET_CODE");
  assert.equal(await code(service.verifyPasswordResetCode(user.email, sent[1].code)), "ok");
});

test("Quên mật khẩu on an account not verified yet: the reset email (never the registration email); the registration code is untouched", async () => {
  const { service, user, sent } = setup({ isVerified: false });
  const otpBefore = user.otpCodeHash;
  await service.requestPasswordReset(user.email);
  assert.deepEqual(sent.map((mail) => mail.purpose), ["reset"]);
  assert.equal(user.otpCodeHash, otpBefore, "the registration code stays as it was");
  await service.confirmPasswordReset(user.email, sent[0].code, "NewPassword123");
  assert.equal(user.isVerified, true, "the emailed reset code proves the address");
});

test("registration 'Gửi lại mã': only the VERIFICATION email; the old registration code stops working; reset codes untouched", async () => {
  const { service, user, sent, afterCooldown } = setup({ isVerified: false });
  afterCooldown();
  await service.resendOtp(user.email);
  assert.deepEqual(sent.map((mail) => mail.purpose), ["verification"]);
  assert.match(sent[0].code, /^\d{6}$/);
  assert.equal(user.resetCodeHash, null);
  // The code from before the resend ("123456") no longer verifies; the new one does.
  assert.equal(await code(service.verifyOtp(user.email, sent[0].code === "123456" ? "654321" : "123456")), "INVALID_OTP");
  assert.equal(await code(service.verifyOtp(user.email, sent[0].code)), "ok");
});

test("a reset resend does not touch a pending registration code, and vice versa", async () => {
  const { service, user, sent, afterCooldown } = setup({ isVerified: false });
  await service.requestPasswordReset(user.email);
  const resetHash = user.resetCodeHash;
  afterCooldown();
  await service.resendOtp(user.email);
  assert.equal(user.resetCodeHash, resetHash, "registration resend keeps the reset code");
  const otpHash = user.otpCodeHash;
  afterCooldown();
  await service.requestPasswordReset(user.email);
  assert.equal(user.otpCodeHash, otpHash, "reset resend keeps the registration code");
  assert.deepEqual(sent.map((mail) => mail.purpose), ["reset", "verification", "reset"]);
});

test("email templates: each purpose has its own Vietnamese subject, wording and code", async () => {
  const delivered: Array<{ subject: string; text: string; html: string }> = [];
  const mail = new MailService();
  (mail as unknown as { transporter: unknown }).transporter = { sendMail: async (message: { subject: string; text: string; html: string }) => { delivered.push(message); return { accepted: ["x"] }; } };
  await mail.sendOtpEmail("qa@example.test", "123456");
  await mail.sendPasswordResetEmail("qa@example.test", "87654321");
  assert.equal(delivered[0].subject, "Mã xác nhận đăng ký SmartKitchen");
  assert.match(delivered[0].text, /Mã xác nhận đăng ký SmartKitchen của bạn là 123456/);
  assert.match(delivered[0].html, /Mã xác nhận đăng ký/);
  assert.doesNotMatch(delivered[0].text + delivered[0].html, /đặt lại mật khẩu/i);
  assert.equal(delivered[1].subject, "Mã đặt lại mật khẩu SmartKitchen");
  assert.match(delivered[1].text, /Mã đặt lại mật khẩu SmartKitchen của bạn là 87654321/);
  assert.match(delivered[1].html, /Mã đặt lại mật khẩu/);
  assert.doesNotMatch(delivered[1].text + delivered[1].html, /đăng ký/i);
  assert.equal(CODE_EMAILS.reset.subject.includes("đặt lại mật khẩu"), true);
});
