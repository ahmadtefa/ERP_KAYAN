-- Reports and the posting-time availability check read by warehouse, item and
-- date. The existing (companyId, warehouseId, itemId) index does not cover
-- movementDate, so MAX(movementDate) and the slow/dead-stock NOT EXISTS walk
-- rows instead of the index.
CREATE INDEX IF NOT EXISTS "stock_movements_company_warehouse_item_date_idx"
  ON "stock_movements" ("companyId", "warehouseId", "itemId", "movementDate");

-- Live lots (positive remaining, not deleted) are what expiry and lot reports
-- read; closed lots never leave the table, so a partial index keeps those
-- reads off the dead rows.
CREATE INDEX IF NOT EXISTS "item_batches_live_expiry_idx"
  ON "item_batches" ("companyId", "warehouseId", "expiryDate")
  WHERE "remainingQuantity" > 0 AND "deletedAt" IS NULL;
