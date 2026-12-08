-- The daily summary: one day's figures in a paragraph and a table. It only
-- reads the day's documents and the balances the company already holds.
ALTER TABLE company_settings
  ADD COLUMN "dailySummaryEnabled" boolean NOT NULL DEFAULT true,
  ADD COLUMN "dailySummaryAfterShiftClose" boolean NOT NULL DEFAULT true,
  ADD COLUMN "dailySummaryTopItems" integer NOT NULL DEFAULT 5,
  ADD COLUMN "dailySummaryTopDebtors" integer NOT NULL DEFAULT 1;

ALTER TABLE company_settings ADD CONSTRAINT company_settings_daily_summary_ranges CHECK (
  "dailySummaryTopItems" BETWEEN 1 AND 20 AND
  "dailySummaryTopDebtors" BETWEEN 1 AND 20
);
