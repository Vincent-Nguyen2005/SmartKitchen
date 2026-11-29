/** QA 2026-11, L5: one session row per device, pruned on login / refresh, at most 10 per user, data fix idempotent. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrismaClient } from ".prisma/client-auth";
import { AuthService } from "./auth.service";
import { MAX_ACTIVE_SESSIONS, planPrune, pruneSessions, startSessionCleanup } from "./session-store";

type Token = { id: string; token: string; userId: string; expiresAt: Date; createdAt: Date };
type Session = { id: string; userId: string; token: string; refreshTokenId: string | null; ipAddress?: string; userAgent?: string; createdAt: Date };
type Where = Record<string, any>;

/** In-memory RefreshToken / Session tables with the database's ON DELETE SET NULL on Session.refreshTokenId. */
const makeDb = () => {
  const tokens: Token[] = [];
  const sessions: Session[] = [];
  let id = 0;
  let clock = Date.parse("2026-11-29T00:00:00Z");
  const nextId = () => `00000000-0000-4000-8000-${String(++id).padStart(12, "0")}`;
  const tokenMatch = (row: Token, where: Where = {}) =>
    (where.id === undefined || (typeof where.id === "string" ? row.id === where.id : where.id.in.includes(row.id)))
    && (where.userId === undefined || row.userId === where.userId)
    && (where.token === undefined || (typeof where.token === "string" ? row.token === where.token : where.token.in.includes(row.token)))
    && (where.expiresAt?.gt === undefined || row.expiresAt > where.expiresAt.gt)
    && (where.expiresAt?.lte === undefined || row.expiresAt <= where.expiresAt.lte);
  const sessionMatch = (row: Session, where: Where = {}): boolean =>
    (where.id === undefined || row.id === where.id)
    && (where.userId === undefined || row.userId === where.userId)
    && (where.token === undefined || row.token === where.token)
    && (!("refreshTokenId" in where) || (where.refreshTokenId === null ? row.refreshTokenId === null : typeof where.refreshTokenId === "string" ? row.refreshTokenId === where.refreshTokenId : where.refreshTokenId.in.includes(row.refreshTokenId)))
    && (where.refreshToken === undefined || tokens.some((token) => token.id === row.refreshTokenId && tokenMatch(token, where.refreshToken)))
    && (where.OR === undefined || where.OR.some((part: Where) => sessionMatch(row, part)));
  const db = {
    refreshToken: {
      create: async ({ data }: { data: Omit<Token, "id" | "createdAt"> }) => { const row = { ...data, id: nextId(), createdAt: new Date(clock++) }; tokens.push(row); return row; },
      findUnique: async ({ where }: { where: { token: string } }) => { const row = tokens.find((t) => t.token === where.token); return row ? { ...row, user: users.get(row.userId) } : null; },
      findMany: async ({ where }: { where?: Where }) => tokens.filter((t) => tokenMatch(t, where)).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id)),
      deleteMany: async ({ where }: { where: Where }) => {
        const gone = tokens.filter((t) => tokenMatch(t, where));
        for (const row of gone) { tokens.splice(tokens.indexOf(row), 1); for (const s of sessions) if (s.refreshTokenId === row.id) s.refreshTokenId = null; }
        return { count: gone.length };
      },
    },
    session: {
      create: async ({ data }: { data: Omit<Session, "id" | "createdAt"> }) => { const row = { ...data, id: nextId(), createdAt: new Date(clock++) } as Session; sessions.push(row); return row; },
      updateMany: async ({ where, data }: { where: Where; data: Partial<Session> }) => { const rows = sessions.filter((s) => sessionMatch(s, where)); for (const row of rows) Object.assign(row, data); return { count: rows.length }; },
      findFirst: async ({ where }: { where: Where }) => sessions.find((s) => sessionMatch(s, where)) ?? null,
      count: async ({ where }: { where?: Where } = {}) => sessions.filter((s) => sessionMatch(s, where)).length,
      deleteMany: async ({ where }: { where: Where }) => { const gone = sessions.filter((s) => sessionMatch(s, where)); for (const row of gone) sessions.splice(sessions.indexOf(row), 1); return { count: gone.length }; },
    },
    $transaction: async (run: unknown) => (typeof run === "function" ? run(db) : Promise.all(run as Promise<unknown>[])),
  };
  const users = new Map<string, object>();
  return { db, tokens, sessions, users, nextId, client: db as unknown as PrismaClient };
};

const userA = { id: "11111111-1111-4111-8111-111111111111", email: "a@example.test", role: "USER", isVerified: true, disabledAt: null, fullName: null, avatarUrl: null, phone: null };
const issue = (service: AuthService, context?: { userAgent?: string }) =>
  (service as unknown as { issueTokens: (u: typeof userA, c?: object) => Promise<{ refreshToken: string }> }).issueTokens(userA, context);

