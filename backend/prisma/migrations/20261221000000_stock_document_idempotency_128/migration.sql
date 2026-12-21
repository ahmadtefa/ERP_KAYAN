-- The order-creation identity contract allows a key of 16 to 128 characters,
-- and the tables that record the same identity already store 128
-- (stock_document_creation_requests.requestKey, the order conversion keys).
-- This column was still 120, so a key of 121-128 characters passed every
-- check, wrote its creation request, and then failed at the document row with
-- "value too long" (a 123-character issue key did exactly that).
--
-- Widening only: existing keys are untouched, and the unique index on
-- ("companyId", "idempotencyKey") stays as it is.
ALTER TABLE "stock_documents" ALTER COLUMN "idempotencyKey" TYPE VARCHAR(128);
