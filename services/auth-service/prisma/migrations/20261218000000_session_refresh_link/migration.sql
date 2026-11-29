-- QA 2026-11, L5: a Session row is the device session of one refresh token (moved on refresh, not added).
-- Existing rows stay unlinked (NULL) and are pruned on the user's next login / refresh, by the daily cleanup, or by
-- the one-off data fix (dist/scripts/prune-sessions.js). Deleting them signs nobody out: refresh tokens are untouched.
ALTER TABLE "Session" ADD COLUMN "refreshTokenId" UUID;
CREATE UNIQUE INDEX "Session_refreshTokenId_key" ON "Session"("refreshTokenId");
ALTER TABLE "Session" ADD CONSTRAINT "Session_refreshTokenId_fkey" FOREIGN KEY ("refreshTokenId") REFERENCES "RefreshToken"("id") ON DELETE SET NULL ON UPDATE CASCADE;
