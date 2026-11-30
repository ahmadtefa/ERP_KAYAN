-- Item units carry a printed abbreviation, a whole-units-only flag, where the
-- unit may be chosen (sales / purchases) and a display order. The application
-- code reads and writes these; the table did not have them. Additive only:
-- every existing unit keeps its behaviour (fractions allowed, usable in both).
ALTER TABLE "item_units"
  ADD COLUMN IF NOT EXISTS "abbreviation" TEXT,
  ADD COLUMN IF NOT EXISTS "allowFraction" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "usedInSales" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "usedInPurchases" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "sortOrder" INTEGER NOT NULL DEFAULT 0;
