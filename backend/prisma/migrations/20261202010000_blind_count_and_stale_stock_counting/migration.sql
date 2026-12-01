-- A company may run its stock counts blind: the counter does not see the
-- system quantity or the difference. Off by default, so every existing
-- company keeps the visible behaviour it has today.
ALTER TABLE "company_settings" ADD COLUMN "blindStockCount" BOOLEAN NOT NULL DEFAULT false;

-- How long an open count may stay open before the scanner raises a notice.
-- 0 turns the notice off; 24 hours is the default.
ALTER TABLE "company_settings" ADD COLUMN "staleStockCountHours" INTEGER NOT NULL DEFAULT 24;
