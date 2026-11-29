/**
 * QA accounts. Registration goes through the real API; the e-mail OTP cannot be received for a reserved domain, so
 * the fixture sets a fresh code on the QA account itself (stored hashed, as the service does; QA rows only, never
 * printed) and verifies it through the API. The QA admin is a QA account promoted in the auth database; the QA shipper is created through the
 * admin API like a real one.
 */
import { api, check, data, inContainer, qaEmail, QA_PREFIX, randomPassword } from "./lib.mjs";

/** The app asks for the refresh token in the body (web keeps it in an httpOnly cookie). */
export const BODY_MODE = { "x-refresh-token-mode": "body" };
const prisma = `const { PrismaClient } = require(".prisma/client-auth"); const p = new PrismaClient();`;
const guard = `if (!/^qa-.+@example\\.test$/.test(process.env.QA_EMAIL || "")) { console.log("refused"); process.exit(1); }`;

/** QA account through register → verify-otp; returns { email, password, name, token, refresh, user } or null. */
export async function registerQa(role, name) {
  const email = qaEmail(role);
  const password = randomPassword();
  const fullName = `${QA_PREFIX}${name}`;
  const registered = await api("POST", "/api/auth/register", { body: { email, password, fullName } });
  check("Auth", `register ${role}`, registered.status === 201, `status ${registered.status}`);
  if (registered.status !== 201) return null;
  let otp = "";
  try {
    // OTPs are stored hashed (services/otp.ts): set a fresh code on this QA account with the service's own hashOtp
    // (keyed by the container's JWT_SECRET, never printed) and use it through the real verify-otp API.
    otp = inContainer("auth-service", `${guard}${prisma}const { hashOtp, generateOtp, OTP_TTL_MS } = require("/app/dist/services/otp.js"); const code = generateOtp();
      p.user.updateMany({ where: { email: process.env.QA_EMAIL, isVerified: false }, data: { otpCodeHash: hashOtp(code, process.env.JWT_SECRET), otpExpiresAt: new Date(Date.now() + OTP_TTL_MS), otpAttempts: 0 } })
        .then(async (r) => { process.stdout.write(r.count === 1 ? code : ""); await p.$disconnect(); });`, { QA_EMAIL: email });
  } catch {
    otp = "";
  }
  if (!otp) { check("Auth", `verify ${role} (OTP fixture)`, false, "no OTP stored (e-mail delivery failed or fixture blocked)"); return null; }
  const wrong = await api("POST", "/api/auth/verify-otp", { body: { email, otpCode: otp === "000000" ? "111111" : "000000" } });
  check("Auth", `verify ${role}: wrong OTP refused`, wrong.status >= 400 && wrong.status < 500, `status ${wrong.status}`);
  const verified = await api("POST", "/api/auth/verify-otp", { body: { email, otpCode: otp }, headers: BODY_MODE });
  const body = data(verified) ?? {};
  check("Auth", `verify ${role}: OTP accepted, session issued`, verified.status === 200 && Boolean(body.accessToken), `status ${verified.status}`);
  return { role, email, password, name: fullName, token: body.accessToken, refresh: body.refreshToken, user: body.user };
}

export async function login(account) {
  const result = await api("POST", "/api/auth/login", { body: { email: account.email, password: account.password }, headers: BODY_MODE });
  const body = data(result) ?? {};
  if (result.status === 200) Object.assign(account, { token: body.accessToken, refresh: body.refreshToken, user: body.user });
  return result.status;
}

/** Promotes the QA admin account (QA rows only). Returns false when the fixture is refused. */
export function promoteQaAdmin(account) {
  try {
    const out = inContainer("auth-service", `${guard}${prisma}p.user.updateMany({ where: { email: process.env.QA_EMAIL }, data: { role: "ADMIN" } }).then(async (r) => { console.log(r.count); await p.$disconnect(); });`, { QA_EMAIL: account.email });
    return out.trim() === "1";
  } catch {
    return false;
  }
}

/** QA shipper through the admin API (unique random phone). */
export async function createQaShipper(admin, role = "shipper") {
  const email = qaEmail(role);
  const password = randomPassword();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const phone = `09${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
    const created = await api("POST", "/api/admin/shippers", { token: admin.token, body: { name: `${QA_PREFIX}Shipper`, phone, email, password } });
    if (created.status === 409 && /PHONE/.test(JSON.stringify(created.body))) continue;
    check("Admin", "create shipper through admin API", created.status === 201, `status ${created.status}`);
    if (created.status !== 201) return null;
    const shipper = { role: "shipper", email, password, name: `${QA_PREFIX}Shipper` };
    check("Auth", "shipper login", (await login(shipper)) === 200);
    return shipper;
  }
  return null;
}
