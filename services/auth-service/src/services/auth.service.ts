import argon2 from "argon2";
import bcrypt from "bcrypt";
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "crypto";
import jwt from "jsonwebtoken";
import { Prisma, PrismaClient, Role, User } from ".prisma/client-auth";
import { MailService, MailServiceError } from "./mail.service";
import { pruneSessions, recordSession, sessionOf } from "./session-store";
import { hashPassword } from "./password";
import { generateOtp, hashOtp, OTP_MAX_ATTEMPTS, OTP_RESEND_COOLDOWN_MS, OTP_TTL_MS, otpMatches } from "./otp";
import { normalizeVnPhone, phoneVariants, PHONE_INVALID_MESSAGE, PHONE_TAKEN_MESSAGE } from "../phone";

/**
 * Token lifetimes. The access token stays short-lived; the refresh token is long-lived and sliding: every refresh
 * rotates it (the old one is deleted) and the new one gets the full lifetime again. Both can be set by env.
 */
const DEFAULT_ACCESS_TOKEN_TTL = "15m";
const DEFAULT_REFRESH_TOKEN_TTL_DAYS = 30;
/** ACCESS_TOKEN_TTL: a jsonwebtoken duration such as "15m", "900s" or "1h" (1 minute .. 24 hours); else 15m. */
export const accessTokenTtl = (value = process.env.ACCESS_TOKEN_TTL): string => {
  const match = /^(\d+)\s*(s|m|h)$/.exec(value?.trim() ?? "");
  if (!match) return DEFAULT_ACCESS_TOKEN_TTL;
  const seconds = Number(match[1]) * ({ s: 1, m: 60, h: 3600 } as const)[match[2] as "s" | "m" | "h"];
  return seconds >= 60 && seconds <= 24 * 3600 ? `${match[1]}${match[2]}` : DEFAULT_ACCESS_TOKEN_TTL;
};
/** REFRESH_TOKEN_TTL_DAYS: whole days, 1 .. 365; else 30. */
export const refreshTokenTtlMs = (value = process.env.REFRESH_TOKEN_TTL_DAYS): number => {
  const days = Number(value);
  const valid = Number.isInteger(days) && days >= 1 && days <= 365;
  return (valid ? days : DEFAULT_REFRESH_TOKEN_TTL_DAYS) * 24 * 60 * 60 * 1000;
};
const PASSWORD_RESET_TTL_MS = 10 * 60 * 1000;
const PASSWORD_RESET_COOLDOWN_MS = 60 * 1000;
const PASSWORD_RESET_MAX_ATTEMPTS = 5;

export class AuthServiceError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = "AuthServiceError";
  }
}

/** Avatar photo path written by inventory-service (POST /api/inventory/avatars) for this user. */
export const isOwnAvatarUrl = (userId: string, url: string): boolean =>
  /^\/api\/inventory\/avatars\/([0-9a-f-]{36})\/[a-f0-9]{32}\.jpg$/.exec(url)?.[1] === userId.toLowerCase();

/** phone: the user's own number (set for shipper accounts; shown and edited in their Hồ sơ). */
export type PublicUser = Pick<User, "id" | "email" | "fullName" | "avatarUrl" | "role" | "isVerified" | "phone">;

export type AuthResult = {
  accessToken: string;
  refreshToken: string;
  user: PublicUser;
};
export type RegistrationResult = { email: string; otpSent: boolean; retryAfterSeconds: number };

export type AccessTokenPayload = jwt.JwtPayload & { sub: string; email: string; role: Role };

