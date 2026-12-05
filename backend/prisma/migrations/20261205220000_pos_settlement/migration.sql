-- Point of sale: how a sale was paid and the receipts that settle its invoice.
-- Additive only. A KAYAN-only company never touches these columns.

ALTER TABLE "pos_devices"
  ADD COLUMN IF NOT EXISTS "bankAccountId" UUID;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pos_devices_bank_account_fk') THEN
    ALTER TABLE "pos_devices" ADD CONSTRAINT "pos_devices_bank_account_fk"
      FOREIGN KEY ("bankAccountId") REFERENCES "cash_accounts"("id") ON DELETE RESTRICT;
  END IF;
END $$;

ALTER TABLE "pos_sales"
  ADD COLUMN IF NOT EXISTS "cashAmount" DECIMAL(19,4),
  ADD COLUMN IF NOT EXISTS "cardAmount" DECIMAL(19,4),
  ADD COLUMN IF NOT EXISTS "cashVoucherId" UUID,
  ADD COLUMN IF NOT EXISTS "cardVoucherId" UUID,
  ADD COLUMN IF NOT EXISTS "settledAt" TIMESTAMP(3);
