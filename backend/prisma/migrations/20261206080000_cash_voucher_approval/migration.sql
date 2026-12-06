-- A receipt or payment made by a user who cannot approve vouchers waits for an
-- approver: it is not posted until another user with cash.vouchers.approve posts
-- it with their own credentials on the same device. Additive only.
ALTER TABLE "cash_vouchers" ADD COLUMN IF NOT EXISTS "approvalRequired" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "cash_vouchers" ADD COLUMN IF NOT EXISTS "approvedBy" UUID;
ALTER TABLE "cash_vouchers" ADD COLUMN IF NOT EXISTS "approvedAt" TIMESTAMP(3);
