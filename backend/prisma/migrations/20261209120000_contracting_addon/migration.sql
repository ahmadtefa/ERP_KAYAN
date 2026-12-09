-- The contracting add-on («المقاولات»).
--
-- Its tables live next to the program's own, exactly as the contracts module's
-- do, and none of the program's tables is altered: the add-on carries a link
-- from a stock voucher to a contract in its own table, and reads it from the
-- one place in the posting path that already chooses where the counterpart of
-- a stock movement goes.
--
-- Nothing here exists for a company until it switches the add-on on, and
-- switching it off keeps every row.

-- Whether the add-on is on for a company, and the account its work in progress
-- posts to. One row per company that has ever switched it on.
CREATE TABLE IF NOT EXISTS "contracting_addon" (
  "companyId"    uuid PRIMARY KEY REFERENCES "companies"("id") ON DELETE CASCADE,
  "enabled"      boolean NOT NULL DEFAULT false,
  "wipAccountId" uuid NULL REFERENCES "accounts"("id") ON DELETE RESTRICT,
  "enabledAt"    timestamptz NULL,
  "enabledBy"    uuid NULL,
  "updatedAt"    timestamptz NOT NULL DEFAULT now()
);

-- A stock voucher (إذن صرف / إذن إضافة) against a contract. The link lives here,
-- not on the program's own stock document table.
CREATE TABLE IF NOT EXISTS "contracting_stock_links" (
  "stockDocumentId" uuid PRIMARY KEY,
  "companyId"       uuid NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "contractId"      uuid NOT NULL REFERENCES "contracts"("id") ON DELETE CASCADE,
  "createdAt"       timestamptz NOT NULL DEFAULT now(),
  "createdBy"       uuid NULL
);

CREATE INDEX IF NOT EXISTS "contracting_stock_links_contract_idx"
  ON "contracting_stock_links" ("companyId", "contractId");

-- A «فاتورة توريد وتركيب»: the add-on's own sales document.
CREATE TABLE IF NOT EXISTS "contracting_invoices" (
  "id"              uuid PRIMARY KEY,
  "companyId"       uuid NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "branchId"        uuid NOT NULL REFERENCES "branches"("id") ON DELETE RESTRICT,
  "contractId"      uuid NOT NULL REFERENCES "contracts"("id") ON DELETE RESTRICT,
  "customerId"      uuid NOT NULL REFERENCES "customers"("id") ON DELETE RESTRICT,
  "invoiceNumber"   varchar(40) NOT NULL,
  "invoiceDate"     date NOT NULL,
  -- LUMP: one total price for the station, the items carry quantities and no
  -- prices. ITEMIZED: a price per line.
  "pricingMode"     varchar(16) NOT NULL,
  "lumpAmount"      numeric(19,4) NOT NULL DEFAULT 0,
  "lumpTaxRate"     numeric(9,4) NOT NULL DEFAULT 0,
  "discountType"    varchar(16) NULL,
  "discountPercent" numeric(9,4) NOT NULL DEFAULT 0,
  "discountAmount"  numeric(19,4) NOT NULL DEFAULT 0,
  "subTotal"        numeric(19,4) NOT NULL DEFAULT 0,
  "taxAmount"       numeric(19,4) NOT NULL DEFAULT 0,
  "totalAmount"     numeric(19,4) NOT NULL DEFAULT 0,
  -- The work in progress this invoice took onto its own cost when it posted.
  "wipClosed"       numeric(19,4) NOT NULL DEFAULT 0,
  "status"          varchar(16) NOT NULL DEFAULT 'DRAFT',
  "journalEntryId"  uuid NULL,
  "postedAt"        timestamptz NULL,
  "postedBy"        uuid NULL,
  "cancelledAt"     timestamptz NULL,
  "cancelledBy"     uuid NULL,
  "notes"           text NULL,
  "createdAt"       timestamptz NOT NULL DEFAULT now(),
  "createdBy"       uuid NULL,
  CONSTRAINT "contracting_invoices_company_number_key" UNIQUE ("companyId", "invoiceNumber")
);

CREATE INDEX IF NOT EXISTS "contracting_invoices_contract_idx"
  ON "contracting_invoices" ("companyId", "contractId", "invoiceDate");

CREATE TABLE IF NOT EXISTS "contracting_invoice_lines" (
  "id"              uuid PRIMARY KEY,
  "invoiceId"       uuid NOT NULL REFERENCES "contracting_invoices"("id") ON DELETE CASCADE,
  "lineNumber"      integer NOT NULL,
  "itemId"          uuid NULL REFERENCES "items"("id") ON DELETE RESTRICT,
  "description"     text NULL,
  "quantity"        numeric(19,4) NOT NULL,
  "unitName"        varchar(40) NULL,
  "unitPrice"       numeric(19,4) NOT NULL DEFAULT 0,
  "taxRate"         numeric(9,4) NOT NULL DEFAULT 0,
  "lineTotal"       numeric(19,4) NOT NULL DEFAULT 0,
  "taxAmount"       numeric(19,4) NOT NULL DEFAULT 0,
  "grossLineTotal"  numeric(19,4) NOT NULL DEFAULT 0,
  CONSTRAINT "contracting_invoice_lines_number_key" UNIQUE ("invoiceId", "lineNumber")
);

CREATE INDEX IF NOT EXISTS "contracting_invoice_lines_invoice_idx"
  ON "contracting_invoice_lines" ("invoiceId");
