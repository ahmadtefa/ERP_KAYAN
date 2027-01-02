-- What an item is: a material a run consumes, a finished product a run makes
-- and a sale leaves with, or both/neither. Existing items become GENERAL,
-- which is what they were before the column existed.
CREATE TYPE "ItemType" AS ENUM ('RAW', 'FINISHED', 'GENERAL');
ALTER TABLE "items" ADD COLUMN "type" "ItemType" NOT NULL DEFAULT 'GENERAL';