export class AuthService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly jwtSecret = process.env.JWT_SECRET || "development-only-secret",
    private readonly mailService = new MailService(),
  ) {}

  async register(email: string, password: string, fullName?: string): Promise<RegistrationResult> {
    const normalizedEmail = email.trim().toLowerCase();
    const existingUser = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true, email: true, isVerified: true, otpCodeHash: true, otpExpiresAt: true },
    });
    if (existingUser && !existingUser.isVerified) {
      const now = Date.now();
      const hasRecentOtp = Boolean(existingUser.otpCodeHash && existingUser.otpExpiresAt
        && now < existingUser.otpExpiresAt.getTime() - OTP_TTL_MS + OTP_RESEND_COOLDOWN_MS);
      // A code from the last minute stays valid (its hash is kept); otherwise a new code is sent.
      const otpCode = hasRecentOtp ? null : generateOtp();
      const otpCodeHash = otpCode ? hashOtp(otpCode, this.jwtSecret) : null;
      const updated = await this.prisma.user.updateMany({
        where: { id: existingUser.id, isVerified: false },
        data: {
          passwordHash: await hashPassword(password),
          ...(fullName !== undefined ? { fullName: fullName || null } : {}),
          ...(otpCodeHash ? { otpCodeHash, otpExpiresAt: new Date(now + OTP_TTL_MS), otpAttempts: 0 } : {}),
        },
      });
      if (updated.count !== 1) throw new AuthServiceError("Email is already registered", "EMAIL_ALREADY_REGISTERED");
      // Keep the recently emailed code valid instead of sending another message during cooldown.
      if (otpCode && otpCodeHash) await this.sendOtpEmail(existingUser.id, existingUser.email, otpCode, otpCodeHash);
      const retryAfterSeconds = hasRecentOtp && existingUser.otpExpiresAt
        ? Math.max(1, Math.ceil((existingUser.otpExpiresAt.getTime() - OTP_TTL_MS + OTP_RESEND_COOLDOWN_MS - now) / 1000))
        : 60;
      return { email: existingUser.email, otpSent: !hasRecentOtp, retryAfterSeconds };
    }
    if (existingUser) throw new AuthServiceError("Email is already registered", "EMAIL_ALREADY_REGISTERED");

    const passwordHash = await hashPassword(password);
    const otpCode = generateOtp();
    const otpCodeHash = hashOtp(otpCode, this.jwtSecret);
    const user = await this.prisma.user.create({
      data: {
        email: normalizedEmail,
        passwordHash,
        fullName: fullName || null,
        isVerified: false,
        otpCodeHash,
        otpExpiresAt: new Date(Date.now() + OTP_TTL_MS),
      },
    });
    await this.sendOtpEmail(user.id, user.email, otpCode, otpCodeHash);
    return { email: user.email, otpSent: true, retryAfterSeconds: 60 };
  }

  async verifyOtp(
    email: string,
    otpCode: string,
    requestContext?: { ipAddress?: string; userAgent?: string },
  ): Promise<AuthResult> {
    const user = await this.prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
    if (!user || user.isVerified || !user.otpCodeHash) {
      throw new AuthServiceError("The verification code is invalid", "INVALID_OTP");
    }
    if (!user.otpExpiresAt || user.otpExpiresAt <= new Date()) {
      throw new AuthServiceError("The verification code has expired. Request a new code.", "OTP_EXPIRED");
    }
    const storedHash = user.otpCodeHash;
    if (!otpMatches(storedHash, otpCode, this.jwtSecret)) {
      // Count the wrong try on this very code (atomic); the last allowed one invalidates it (the expiry stays, so the
      // resend cooldown still applies).
      const attempts = user.otpAttempts + 1; // from the row as read, before this wrong try is counted
      const counted = await this.prisma.user.updateMany({ where: { id: user.id, otpCodeHash: storedHash }, data: { otpAttempts: { increment: 1 } } });
      if (counted.count !== 1) throw new AuthServiceError("The verification code is invalid", "INVALID_OTP"); // replaced meanwhile
      if (attempts >= OTP_MAX_ATTEMPTS) {
        await this.prisma.user.updateMany({ where: { id: user.id, otpCodeHash: storedHash }, data: { otpCodeHash: null } });
        throw new AuthServiceError("Too many wrong codes. Request a new code.", "OTP_ATTEMPTS_EXCEEDED");
      }
      throw new AuthServiceError("The verification code is invalid", "INVALID_OTP");
    }

    return this.prisma.$transaction(async (transaction) => {
      const verified = await transaction.user.updateMany({
        where: { id: user.id, isVerified: false, otpCodeHash: storedHash, otpAttempts: { lt: OTP_MAX_ATTEMPTS }, otpExpiresAt: { gt: new Date() } },
        data: { isVerified: true, otpCodeHash: null, otpExpiresAt: null, otpAttempts: 0 },
      });
      if (verified.count !== 1) {
        throw new AuthServiceError("The verification code is invalid or expired", "INVALID_OTP");
      }
      const verifiedUser = await transaction.user.findUniqueOrThrow({ where: { id: user.id } });
      return this.issueTokens(verifiedUser, requestContext, transaction);
    });
  }

  async resendOtp(email: string): Promise<{ email: string }> {
    const user = await this.prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
    if (!user) throw new AuthServiceError("No account was found for this email", "ACCOUNT_NOT_FOUND");
    if (user.isVerified) throw new AuthServiceError("This account is already verified", "ACCOUNT_ALREADY_VERIFIED");

    const now = Date.now();
    if (user.otpExpiresAt) {
      const nextAllowedAt = user.otpExpiresAt.getTime() - OTP_TTL_MS + OTP_RESEND_COOLDOWN_MS;
      if (now < nextAllowedAt) {
        const seconds = Math.ceil((nextAllowedAt - now) / 1000);
        throw new AuthServiceError(`Please wait ${seconds} seconds before requesting another code`, "OTP_RESEND_COOLDOWN");
      }
    }
    const otpCode = generateOtp();
    const otpCodeHash = hashOtp(otpCode, this.jwtSecret);
    await this.prisma.user.update({
      where: { id: user.id },
      data: { otpCodeHash, otpExpiresAt: new Date(now + OTP_TTL_MS), otpAttempts: 0 },
    });
    await this.sendOtpEmail(user.id, user.email, otpCode, otpCodeHash);
    return { email: user.email };
  }

  /**
   * "Quên mật khẩu" and its "Gửi lại mã": always the PASSWORD RESET email (reset subject, wording and 8-digit code) to
   * the account's own address, also for an account whose registration is not verified yet (before, such an account
   * got nothing while the app said a code was sent, so the only mail in the inbox was the earlier verification email:
   * testers saw "the wrong email"). A resend replaces the previous reset code only; the registration code (otp*) is
   * never touched. Unknown addresses: silent success (no account is revealed); 60 s cooldown as before.
   */
  async requestPasswordReset(email: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
    // Do not reveal whether an address has an account.
    if (!user) return;
    const now = Date.now();
    if (user.resetRequestedAt && now - user.resetRequestedAt.getTime() < PASSWORD_RESET_COOLDOWN_MS) return;
    const code = randomInt(10_000_000, 100_000_000).toString();
    const codeHash = this.hashResetCode(user.id, code);
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        resetCodeHash: codeHash,
        resetExpiresAt: new Date(now + PASSWORD_RESET_TTL_MS),
        resetRequestedAt: new Date(now),
        resetAttempts: 0,
      },
    });
    try {
      await this.mailService.sendPasswordResetEmail(user.email, code);
    } catch (error) {
      await this.prisma.user.updateMany({
        where: { id: user.id, resetCodeHash: codeHash },
        data: { resetCodeHash: null, resetExpiresAt: null, resetRequestedAt: null },
      }).catch((cleanupError) => console.error("[auth-service] failed to clear undelivered password reset", cleanupError));
      if (error instanceof MailServiceError) throw new AuthServiceError(error.message, error.code);
      throw error;
    }
  }

  async verifyPasswordResetCode(email: string, code: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
    if (!user || !user.resetCodeHash || !user.resetExpiresAt
      || user.resetExpiresAt <= new Date() || user.resetAttempts >= PASSWORD_RESET_MAX_ATTEMPTS) {
      throw new AuthServiceError("Invalid or expired password reset code", "INVALID_RESET_CODE");
    }
    const candidate = this.hashResetCode(user.id, code);
    if (!timingSafeEqual(Buffer.from(user.resetCodeHash, "hex"), Buffer.from(candidate, "hex"))) {
      await this.prisma.user.updateMany({
        where: { id: user.id, resetCodeHash: user.resetCodeHash, resetAttempts: { lt: PASSWORD_RESET_MAX_ATTEMPTS } },
        data: { resetAttempts: { increment: 1 } },
      });
      throw new AuthServiceError("Invalid or expired password reset code", "INVALID_RESET_CODE");
    }
  }

  async confirmPasswordReset(email: string, code: string, newPassword: string): Promise<void> {
    await this.verifyPasswordResetCode(email, code);
    const user = await this.prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
    if (!user) throw new AuthServiceError("Invalid or expired password reset code", "INVALID_RESET_CODE");
    const passwordHash = await hashPassword(newPassword);
    await this.prisma.$transaction(async (transaction) => {
      const changed = await transaction.user.updateMany({
        where: { id: user.id, resetCodeHash: user.resetCodeHash, resetExpiresAt: { gt: new Date() }, resetAttempts: { lt: PASSWORD_RESET_MAX_ATTEMPTS } },
        // The emailed reset code proves the address, like the registration code: the account counts as verified.
        data: { passwordHash, isVerified: true, resetCodeHash: null, resetExpiresAt: null, resetRequestedAt: null, resetAttempts: 0 },
      });
      if (changed.count !== 1) throw new AuthServiceError("Invalid or expired password reset code", "INVALID_RESET_CODE");
      await transaction.refreshToken.deleteMany({ where: { userId: user.id } });
      await transaction.session.deleteMany({ where: { userId: user.id } });
    });
  }

  async login(email: string, password: string, requestContext?: { ipAddress?: string; userAgent?: string }): Promise<AuthResult> {
    const user = await this.prisma.user.findUnique({ where: { email } });
    const passwordMatches = user && (user.passwordHash.startsWith("$argon2")
      ? await argon2.verify(user.passwordHash, password)
      : await bcrypt.compare(password, user.passwordHash));
    if (!user || !passwordMatches) {
      throw new Error("INVALID_CREDENTIALS");
    }
    if (!user.isVerified) throw new Error("EMAIL_NOT_VERIFIED");
    if (user.disabledAt) throw new Error("ACCOUNT_DISABLED");

    return this.issueTokens(user, requestContext);
  }

  async loginWithGoogle(profile: { email: string; fullName?: string; avatarUrl?: string }): Promise<AuthResult> {
    const email = profile.email.trim().toLowerCase();
    const passwordHash = await argon2.hash(randomBytes(48).toString("base64url"));
    const user = await this.prisma.user.upsert({
      where: { email },
      create: {
        email,
        passwordHash,
        fullName: profile.fullName ?? null,
        avatarUrl: profile.avatarUrl ?? null,
        isVerified: true,
      },
      update: {
        isVerified: true,
        ...(profile.avatarUrl ? { avatarUrl: profile.avatarUrl } : {}),
      },
    });
    if (user.disabledAt) throw new Error("ACCOUNT_DISABLED");
    return this.issueTokens(user);
  }

  async logout(refreshToken?: string, accessToken?: string): Promise<void> {
    const tokens = refreshToken ? [this.hashRefreshToken(refreshToken), refreshToken] : [];
    // The device's session row goes with its refresh token (QA 2026-11, L5).
    await Promise.all([
      ...(refreshToken ? [this.prisma.session.deleteMany({ where: { refreshToken: { token: { in: tokens } } } })] : []),
      ...(accessToken ? [this.prisma.session.deleteMany({ where: { token: accessToken } })] : []),
    ]);
    if (refreshToken) await this.prisma.refreshToken.deleteMany({ where: { token: { in: tokens } } });
  }

  async refresh(refreshToken: string, requestContext?: { ipAddress?: string; userAgent?: string }): Promise<AuthResult> {
    const storedToken = await this.prisma.refreshToken.findUnique({ where: { token: this.hashRefreshToken(refreshToken) }, include: { user: true } })
      ?? await this.prisma.refreshToken.findUnique({ where: { token: refreshToken }, include: { user: true } });
    if (!storedToken || storedToken.expiresAt <= new Date()) {
      if (storedToken) await this.prisma.refreshToken.deleteMany({ where: { id: storedToken.id } });
      throw new Error("INVALID_REFRESH_TOKEN");
    }
    if (!storedToken.user.isVerified) {
      await this.prisma.refreshToken.deleteMany({ where: { id: storedToken.id } });
      throw new Error("EMAIL_NOT_VERIFIED");
    }
    if (storedToken.user.disabledAt) {
      await this.prisma.refreshToken.deleteMany({ where: { userId: storedToken.user.id } });
      throw new Error("ACCOUNT_DISABLED");
    }

    return this.prisma.$transaction(async (transaction) => {
      // This device's session row moves to the new refresh token (QA 2026-11, L5).
      const previousSessionId = await sessionOf(transaction, storedToken.id);
      const revoked = await transaction.refreshToken.deleteMany({ where: { id: storedToken.id, expiresAt: { gt: new Date() } } });
      if (revoked.count !== 1) throw new Error("INVALID_REFRESH_TOKEN");
      return this.issueTokens(storedToken.user, requestContext, transaction, previousSessionId);
    });
  }

  /**
   * Hồ sơ: display name and avatar of the signed-in user. The avatar is a photo stored by inventory-service (same
   * storage as Kho photos) under this user's own path; null removes it. Returns null when the user does not exist.
   */
  async updateProfile(userId: string, changes: { fullName?: string; avatarUrl?: string | null; phone?: string }): Promise<PublicUser | null> {
    const data: { fullName?: string; avatarUrl?: string | null; phone?: string } = {};
    if (changes.fullName !== undefined) data.fullName = changes.fullName;
    if (changes.avatarUrl !== undefined) {
      if (changes.avatarUrl !== null && !isOwnAvatarUrl(userId, changes.avatarUrl)) throw new AuthServiceError("Avatar must be a photo uploaded by this user", "INVALID_AVATAR_URL");
      data.avatarUrl = changes.avatarUrl;
    }
    const existing = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!existing) return null;
    if (changes.phone !== undefined) {
      // Only shipper accounts have a phone in Hồ sơ (customers see it on their orders); other roles cannot set one.
      if (existing.role !== "SHIPPER") throw new AuthServiceError("Only shipper accounts can change their phone number", "PHONE_SHIPPER_ONLY");
      const phone = normalizeVnPhone(changes.phone);
      if (!phone) throw new AuthServiceError(PHONE_INVALID_MESSAGE, "INVALID_PHONE");
      if (phone !== existing.phone) {
        const taken = await this.prisma.user.findFirst({ where: { phone: { in: phoneVariants(phone) }, id: { not: userId } }, select: { id: true } });
        if (taken) throw new AuthServiceError(PHONE_TAKEN_MESSAGE, "PHONE_TAKEN");
        data.phone = phone;
      }
    }
    if (Object.keys(data).length === 0) return this.toPublicUser(existing);
    const updated = await this.prisma.user.update({ where: { id: userId }, data });
    // Audit line without the number itself.
    if (data.phone !== undefined) console.info("[auth-service] shipper phone number changed (PATCH /me)");
    return this.toPublicUser(updated);
  }

  async getUser(userId: string): Promise<PublicUser | null> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    return user ? this.toPublicUser(user) : null;
  }

  verifyAccessToken(token: string): AccessTokenPayload {
    return jwt.verify(token, this.jwtSecret) as AccessTokenPayload;
  }

  /**
   * New access + refresh token. The device's session row is recorded (moved from `previousSessionId` on a refresh) and
   * the user's stale rows are pruned: expired refresh tokens, more than MAX_ACTIVE_SESSIONS live ones (oldest first),
   * unlinked sessions (services/session-store.ts).
   */
  private async issueTokens(
    user: User,
    requestContext?: { ipAddress?: string; userAgent?: string },
    transaction: PrismaClient | Prisma.TransactionClient = this.prisma,
    previousSessionId: string | null = null,
  ): Promise<AuthResult> {
    const accessToken = jwt.sign({ email: user.email, role: user.role }, this.jwtSecret, {
      subject: user.id,
      expiresIn: accessTokenTtl() as jwt.SignOptions["expiresIn"],
    });
    const refreshToken = randomBytes(48).toString("hex");

    const write = async (client: Prisma.TransactionClient | PrismaClient) => {
      const stored = await client.refreshToken.create({
        data: { token: this.hashRefreshToken(refreshToken), userId: user.id, expiresAt: new Date(Date.now() + refreshTokenTtlMs()) },
      });
      await recordSession(client, {
        userId: user.id, refreshTokenId: stored.id, accessToken, previousSessionId,
        ipAddress: requestContext?.ipAddress, userAgent: requestContext?.userAgent,
      });
      await pruneSessions(client, user.id);
    };
    if (transaction === this.prisma) await this.prisma.$transaction((client) => write(client));
    else await write(transaction);

    return { accessToken, refreshToken, user: this.toPublicUser(user) };
  }

  private toPublicUser(user: User): PublicUser {
    const { id, email, fullName, avatarUrl, role, isVerified, phone } = user;
    return { id, email, fullName, avatarUrl, role, isVerified, phone: phone ?? null };
  }
  private hashRefreshToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }
  private hashResetCode(userId: string, code: string): string {
    return createHmac("sha256", this.jwtSecret).update(`${userId}:${code}`).digest("hex");
  }

  /** Sends the plain code by e-mail (the database only has `otpCodeHash`). */
  private async sendOtpEmail(userId: string, email: string, otpCode: string, otpCodeHash: string): Promise<void> {
    try {
      await this.mailService.sendOtpEmail(email, otpCode);
    } catch (error) {
      // A failed delivery must not impose a resend cooldown for a code the user never received.
      await this.prisma.user.updateMany({
        where: { id: userId, otpCodeHash, isVerified: false },
        data: { otpCodeHash: null, otpExpiresAt: null },
      }).catch((cleanupError) => console.error("[auth-service] failed to clear undelivered OTP", cleanupError));
      if (error instanceof MailServiceError) {
        throw new AuthServiceError(error.message, error.code);
      }
      throw error;
    }
  }
}
