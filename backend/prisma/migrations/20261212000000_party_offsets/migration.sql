-- A settlement between the two sides of one party: the same firm is a customer
-- and a supplier, and this document closes part of what it owes against part of
-- what we owe it. Dr payables / Cr receivables for one amount, and the invoices
-- it settles are marked paid, oldest first.
CREATE TYPE "PartyOffsetSide" AS ENUM ('SALES', 'PURCHASE');

CREATE TABLE "party_offsets" (
  "id" uuid NOT NULL,
  "companyId" uuid NOT NULL,
  "branchId" uuid NOT NULL,
  "offsetNumber" text NOT NULL,
  "offsetDate" date NOT NULL,
  "customerId" uuid NOT NULL,
  "supplierId" uuid NOT NULL,
  "amount" numeric(19,4) NOT NULL,
  "currency" varchar(3) NOT NULL DEFAULT 'EGP',
  "reference" text,
  "notes" text,
  "status" "InvoiceStatus" NOT NULL DEFAULT 'DRAFT',
  "journalEntryId" uuid,
  "postedAt" timestamp(3),
  "reversalOfId" uuid,
  "createdBy" uuid,
  "deletedAt" timestamp(3),
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamp(3) NOT NULL,
  CONSTRAINT "party_offsets_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "party_offset_lines" (
  "id" uuid NOT NULL,
  "offsetId" uuid NOT NULL,
  "side" "PartyOffsetSide" NOT NULL,
  "invoiceId" uuid NOT NULL,
  "amount" numeric(19,4) NOT NULL,
  CONSTRAINT "party_offset_lines_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "party_offsets_companyId_offsetNumber_key" ON "party_offsets"("companyId", "offsetNumber");
CREATE INDEX "party_offsets_companyId_customerId_idx" ON "party_offsets"("companyId", "customerId");
CREATE INDEX "party_offsets_companyId_supplierId_idx" ON "party_offsets"("companyId", "supplierId");
CREATE INDEX "party_offsets_companyId_offsetDate_idx" ON "party_offsets"("companyId", "offsetDate");
CREATE INDEX "party_offset_lines_offsetId_idx" ON "party_offset_lines"("offsetId");
CREATE INDEX "party_offset_lines_invoiceId_idx" ON "party_offset_lines"("invoiceId");

ALTER TABLE "party_offset_lines" ADD CONSTRAINT "party_offset_lines_offsetId_fkey"
  FOREIGN KEY ("offsetId") REFERENCES "party_offsets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "company_settings" ADD COLUMN "partyOffsetEnabled" boolean NOT NULL DEFAULT true;
