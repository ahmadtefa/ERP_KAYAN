-- Company-level edition switch: FULL (default, nothing changes) or
-- WAREHOUSE_ONLY (sales, purchasing, accounting and the rest are closed on the
-- server and hidden in the app). Additive and reversible: no data is touched.
ALTER TABLE "company_settings"
  ADD COLUMN IF NOT EXISTS "editionMode" VARCHAR(32) NOT NULL DEFAULT 'FULL';
