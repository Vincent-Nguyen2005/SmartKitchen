-- E-mail OTP stored as a hash with a per-code wrong-attempt counter (QA report 2026-11, finding M3).
-- Codes issued before this migration were stored in plain text: they are cleared (the user requests a new code;
-- codes live 5 minutes anyway). The expiry is cleared too, so no resend cooldown blocks the new request.
ALTER TABLE "User" RENAME COLUMN "otpCode" TO "otpCodeHash";
UPDATE "User" SET "otpCodeHash" = NULL, "otpExpiresAt" = NULL WHERE "otpCodeHash" IS NOT NULL;
ALTER TABLE "User" ADD COLUMN "otpAttempts" INTEGER NOT NULL DEFAULT 0;
