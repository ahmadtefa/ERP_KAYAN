-- Counting what arrived before it enters stock.
--
-- Nothing here changes an invoice that is not counted: the new status defaults
-- to NOT_REQUIRED, so every existing invoice and every invoice posted while the
-- setting is off keeps its goods in stock from the moment it is posted, with the
-- entries it has always had. A receipt line row is written only for an invoice
-- posted while counting was on.

-- CreateEnum
CREATE TYPE "PurchaseReceiptStatus" AS ENUM ('NOT_REQUIRED', 'AWAITING', 'RECEIVED');

-- AlterTable
ALTER TABLE "purchase_invoices"
  ADD COLUMN "receiptStatus" "PurchaseReceiptStatus" NOT NULL DEFAULT 'NOT_REQUIRED',
  ADD COLUMN "receivedAt" TIMESTAMP(3),
  ADD COLUMN "receivedBy" UUID;

-- CreateTable
CREATE TABLE "purchase_receipt_lines" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "invoiceLineId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "billedQty" DECIMAL(19,4) NOT NULL,
    "countedQty" DECIMAL(19,4) NOT NULL,
    "differenceQty" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "unitCost" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "differenceAmount" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" UUID,

    CONSTRAINT "purchase_receipt_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "purchase_receipt_lines_invoiceLineId_key" ON "purchase_receipt_lines"("invoiceLineId");

-- CreateIndex
CREATE INDEX "purchase_receipt_lines_companyId_invoiceId_idx" ON "purchase_receipt_lines"("companyId", "invoiceId");

-- AddForeignKey
ALTER TABLE "purchase_receipt_lines" ADD CONSTRAINT "purchase_receipt_lines_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "purchase_invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_receipt_lines" ADD CONSTRAINT "purchase_receipt_lines_invoiceLineId_fkey" FOREIGN KEY ("invoiceLineId") REFERENCES "purchase_invoice_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_receipt_lines" ADD CONSTRAINT "purchase_receipt_lines_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
