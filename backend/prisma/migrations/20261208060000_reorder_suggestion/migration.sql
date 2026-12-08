-- The reorder suggestion reads what the company already has: the balance, the
-- movements and how long a supplier takes. Lead time belongs on the item when
-- it differs from the supplier's usual, and on the supplier otherwise.
ALTER TABLE items ADD COLUMN "leadTimeDays" integer;
ALTER TABLE suppliers ADD COLUMN "leadTimeDays" integer;

ALTER TABLE company_settings
  ADD COLUMN "reorderEnabled" boolean NOT NULL DEFAULT true,
  ADD COLUMN "reorderDefaultLeadDays" integer NOT NULL DEFAULT 7,
  ADD COLUMN "reorderWindowDays" integer NOT NULL DEFAULT 30,
  ADD COLUMN "reorderSafetyDays" integer NOT NULL DEFAULT 7,
  ADD COLUMN "reorderMinLeadDays" integer NOT NULL DEFAULT 1;

ALTER TABLE items ADD CONSTRAINT items_lead_time_range CHECK ("leadTimeDays" IS NULL OR ("leadTimeDays" >= 1 AND "leadTimeDays" <= 180));
ALTER TABLE suppliers ADD CONSTRAINT suppliers_lead_time_range CHECK ("leadTimeDays" IS NULL OR ("leadTimeDays" >= 1 AND "leadTimeDays" <= 180));
ALTER TABLE company_settings ADD CONSTRAINT company_settings_reorder_ranges CHECK (
  "reorderDefaultLeadDays" BETWEEN 1 AND 180 AND
  "reorderWindowDays" BETWEEN 7 AND 365 AND
  "reorderSafetyDays" BETWEEN 0 AND 60 AND
  "reorderMinLeadDays" BETWEEN 1 AND 180
);
