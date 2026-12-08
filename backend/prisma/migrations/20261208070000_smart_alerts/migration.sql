-- The four smart alerts compare numbers the company already holds. Each has a
-- switch of its own, and the two percentage thresholds and the stagnant days
-- are the company's own idea of "unusual" and "slow".
ALTER TABLE company_settings
  ADD COLUMN "smartAlertsEnabled" boolean NOT NULL DEFAULT true,
  ADD COLUMN "purchasePriceAlertEnabled" boolean NOT NULL DEFAULT true,
  ADD COLUMN "unusualDiscountPercent" integer NOT NULL DEFAULT 10,
  ADD COLUMN "salePriceGapPercent" integer NOT NULL DEFAULT 10,
  ADD COLUMN "negativeBalanceAlertEnabled" boolean NOT NULL DEFAULT true,
  ADD COLUMN "stagnantStockAlertEnabled" boolean NOT NULL DEFAULT true,
  ADD COLUMN "stagnantStockDays" integer NOT NULL DEFAULT 90;

ALTER TABLE company_settings ADD CONSTRAINT company_settings_smart_alert_ranges CHECK (
  "unusualDiscountPercent" BETWEEN 1 AND 100 AND
  "salePriceGapPercent" BETWEEN 1 AND 100 AND
  "stagnantStockDays" BETWEEN 7 AND 730
);
