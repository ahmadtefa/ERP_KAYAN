-- A refused second arrival of a sale key leaves a trail on the sale itself.
-- The key is unique, so a separate row is impossible; the columns say how many
-- times it happened, the fingerprint of the refused content, a short summary of
-- the difference, and who was signed in when it arrived. The content itself is
-- not stored.

ALTER TABLE "pos_sales"
  ADD COLUMN IF NOT EXISTS "refusedAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "lastRefusedHash" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "lastRefusedDiff" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "lastRefusedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lastRefusedBy" UUID;
