-- Transfer lines carry the shelf the goods leave from and the shelf they are
-- put away on. Both columns are nullable: rows written before locations
-- existed stay valid, and an item that is not location-managed on a side
-- simply carries null there.
ALTER TABLE "stock_transfer_lines"
  ADD COLUMN "sourceStorageLocationId" uuid,
  ADD COLUMN "toStorageLocationId" uuid;

ALTER TABLE "stock_transfer_lines"
  ADD CONSTRAINT "stock_transfer_lines_sourceStorageLocationId_fkey"
    FOREIGN KEY ("sourceStorageLocationId") REFERENCES "storage_locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "stock_transfer_lines_toStorageLocationId_fkey"
    FOREIGN KEY ("toStorageLocationId") REFERENCES "storage_locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "stock_transfer_lines_sourceStorageLocationId_idx" ON "stock_transfer_lines"("sourceStorageLocationId");
CREATE INDEX "stock_transfer_lines_toStorageLocationId_idx" ON "stock_transfer_lines"("toStorageLocationId");