test("a refresh moves the device's session row instead of adding one; logout removes it", async () => {
  const { client, tokens, sessions, users } = makeDb();
  users.set(userA.id, userA);
  const service = new AuthService(client, "test-secret");
  const phone = await issue(service, { userAgent: "phone" });
  await issue(service, { userAgent: "web" });
  assert.equal(sessions.length, 2);
  const phoneRow = sessions.find((s) => s.userAgent === "phone")!;

  let current = phone.refreshToken;
  for (let i = 0; i < 5; i += 1) current = (await service.refresh(current, { userAgent: "phone" })).refreshToken;
  assert.equal(sessions.length, 2, "five refreshes, still one row per device");
  assert.equal(tokens.length, 2);
  assert.equal(sessions.find((s) => s.userAgent === "phone")!.id, phoneRow.id, "the same row, moved to the new token");
  assert.ok(sessions.every((s) => tokens.some((t) => t.id === s.refreshTokenId)));

  await service.logout(current);
  assert.equal(sessions.length, 1);
  assert.equal(tokens.length, 1);
  await assert.rejects(service.refresh(current), /INVALID_REFRESH_TOKEN/);
});

test("at most 10 signed-in devices per user: the oldest is revoked first", async () => {
  const { client, tokens, sessions, users } = makeDb();
  users.set(userA.id, userA);
  const service = new AuthService(client, "test-secret");
  const devices = [];
  for (let i = 0; i < MAX_ACTIVE_SESSIONS + 2; i += 1) devices.push(await issue(service, { userAgent: `d${i}` }));
  assert.equal(tokens.length, MAX_ACTIVE_SESSIONS);
  assert.equal(sessions.length, MAX_ACTIVE_SESSIONS);
  assert.deepEqual(sessions.map((s) => s.userAgent).sort(), Array.from({ length: 10 }, (_, i) => `d${i + 2}`).sort());
  await assert.rejects(service.refresh(devices[0].refreshToken), /INVALID_REFRESH_TOKEN/);
  await service.refresh(devices[2].refreshToken); // the oldest kept device still works
});

test("legacy and revoked rows are pruned on the user's next sign-in; signed-in devices keep working", async () => {
  const { client, db, tokens, sessions, users, nextId } = makeDb();
  users.set(userA.id, userA);
  const service = new AuthService(client, "test-secret");
  const device = await issue(service);
  // Rows from before the link existed (one per old refresh) and an expired refresh token of another device.
  for (let i = 0; i < 50; i += 1) sessions.push({ id: nextId(), userId: userA.id, token: `old-${i}`, refreshTokenId: null, createdAt: new Date(0) });
  await db.refreshToken.create({ data: { token: "expired-hash", userId: userA.id, expiresAt: new Date(Date.now() - 1000) } });
  assert.equal(sessions.length, 51);

  await service.refresh(device.refreshToken);
  assert.equal(sessions.length, 1);
  assert.equal(tokens.length, 1);
});

test("data fix: dry run counts, apply deletes, second dry run is all zero (idempotent)", async () => {
  const { client, db, tokens, sessions, nextId } = makeDb();
  const now = new Date();
  const userB = "22222222-2222-4222-8222-222222222222";
  const live = async (userId: string) => { const t = await db.refreshToken.create({ data: { token: nextId(), userId, expiresAt: new Date(now.getTime() + 86_400_000) } }); sessions.push({ id: nextId(), userId, token: "jwt", refreshTokenId: t.id, createdAt: now }); return t; };
  for (let i = 0; i < 12; i += 1) await live(userA.id);
  await live(userB);
  await db.refreshToken.create({ data: { token: "e1", userId: userB, expiresAt: new Date(now.getTime() - 1) } });
  for (let i = 0; i < 30; i += 1) sessions.push({ id: nextId(), userId: userB, token: `old-${i}`, refreshTokenId: null, createdAt: new Date(0) });

  const plan = await planPrune(client, undefined, now);
  assert.deepEqual({ expired: plan.expiredTokenIds.length, over: plan.overLimitTokenIds.length, stale: plan.staleSessions }, { expired: 1, over: 2, stale: 32 });
  assert.equal(tokens.length, 14, "a dry run changes nothing");

  assert.deepEqual(await pruneSessions(client, undefined, now), { expiredTokens: 1, overLimitTokens: 2, staleSessions: 32 });
  assert.equal(tokens.length, 11);
  assert.equal(sessions.length, 11);
  const again = await planPrune(client, undefined, now);
  assert.deepEqual({ expired: again.expiredTokenIds.length, over: again.overLimitTokenIds.length, stale: again.staleSessions }, { expired: 0, over: 0, stale: 0 });
  assert.deepEqual(await pruneSessions(client, undefined, now), { expiredTokens: 0, overLimitTokens: 0, staleSessions: 0 });
});

test("daily cleanup runs at start and logs counts only; a failure is logged, not thrown", async () => {
  const { client } = makeDb();
  const lines: string[] = [];
  const stop = startSessionCleanup(client, { log: (line) => lines.push(line), intervalMs: 60_000 });
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  stop();
  assert.match(lines[0], /"event":"session_cleanup","expiredTokens":0,"overLimitTokens":0,"staleSessions":0/);
  const broken = { refreshToken: { findMany: async () => { throw new Error("db down"); } } } as unknown as PrismaClient;
  const stopBroken = startSessionCleanup(broken, { log: (line) => lines.push(line) });
  await new Promise((resolve) => setImmediate(resolve));
  stopBroken();
  assert.match(lines[1], /session_cleanup_failed/);
});
