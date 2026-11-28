import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import { AuthController } from "./auth.controller";
import { AuthService, isOwnAvatarUrl } from "../services/auth.service";

const userId = "11111111-1111-4111-8111-111111111111";
const avatar = `/api/inventory/avatars/${userId}/${"a".repeat(32)}.jpg`;

/** In-memory user behind the real AuthService.updateProfile (prisma stubbed). */
const serviceWith = () => {
  const user = { id: userId, email: "member@example.com", fullName: "Lan", avatarUrl: null as string | null, role: "USER", isVerified: true };
  const prisma = {
    user: {
      findUnique: async () => user,
      update: async ({ data }: { data: Partial<typeof user> }) => Object.assign(user, data),
    },
  };
  const service = new AuthService(prisma as never);
  (service as unknown as { verifyAccessToken: () => { sub: string } }).verifyAccessToken = () => ({ sub: userId });
  return { service, user };
};

const withServer = async (service: AuthService, run: (base: string) => Promise<void>) => {
  const app = express();
  app.use(express.json());
  app.patch("/me", new AuthController(service).updateMe);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  try { await run(`http://127.0.0.1:${address.port}`); } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
};
const patch = (base: string, body: unknown, token = "Bearer t") =>
  fetch(`${base}/me`, { method: "PATCH", headers: { "Content-Type": "application/json", ...(token ? { Authorization: token } : {}) }, body: JSON.stringify(body) });

test("PATCH /me saves a trimmed display name of 1-50 characters", async () => {
  const { service, user } = serviceWith();
  await withServer(service, async (base) => {
    const saved = await patch(base, { fullName: "  Nguyễn Văn An  " });
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).user.fullName, "Nguyễn Văn An");
    assert.equal(user.fullName, "Nguyễn Văn An");
    assert.equal((await patch(base, { fullName: "   " })).status, 400);
    assert.equal((await patch(base, { fullName: "x".repeat(51) })).status, 400);
    assert.equal((await patch(base, { fullName: "x".repeat(50) })).status, 200);
    assert.equal((await patch(base, {})).status, 400);
    assert.equal((await patch(base, { role: "ADMIN" })).status, 400); // unknown fields are rejected
    assert.equal((await patch(base, { fullName: "An" }, "")).status, 401);
  });
});

test("PATCH /me accepts only the user's own uploaded avatar, and null to remove it", async () => {
  const { service, user } = serviceWith();
  await withServer(service, async (base) => {
    assert.equal((await patch(base, { avatarUrl: avatar })).status, 200);
    assert.equal(user.avatarUrl, avatar);
    const other = `/api/inventory/avatars/22222222-2222-4222-8222-222222222222/${"b".repeat(32)}.jpg`;
    const rejected = await patch(base, { avatarUrl: other });
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).code, "INVALID_AVATAR_URL");
    assert.equal((await patch(base, { avatarUrl: "https://evil.example/a.jpg" })).status, 400);
    assert.equal((await patch(base, { avatarUrl: null })).status, 200);
    assert.equal(user.avatarUrl, null);
  });
  assert.equal(isOwnAvatarUrl(userId, avatar), true);
  assert.equal(isOwnAvatarUrl(userId, `${avatar}?x=1`), false);
});

/** A shipper (or another role) behind the real AuthService.updateProfile, with other accounts for the uniqueness check. */
const phoneServiceWith = (role: string, others: Array<{ id: string; phone: string | null }> = []) => {
  const user = { id: userId, email: "shipper@example.com", fullName: "Tài", avatarUrl: null as string | null, role, isVerified: true, phone: "0901111111" as string | null };
  const prisma = {
    user: {
      findUnique: async () => user,
      findFirst: async ({ where }: { where: { phone: { in: string[] }; id: { not: string } } }) =>
        others.find((other) => other.id !== where.id.not && other.phone !== null && where.phone.in.includes(other.phone)) ?? null,
      update: async ({ data }: { data: Partial<typeof user> }) => Object.assign(user, data),
    },
  };
  const service = new AuthService(prisma as never);
  (service as unknown as { verifyAccessToken: () => { sub: string } }).verifyAccessToken = () => ({ sub: userId });
  return { service, user };
};

test("phone numbers: Vietnamese mobile only, stored as 0xxxxxxxxx (spaces, dots, +84 / 84 accepted)", async () => {
  const { normalizeVnPhone, phoneVariants } = await import("../phone");
  assert.equal(normalizeVnPhone("0901 234 567"), "0901234567");
  assert.equal(normalizeVnPhone("+84 901.234.567"), "0901234567");
  assert.equal(normalizeVnPhone("84901234567"), "0901234567");
  assert.equal(normalizeVnPhone("090-123-4567"), "0901234567");
  assert.equal(normalizeVnPhone("0123456789"), null); // 01x is no longer a mobile prefix
  assert.equal(normalizeVnPhone("12345"), null);
  assert.equal(normalizeVnPhone("09012345678"), null);
  assert.deepEqual(phoneVariants("0901234567"), ["0901234567", "+84901234567", "84901234567"]);
});

test("PATCH /me: a shipper changes their phone (normalized, returned on the user); invalid 400; taken 409; other roles 403", async () => {
  const logged: string[] = [];
  const original = console.info;
  console.info = (...args: unknown[]) => { logged.push(args.map(String).join(" ")); };
  try {
    const taken = [{ id: "22222222-2222-4222-8222-222222222222", phone: "+84912345678" }];
    const { service, user } = phoneServiceWith("SHIPPER", taken);
    await withServer(service, async (base) => {
      const saved = await patch(base, { phone: "+84 902.345.678" });
      assert.equal(saved.status, 200);
      assert.equal(user.phone, "0902345678");
      assert.equal((await saved.json()).user.phone, "0902345678");
      const invalid = await patch(base, { phone: "12345" });
      assert.equal(invalid.status, 400);
      assert.equal((await invalid.json()).code, "INVALID_PHONE");
      // Another account already has it (stored in an older +84 form): refused, nothing changes.
      const clash = await patch(base, { phone: "0912 345 678" });
      assert.equal(clash.status, 409);
      assert.deepEqual(await clash.json(), { error: "Số điện thoại đã được sử dụng", code: "PHONE_TAKEN" });
      assert.equal(user.phone, "0902345678");
      // Its own number again: fine (no clash with itself).
      assert.equal((await patch(base, { phone: "0902345678" })).status, 200);
    });
    // The audit line never contains the number.
    assert.equal(logged.some((line) => /\d{9}/.test(line)), false);
    assert.equal(logged.length, 1);
    for (const role of ["USER", "ADMIN"]) {
      const other = phoneServiceWith(role);
      await withServer(other.service, async (base) => {
        const refused = await patch(base, { phone: "0903456789" });
        assert.equal(refused.status, 403);
        assert.equal((await refused.json()).code, "PHONE_SHIPPER_ONLY");
        assert.equal(other.user.phone, "0901111111");
        // Their name still saves as before.
        assert.equal((await patch(base, { fullName: "Lan" })).status, 200);
      });
    }
  } finally {
    console.info = original;
  }
});
