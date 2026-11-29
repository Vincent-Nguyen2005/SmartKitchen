import { Request, Response } from "express";
import { z } from "zod";
import { AuthService, AuthServiceError, refreshTokenTtlMs } from "../services/auth.service";
import { isDatabaseUnavailable } from "../database-error";

const credentialsSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(8).max(128),
});
const refreshSchema = z.object({ refreshToken: z.string().min(32).optional() });
const verifyOtpSchema = z.object({
  email: z.string().trim().email(),
  otpCode: z.string().regex(/^\d{6}$/),
});
const resendOtpSchema = z.object({ email: z.string().trim().email() });
const resetRequestSchema = z.object({ email: z.string().trim().email() });
const resetVerifySchema = z.object({ email: z.string().trim().email(), code: z.string().regex(/^\d{8}$/) });
const resetConfirmSchema = z.object({
  email: z.string().trim().email(),
  code: z.string().regex(/^\d{8}$/),
  newPassword: z.string().min(8).max(128).refine(
    (password) => /[a-z]/.test(password) && /[A-Z]/.test(password) && /\d/.test(password),
    "Password must include upper, lower, and numeric characters",
  ),
});

const registerSchema = credentialsSchema.extend({
  fullName: z.string().trim().min(2).max(100).optional(),
}).superRefine(({ password }, context) => {
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["password"], message: "Password must include upper, lower, and numeric characters" });
  }
});

/**
 * PATCH /me (Hồ sơ): display name 1-50 characters after trimming; avatarUrl: own uploaded photo or null; phone:
 * shipper accounts only (Vietnamese mobile number, stored as 0xxxxxxxxx, unique; 403 for other roles).
 */
export const updateMeSchema = z.object({
  fullName: z.string().trim().min(1, "Tên không được để trống").max(50, "Tên tối đa 50 ký tự").optional(),
  avatarUrl: z.string().max(200).nullable().optional(),
  phone: z.string().max(20, "Số điện thoại không hợp lệ").optional(),
}).strict().refine((body) => body.fullName !== undefined || body.avatarUrl !== undefined || body.phone !== undefined, { message: "Nothing to update" });

const googleRequestSchema = z.object({
  idToken: z.string().min(1).optional(),
  accessToken: z.string().min(1).optional(),
}).refine(({ idToken, accessToken }) => Boolean(idToken || accessToken), {
  message: "Provide a Google ID token or access token",
});

const googleTokenInfoSchema = z.object({
  email: z.string().email(),
  email_verified: z.union([z.boolean(), z.string()]).optional(),
  verified_email: z.boolean().optional(),
  aud: z.string().optional(),
  audience: z.string().optional(),
  issued_to: z.string().optional(),
  iss: z.string().optional(),
  exp: z.union([z.string(), z.number()]).optional(),
  expires_in: z.union([z.string(), z.number()]).optional(),
  name: z.string().optional(),
  picture: z.string().url().optional(),
}).passthrough();

export class AuthController {
  constructor(private readonly authService: AuthService) {}

