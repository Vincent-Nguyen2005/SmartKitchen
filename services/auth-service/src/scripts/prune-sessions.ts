/**
 * One-off, idempotent data fix (QA 2026-11, L5): prunes stale session rows for every user, with the same rules as the
 * login / refresh prune and the daily cleanup (services/session-store.ts):
 * - expired refresh tokens;
 * - live refresh tokens beyond the newest 10 per user (oldest first; that device signs in again);
 * - Session rows not linked to a live refresh token (revoked, logged out, or rows from before the link existed).
 * Devices that are signed in keep working: their refresh tokens (the newest 10 per user) are kept, and a device's
 * next refresh creates its linked session row again.
 *
 * Inside the auth container (prints counts only, never ids, e-mails or tokens):
 *   node dist/scripts/prune-sessions.js            # dry run
 *   APPLY=1 node dist/scripts/prune-sessions.js    # apply, then run the dry run again: all zero
 */
import { PrismaClient } from ".prisma/client-auth";
import { MAX_ACTIVE_SESSIONS, planPrune, pruneSessions } from "../services/session-store";

const main = async (): Promise<void> => {
  const prisma = new PrismaClient();
  try {
    const before = { users: await prisma.user.count(), sessions: await prisma.session.count(), refreshTokens: await prisma.refreshToken.count() };
    const plan = await planPrune(prisma);
    const summary = {
      mode: process.env.APPLY === "1" ? "apply" : "dry-run",
      maxActiveSessionsPerUser: MAX_ACTIVE_SESSIONS,
      before,
      toDelete: { expiredRefreshTokens: plan.expiredTokenIds.length, overLimitRefreshTokens: plan.overLimitTokenIds.length, staleSessions: plan.staleSessions },
    };
    if (process.env.APPLY !== "1") {
      console.log(JSON.stringify(summary));
      return;
    }
    const deleted = await prisma.$transaction((client) => pruneSessions(client));
    const after = { users: await prisma.user.count(), sessions: await prisma.session.count(), refreshTokens: await prisma.refreshToken.count() };
    console.log(JSON.stringify({ ...summary, deleted, after }));
  } finally {
    await prisma.$disconnect();
  }
};

main().catch((error) => {
  console.error(JSON.stringify({ event: "prune_sessions_failed", message: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
});
