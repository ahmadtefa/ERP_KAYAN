-- How each customer is described: two lengths of time and two switches. The
-- classification itself is computed from the invoices and balances, never
-- stored, so a change here restates every customer the next time it is read.
ALTER TABLE company_settings
  ADD COLUMN "customerClassificationEnabled" boolean NOT NULL DEFAULT true,
  ADD COLUMN "customerOverdueDays" integer NOT NULL DEFAULT 30,
  ADD COLUMN "customerDormantDays" integer NOT NULL DEFAULT 90,
  ADD COLUMN "customerClassificationReason" boolean NOT NULL DEFAULT true;

ALTER TABLE company_settings ADD CONSTRAINT company_settings_customer_classification_ranges CHECK (
  "customerOverdueDays" BETWEEN 1 AND 365 AND
  "customerDormantDays" BETWEEN 7 AND 730
);
