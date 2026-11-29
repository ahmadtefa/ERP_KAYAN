-- Indexes for the lists, statements and balance reports that filter by party or branch.
-- Without them a customer statement or a branch-scoped list reads every invoice of the company.
CREATE INDEX IF NOT EXISTS "sales_invoices_companyId_customerId_invoiceDate_idx" ON "sales_invoices"("companyId", "customerId", "invoiceDate");
CREATE INDEX IF NOT EXISTS "sales_invoices_companyId_branchId_invoiceDate_idx" ON "sales_invoices"("companyId", "branchId", "invoiceDate");
CREATE INDEX IF NOT EXISTS "purchase_invoices_companyId_supplierId_invoiceDate_idx" ON "purchase_invoices"("companyId", "supplierId", "invoiceDate");
CREATE INDEX IF NOT EXISTS "purchase_invoices_companyId_branchId_invoiceDate_idx" ON "purchase_invoices"("companyId", "branchId", "invoiceDate");
CREATE INDEX IF NOT EXISTS "journal_entries_companyId_branchId_entryDate_idx" ON "journal_entries"("companyId", "branchId", "entryDate");
CREATE INDEX IF NOT EXISTS "cash_vouchers_companyId_branchId_voucherDate_idx" ON "cash_vouchers"("companyId", "branchId", "voucherDate");