  register = async (req: Request, res: Response): Promise<void> => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid registration data", details: parsed.error.flatten().fieldErrors });
      return;
    }

    try {
      const result = await this.authService.register(parsed.data.email.toLowerCase(), parsed.data.password, parsed.data.fullName);
      res.status(201).json({ success: true, data: { ...result, verificationRequired: true } });
    } catch (error) {
      if (this.isPrismaUniqueError(error)) {
        res.status(409).json({ error: "Email is already registered" });
        return;
      }
      if (error instanceof AuthServiceError) {
        this.respondAuthServiceError(res, error);
        return;
      }
      this.respondUnexpected(res, error, "Unable to register user");
    }
  };

  verifyOtp = async (req: Request, res: Response): Promise<void> => {
    const parsed = verifyOtpSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid verification data", details: parsed.error.flatten().fieldErrors });
      return;
    }
    try {
      const result = await this.authService.verifyOtp(parsed.data.email, parsed.data.otpCode, {
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });
      this.sendAuthResult(req, res, result);
    } catch (error) {
      if (error instanceof AuthServiceError) {
        this.respondAuthServiceError(res, error);
        return;
      }
      this.respondUnexpected(res, error, "Unable to verify the account");
    }
  };

  resendOtp = async (req: Request, res: Response): Promise<void> => {
    const parsed = resendOtpSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid resend request", details: parsed.error.flatten().fieldErrors });
      return;
    }
    try {
      const result = await this.authService.resendOtp(parsed.data.email);
      res.json({ success: true, data: result });
    } catch (error) {
      if (error instanceof AuthServiceError) {
        this.respondAuthServiceError(res, error);
        return;
      }
      this.respondUnexpected(res, error, "Unable to resend the verification code");
    }
  };

  requestPasswordReset = async (req: Request, res: Response): Promise<void> => {
    const parsed = resetRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid password reset request", details: parsed.error.flatten().fieldErrors });
      return;
    }
    try {
      await this.authService.requestPasswordReset(parsed.data.email);
      res.status(202).json({ success: true, data: { message: "If this account exists, a reset code has been sent." } });
    } catch (error) {
      if (error instanceof AuthServiceError) this.respondAuthServiceError(res, error);
      else this.respondUnexpected(res, error, "Unable to request password reset");
    }
  };

  verifyPasswordResetCode = async (req: Request, res: Response): Promise<void> => {
    const parsed = resetVerifySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid password reset code", details: parsed.error.flatten().fieldErrors });
      return;
    }
    try {
      await this.authService.verifyPasswordResetCode(parsed.data.email, parsed.data.code);
      res.json({ success: true, data: { verified: true } });
    } catch (error) {
      if (error instanceof AuthServiceError) this.respondAuthServiceError(res, error);
      else this.respondUnexpected(res, error, "Unable to verify password reset code");
    }
  };

  confirmPasswordReset = async (req: Request, res: Response): Promise<void> => {
    const parsed = resetConfirmSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid password reset data", details: parsed.error.flatten().fieldErrors });
      return;
    }
    try {
      await this.authService.confirmPasswordReset(parsed.data.email, parsed.data.code, parsed.data.newPassword);
      res.json({ success: true, data: { message: "Password updated. Please sign in." } });
    } catch (error) {
      if (error instanceof AuthServiceError) this.respondAuthServiceError(res, error);
      else this.respondUnexpected(res, error, "Unable to reset password");
    }
  };

  login = async (req: Request, res: Response): Promise<void> => {
    const parsed = credentialsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid login data", details: parsed.error.flatten().fieldErrors });
      return;
    }

    try {
      const result = await this.authService.login(parsed.data.email.toLowerCase(), parsed.data.password, {
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });
      this.sendAuthResult(req, res, result);
    } catch (error) {
      if (error instanceof Error && error.message === "INVALID_CREDENTIALS") {
        res.status(401).json({ error: "Invalid email or password", code: "INVALID_CREDENTIALS" });
        return;
      }
      if (error instanceof Error && error.message === "EMAIL_NOT_VERIFIED") {
        res.status(403).json({ error: "Verify your email address before signing in", code: "EMAIL_NOT_VERIFIED" });
        return;
      }
      if (error instanceof Error && error.message === "ACCOUNT_DISABLED") {
        res.status(403).json({ error: "Tài khoản đã bị khóa. Liên hệ quản trị viên.", code: "ACCOUNT_DISABLED" });
        return;
      }
      this.respondUnexpected(res, error, "Unable to log in");
    }
  };

  google = async (req: Request, res: Response): Promise<void> => {
    const parsed = googleRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid Google sign-in request", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId) {
      res.status(503).json({ error: "Google sign-in is not configured" });
      return;
    }

    const isIdToken = Boolean(parsed.data.idToken);
    const googleToken = parsed.data.idToken ?? parsed.data.accessToken!;
    const endpoint = isIdToken
      ? `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(googleToken)}`
      : `https://www.googleapis.com/oauth2/v1/tokeninfo?access_token=${encodeURIComponent(googleToken)}`;

    let tokenInfo: z.infer<typeof googleTokenInfoSchema>;
    try {
      const response = await fetch(endpoint, { signal: AbortSignal.timeout(5000) });
      if (!response.ok) {
        res.status(401).json({ error: "Google token is invalid or expired" });
        return;
      }
      const parsedToken = googleTokenInfoSchema.safeParse(await response.json());
      if (!parsedToken.success) {
        res.status(401).json({ error: "Google token profile is invalid" });
        return;
      }
      tokenInfo = parsedToken.data;
    } catch (error) {
      console.error("[auth-service] Google token verification failed", error);
      res.status(502).json({ error: "Unable to verify Google token" });
      return;
    }

    const audiences = [tokenInfo.aud, tokenInfo.audience, tokenInfo.issued_to].filter((value): value is string => Boolean(value));
    const verifiedEmail = tokenInfo.email_verified === true || tokenInfo.email_verified === "true" || tokenInfo.verified_email === true;
    const validIssuers = ["accounts.google.com", "https://accounts.google.com"];
    const issuerIsValid = isIdToken
      ? validIssuers.includes(tokenInfo.iss ?? "")
      : !tokenInfo.iss || validIssuers.includes(tokenInfo.iss);
    const expiration = tokenInfo.exp === undefined ? NaN : Number(tokenInfo.exp);
    const hasValidExpiration = isIdToken
      ? Number.isFinite(expiration) && expiration > Math.floor(Date.now() / 1000)
      : Number(tokenInfo.expires_in) > 0;

    if (!audiences.includes(clientId) || !verifiedEmail || !issuerIsValid || !hasValidExpiration) {
      res.status(401).json({ error: "Google token is not valid for this application" });
      return;
    }

    try {
      const result = await this.authService.loginWithGoogle({ email: tokenInfo.email, fullName: tokenInfo.name, avatarUrl: tokenInfo.picture });
      this.sendAuthResult(req, res, result);
    } catch (error) {
      if (error instanceof Error && error.message === "ACCOUNT_DISABLED") {
        res.status(403).json({ error: "Tài khoản đã bị khóa. Liên hệ quản trị viên.", code: "ACCOUNT_DISABLED" });
        return;
      }
      this.respondUnexpected(res, error, "Unable to complete Google sign-in");
    }
  };

  logout = async (req: Request, res: Response): Promise<void> => {
    const refreshToken = req.body?.refreshToken ?? this.getCookie(req, "sk_refresh_token");
    try {
      await this.authService.logout(refreshToken, this.getBearerToken(req));
      this.clearRefreshCookie(res);
      res.status(204).send();
    } catch (error) {
      this.respondUnexpected(res, error, "Unable to log out");
    }
  };

  refresh = async (req: Request, res: Response): Promise<void> => {
    const parsed = refreshSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid refresh request", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const refreshToken = parsed.data.refreshToken ?? this.getCookie(req, "sk_refresh_token");
    if (!refreshToken) {
      res.status(401).json({ error: "Refresh token required" });
      return;
    }
    try {
      const result = await this.authService.refresh(refreshToken, { ipAddress: req.ip, userAgent: req.get("user-agent") });
      this.sendAuthResult(req, res, result);
    } catch (error) {
      if (error instanceof Error && error.message === "INVALID_REFRESH_TOKEN") {
        this.clearRefreshCookie(res);
        res.status(401).json({ error: "Refresh token is invalid, expired, or already used" });
        return;
      }
      if (error instanceof Error && error.message === "EMAIL_NOT_VERIFIED") {
        this.clearRefreshCookie(res);
        res.status(403).json({ error: "Verify your email address before signing in" });
        return;
      }
      if (error instanceof Error && error.message === "ACCOUNT_DISABLED") {
        this.clearRefreshCookie(res);
        res.status(403).json({ error: "Tài khoản đã bị khóa. Liên hệ quản trị viên.", code: "ACCOUNT_DISABLED" });
        return;
      }
      this.respondUnexpected(res, error, "Unable to refresh session");
    }
  };

  /** Hồ sơ: change the signed-in user's display name and/or avatar (the token is verified here, like GET /me). */
  updateMe = async (req: Request, res: Response): Promise<void> => {
    const token = this.getBearerToken(req);
    if (!token) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    let payload;
    try {
      payload = this.authService.verifyAccessToken(token);
    } catch {
      res.status(401).json({ error: "Invalid or expired access token" });
      return;
    }
    const parsed = updateMeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid profile data", details: parsed.error.flatten().fieldErrors });
      return;
    }
    try {
      const user = await this.authService.updateProfile(payload.sub, parsed.data);
      if (!user) {
        res.status(401).json({ error: "User not found" });
        return;
      }
      res.json({ user });
    } catch (error) {
      if (error instanceof AuthServiceError) {
        this.respondAuthServiceError(res, error);
        return;
      }
      this.respondUnexpected(res, error, "Unable to update the profile");
    }
  };

  me = async (req: Request, res: Response): Promise<void> => {
    const token = this.getBearerToken(req);
    if (!token) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    let payload;
    try {
      payload = this.authService.verifyAccessToken(token);
    } catch {
      res.status(401).json({ error: "Invalid or expired access token" });
      return;
    }
    try {
      const user = await this.authService.getUser(payload.sub);
      if (!user) {
        res.status(401).json({ error: "User not found" });
        return;
      }
      res.json({ user });
    } catch (error) {
      this.respondUnexpected(res, error, "Unable to load user");
    }
  };

  private getBearerToken(req: Request): string | undefined {
    const header = req.get("authorization");
    return header?.startsWith("Bearer ") ? header.slice(7) : undefined;
  }

  private sendAuthResult(req: Request, res: Response, result: { accessToken: string; refreshToken: string; user: unknown }, status = 200): void {
    this.setRefreshCookie(res, result.refreshToken);
    const response: { accessToken: string; user: unknown; refreshToken?: string } = {
      accessToken: result.accessToken,
      user: result.user,
    };
    if (req.get("x-refresh-token-mode") === "body") response.refreshToken = result.refreshToken;
    res.status(status).json(response);
  }

  private setRefreshCookie(res: Response, token: string): void {
    const secure = process.env.NODE_ENV === "production";
    res.cookie("sk_refresh_token", token, {
      httpOnly: true,
      secure,
      sameSite: "lax",
      path: "/api/auth",
      maxAge: refreshTokenTtlMs(),
    });
  }

  private clearRefreshCookie(res: Response): void {
    res.clearCookie("sk_refresh_token", {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/api/auth",
    });
  }

  private getCookie(req: Request, name: string): string | undefined {
    const cookieHeader = req.get("cookie");
    const match = cookieHeader?.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
    return match ? decodeURIComponent(match.slice(name.length + 1)) : undefined;
  }

  private isPrismaUniqueError(error: unknown): boolean {
    return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
  }

  private respondUnexpected(res: Response, error: unknown, message: string): void {
    console.error("[auth-service] request failed", error);
    if (isDatabaseUnavailable(error)) {
      res.status(503).json({ error: "SERVICE_UNAVAILABLE", message: "Auth database is unavailable" });
      return;
    }
    res.status(500).json({ error: message });
  }

  private respondAuthServiceError(res: Response, error: AuthServiceError): void {
    const statusByCode: Record<string, number> = {
      EMAIL_ALREADY_REGISTERED: 409,
      EMAIL_NOT_CONFIGURED: 503,
      EMAIL_DELIVERY_FAILED: 503,
      INVALID_OTP: 400,
      OTP_ATTEMPTS_EXCEEDED: 400,
      OTP_EXPIRED: 410,
      ACCOUNT_NOT_FOUND: 404,
      ACCOUNT_ALREADY_VERIFIED: 409,
      OTP_RESEND_COOLDOWN: 429,
      INVALID_RESET_CODE: 400,
      INVALID_AVATAR_URL: 400,
      INVALID_PHONE: 400,
      PHONE_TAKEN: 409,
      PHONE_SHIPPER_ONLY: 403,
    };
    const statusCode = statusByCode[error.code] ?? 500;
    if (error.code === "OTP_RESEND_COOLDOWN") {
      const seconds = error.message.match(/wait (\d+) seconds/i)?.[1];
      if (seconds) res.setHeader("Retry-After", seconds);
    }
    res.status(statusCode).json({ error: error.message, code: error.code });
  }
}
