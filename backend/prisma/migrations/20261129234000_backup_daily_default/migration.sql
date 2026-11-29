-- Automatic backups: a daily schedule is the default for NEW companies (was weekly).
-- Only the column default changes; no existing company_settings row is touched.
ALTER TABLE company_settings ALTER COLUMN "backupIntervalHours" SET DEFAULT 24;
