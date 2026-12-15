-- A retry after a dropped connection must return the invoice it already
-- created, not create a second one. The key travels with the creating request
-- and the unique index is the guard that holds even for two simultaneous
-- retries. Nullable, so invoices created without a key are unaffected.
ALTER TABLE "sales_invoices" ADD COLUMN "idempotencyKey" VARCHAR(120);

CREATE UNIQUE INDEX "sales_invoice_idempotency_key"
    ON "sales_invoices"("companyId", "idempotencyKey");
