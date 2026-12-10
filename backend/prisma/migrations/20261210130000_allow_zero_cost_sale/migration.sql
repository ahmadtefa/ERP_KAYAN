-- Selling stock that carries no cost books the whole price as profit and leaves
-- the shelf's value behind it. The company decides whether that is allowed; the
-- default is to refuse it and ask for the cost.
ALTER TABLE "company_settings"
  ADD COLUMN IF NOT EXISTS "allowZeroCostSale" BOOLEAN NOT NULL DEFAULT false;
