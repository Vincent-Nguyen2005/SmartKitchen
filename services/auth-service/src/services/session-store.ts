import type { Prisma, PrismaClient } from ".prisma/client-auth";

/**
 * Device sessions (QA 2026-11, L5). What keeps a device signed in is its refresh token (rotated on every refresh);
 * access tokens are stateless JWTs. A `Session` row describes one signed-in device (last access token, IP, user agent)
 * and is linked to that device's current refresh token (`refreshTokenId`). A refresh MOVES the row onto the new token
 * instead of adding a row (before: one new row per refresh, 396 rows for 6 users).
 *
 * Pruned on every login / refresh (that user) and by the daily cleanup (everyone):
 * - refresh tokens past their expiry;
 * - refresh tokens beyond the newest MAX_ACTIVE_SESSIONS per user (the oldest are revoked first: that device has to
 *   sign in again);
 * - sessions not linked to a live refresh token (revoked, logged out, expired, or rows from before the link existed).
 * Deleting a Session row never signs anyone out; only revoking a refresh token does.
 */
export const MAX_ACTIVE_SESSIONS = 10;

type Client = PrismaClient | Prisma.TransactionClient;

export type SessionContext = { ipAddress?: string; userAgent?: string };

/** Records the device session of a newly issued refresh token: the previous row of this device moves, else a new row. */
export async function recordSession(
  client: Client,
  input: { userId: string; refreshTokenId: string; accessToken: string; previousSessionId?: string | null } & SessionContext,
): Promise<void> {
  const data = { refreshTokenId: input.refreshTokenId, token: input.accessToken, ipAddress: input.ipAddress, userAgent: input.userAgent };
  if (input.previousSessionId) {
    const moved = await client.session.updateMany({ where: { id: input.previousSessionId, userId: input.userId }, data });
    if (moved.count === 1) return;
  }
  await client.session.create({ data: { userId: input.userId, ...data } });
}

/** The session row of a refresh token (to move it on refresh), or null. */
export async function sessionOf(client: Client, refreshTokenId: string): Promise<string | null> {
  return (await client.session.findFirst({ where: { refreshTokenId }, select: { id: true } }))?.id ?? null;
}

export type PrunePlan = { expiredTokenIds: string[]; overLimitTokenIds: string[]; staleSessions: number };
export type PruneResult = { expiredTokens: number; overLimitTokens: number; staleSessions: number };

const staleSessionWhere = (userId: string | undefined, revokedTokenIds: string[]): Prisma.SessionWhereInput => ({
  ...(userId ? { userId } : {}),
  OR: [{ refreshTokenId: null }, ...(revokedTokenIds.length > 0 ? [{ refreshTokenId: { in: revokedTokenIds } }] : [])],
});

/** What a prune would delete (for one user, or everyone): the data-fix dry run prints these counts. */
export async function planPrune(client: Client, userId?: string, now: Date = new Date(), max: number = MAX_ACTIVE_SESSIONS): Promise<PrunePlan> {
  const tokens = await client.refreshToken.findMany({
    where: userId ? { userId } : {},
    select: { id: true, userId: true, expiresAt: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  const expiredTokenIds: string[] = [];
  const overLimitTokenIds: string[] = [];
  const live = new Map<string, number>();
  for (const token of tokens) {
    if (token.expiresAt <= now) { expiredTokenIds.push(token.id); continue; }
    const rank = (live.get(token.userId) ?? 0) + 1;
    live.set(token.userId, rank);
    if (rank > max) overLimitTokenIds.push(token.id);
  }
  const staleSessions = await client.session.count({ where: staleSessionWhere(userId, [...expiredTokenIds, ...overLimitTokenIds]) });
  return { expiredTokenIds, overLimitTokenIds, staleSessions };
}

/** Applies the prune (idempotent: a second run finds nothing). */
export async function pruneSessions(client: Client, userId?: string, now: Date = new Date(), max: number = MAX_ACTIVE_SESSIONS): Promise<PruneResult> {
  const plan = await planPrune(client, userId, now, max);
  const revoked = [...plan.expiredTokenIds, ...plan.overLimitTokenIds];
  // Sessions first (their link still names the token), then the tokens.
  const sessions = await client.session.deleteMany({ where: staleSessionWhere(userId, revoked) });
  const expired = plan.expiredTokenIds.length > 0
    ? await client.refreshToken.deleteMany({ where: { id: { in: plan.expiredTokenIds }, expiresAt: { lte: now } } })
    : { count: 0 };
  const overLimit = plan.overLimitTokenIds.length > 0 ? await client.refreshToken.deleteMany({ where: { id: { in: plan.overLimitTokenIds } } }) : { count: 0 };
  return { expiredTokens: expired.count, overLimitTokens: overLimit.count, staleSessions: sessions.count };
}

/** Daily cleanup (ENABLE_JOBS=true): prunes every user once at start-up, then every 24 h. Returns a stop function. */
export function startSessionCleanup(prisma: PrismaClient, options: { intervalMs?: number; log?: (line: string) => void } = {}): () => void {
  const log = options.log ?? ((line: string) => console.info(line));
  const run = async () => {
    try {
      const result = await pruneSessions(prisma);
      log(JSON.stringify({ event: "session_cleanup", ...result }));
    } catch (error) {
      log(JSON.stringify({ event: "session_cleanup_failed", message: error instanceof Error ? error.message : String(error) }));
    }
  };
  void run();
  const timer = setInterval(() => void run(), options.intervalMs ?? 24 * 60 * 60 * 1000);
  timer.unref();
  return () => clearInterval(timer);
}
