-- Point of sale: cashier badge, and who/which shift a sale belongs to.
-- Additive only. A KAYAN-only company never reads these columns.

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "badgeCodeHash" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "badgeSetAt" TIMESTAMP(3);

-- One badge code belongs to one person in a company. NULLs do not clash.
CREATE UNIQUE INDEX IF NOT EXISTS "users_company_badge_key" ON "users"("companyId", "badgeCodeHash");

ALTER TABLE "pos_sales"
  ADD COLUMN IF NOT EXISTS "cashierUserId" UUID,
  ADD COLUMN IF NOT EXISTS "shiftId" VARCHAR(64);

CREATE INDEX IF NOT EXISTS "pos_sales_companyId_deviceId_shiftId_idx" ON "pos_sales"("companyId", "deviceId", "shiftId");
