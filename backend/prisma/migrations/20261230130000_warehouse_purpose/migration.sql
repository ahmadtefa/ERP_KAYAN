-- What a store is for.
--
-- A company keeps raw materials in one store and finished goods in another, and
-- until now the program could not tell them apart: every list offered every
-- store, so an issue could leave from the store the crop was about to land in.
-- GENERAL keeps every store that existed before this migration behaving exactly
-- as it did - nothing is guessed on somebody's behalf.
CREATE TYPE "WarehousePurpose" AS ENUM ('RAW', 'FINISHED', 'GENERAL');

ALTER TABLE "warehouses" ADD COLUMN "purpose" "WarehousePurpose" NOT NULL DEFAULT 'GENERAL';

CREATE INDEX "warehouses_companyId_purpose_idx" ON "warehouses" ("companyId", "purpose");
