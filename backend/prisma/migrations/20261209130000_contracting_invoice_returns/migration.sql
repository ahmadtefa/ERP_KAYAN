-- «مردود على فاتورة توريد وتركيب»: a sales return against a posted
-- supply-and-install invoice. Its own table, because the add-on links to the
-- program's documents rather than changing them.
CREATE TABLE "contracting_invoice_returns" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "contractId" UUID NOT NULL,
    "returnNumber" TEXT NOT NULL,
    "returnDate" DATE NOT NULL,
    "net" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "tax" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "total" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "cost" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "reason" TEXT,
    "journalEntryId" UUID,
    "postedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" UUID,
    CONSTRAINT "contracting_invoice_returns_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "contracting_invoice_returns_companyId_returnNumber_key"
    ON "contracting_invoice_returns"("companyId", "returnNumber");
CREATE INDEX "contracting_invoice_returns_invoiceId_idx"
    ON "contracting_invoice_returns"("invoiceId");
CREATE INDEX "contracting_invoice_returns_contractId_idx"
    ON "contracting_invoice_returns"("contractId");
