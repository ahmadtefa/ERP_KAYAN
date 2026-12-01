-- A lot receipt carries a permanent request key chosen by the client for one pending action.
-- A retry with the same key (after a dropped connection, an app restart or the 24h window of the
-- generic idempotency layer) finds the first movement instead of receiving the goods twice.
ALTER TABLE "stock_movements" ADD COLUMN "requestKey" VARCHAR(100);
CREATE UNIQUE INDEX "stock_movements_company_request_key_uq"
  ON "stock_movements" ("companyId", "requestKey")
  WHERE "requestKey" IS NOT NULL;
