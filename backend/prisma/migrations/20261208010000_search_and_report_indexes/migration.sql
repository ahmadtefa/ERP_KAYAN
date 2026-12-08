-- Indexes for the two things that were slow on real data: text search in the
-- pickers and number boxes, and the report queries that filter posted
-- documents by company and date.

-- Trigram matching. The item, customer and supplier pickers, and the invoice,
-- voucher and entry number boxes, all filter with ILIKE '%...%'. A btree index
-- cannot serve a leading wildcard, so those queries read the whole table.
--
-- pg_trgm is an extension, and a PostgreSQL build can be missing it (the
-- embedded engine the integration suites run on has no contrib modules at
-- all). A migration that refuses to run without it would make the whole schema
-- unbuildable there, so the extension and the indexes that need it are best
-- effort: present where it exists, skipped where it does not, and the
-- application still works - the search just reads more rows.
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_trgm is not available in this database; trigram indexes are skipped.';
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    -- Items: name in either language, code, and barcode.
    CREATE INDEX IF NOT EXISTS items_name_en_trgm_idx
      ON items USING gin ("nameEn" gin_trgm_ops) WHERE "deletedAt" IS NULL;
    CREATE INDEX IF NOT EXISTS items_name_ar_trgm_idx
      ON items USING gin ("nameAr" gin_trgm_ops) WHERE "deletedAt" IS NULL;
    CREATE INDEX IF NOT EXISTS items_code_trgm_idx
      ON items USING gin (code gin_trgm_ops) WHERE "deletedAt" IS NULL;

    -- Customers.
    CREATE INDEX IF NOT EXISTS customers_name_en_trgm_idx
      ON customers USING gin ("nameEn" gin_trgm_ops) WHERE "deletedAt" IS NULL;
    CREATE INDEX IF NOT EXISTS customers_name_ar_trgm_idx
      ON customers USING gin ("nameAr" gin_trgm_ops) WHERE "deletedAt" IS NULL;
    CREATE INDEX IF NOT EXISTS customers_code_trgm_idx
      ON customers USING gin (code gin_trgm_ops) WHERE "deletedAt" IS NULL;
    CREATE INDEX IF NOT EXISTS customers_phone_trgm_idx
      ON customers USING gin (phone gin_trgm_ops) WHERE phone IS NOT NULL AND "deletedAt" IS NULL;

    -- Suppliers.
    CREATE INDEX IF NOT EXISTS suppliers_name_en_trgm_idx
      ON suppliers USING gin ("nameEn" gin_trgm_ops) WHERE "deletedAt" IS NULL;
    CREATE INDEX IF NOT EXISTS suppliers_name_ar_trgm_idx
      ON suppliers USING gin ("nameAr" gin_trgm_ops) WHERE "deletedAt" IS NULL;
    CREATE INDEX IF NOT EXISTS suppliers_code_trgm_idx
      ON suppliers USING gin (code gin_trgm_ops) WHERE "deletedAt" IS NULL;
    CREATE INDEX IF NOT EXISTS suppliers_phone_trgm_idx
      ON suppliers USING gin (phone gin_trgm_ops) WHERE phone IS NOT NULL AND "deletedAt" IS NULL;

    -- Document numbers, typed a few characters at a time.
    CREATE INDEX IF NOT EXISTS sales_invoices_number_trgm_idx
      ON sales_invoices USING gin ("invoiceNumber" gin_trgm_ops) WHERE "deletedAt" IS NULL;
    CREATE INDEX IF NOT EXISTS purchase_invoices_number_trgm_idx
      ON purchase_invoices USING gin ("invoiceNumber" gin_trgm_ops) WHERE "deletedAt" IS NULL;
    CREATE INDEX IF NOT EXISTS cash_vouchers_number_trgm_idx
      ON cash_vouchers USING gin ("voucherNumber" gin_trgm_ops) WHERE "deletedAt" IS NULL;
    CREATE INDEX IF NOT EXISTS journal_entries_number_trgm_idx
      ON journal_entries USING gin ("entryNumber" gin_trgm_ops);
  END IF;
END $$;

-- A barcode is scanned, not typed, so it is matched exactly.
CREATE INDEX IF NOT EXISTS items_company_barcode_idx
  ON items ("companyId", barcode) WHERE barcode IS NOT NULL AND "deletedAt" IS NULL;

-- The reports ask the same question every time: this company's posted, not
-- deleted documents up to a date. The old indexes covered company+status and
-- company+date separately, so the planner still had to read the date range and
-- filter status row by row.
CREATE INDEX IF NOT EXISTS sales_invoices_company_status_date_idx
  ON sales_invoices ("companyId", status, "invoiceDate") WHERE "deletedAt" IS NULL;
CREATE INDEX IF NOT EXISTS purchase_invoices_company_status_date_idx
  ON purchase_invoices ("companyId", status, "invoiceDate") WHERE "deletedAt" IS NULL;
CREATE INDEX IF NOT EXISTS cash_vouchers_company_status_date_idx
  ON cash_vouchers ("companyId", status, "voucherDate") WHERE "deletedAt" IS NULL;
CREATE INDEX IF NOT EXISTS journal_entries_company_status_date_idx
  ON journal_entries ("companyId", status, "entryDate");

-- The ledger and the party balances read one party's documents over a date
-- range; the customer/supplier columns had no date beside them.
CREATE INDEX IF NOT EXISTS sales_invoices_company_customer_status_date_idx
  ON sales_invoices ("companyId", "customerId", status, "invoiceDate") WHERE "deletedAt" IS NULL;
CREATE INDEX IF NOT EXISTS purchase_invoices_company_supplier_status_date_idx
  ON purchase_invoices ("companyId", "supplierId", status, "invoiceDate") WHERE "deletedAt" IS NULL;
CREATE INDEX IF NOT EXISTS cash_vouchers_company_customer_date_idx
  ON cash_vouchers ("companyId", "customerId", "voucherDate")
  WHERE "customerId" IS NOT NULL AND "deletedAt" IS NULL;
CREATE INDEX IF NOT EXISTS cash_vouchers_company_supplier_date_idx
  ON cash_vouchers ("companyId", "supplierId", "voucherDate")
  WHERE "supplierId" IS NOT NULL AND "deletedAt" IS NULL;

-- Stock: the item-level stock screens ask for one company's balance rows in
-- item order, and the movement reports filter by company and date.
CREATE INDEX IF NOT EXISTS stock_movements_company_date_idx
  ON stock_movements ("companyId", "movementDate");
