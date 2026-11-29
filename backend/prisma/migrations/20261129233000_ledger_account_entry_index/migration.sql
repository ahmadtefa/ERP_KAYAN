-- Cash balance guard, statements and ageing read one account's lines and then join their entries.
CREATE INDEX IF NOT EXISTS "journal_lines_accountId_journalEntryId_idx" ON "journal_lines"("accountId", "journalEntryId");

-- Party statements and customer/supplier balances look vouchers up by party.
CREATE INDEX IF NOT EXISTS "cash_vouchers_customerId_idx" ON "cash_vouchers"("customerId");
CREATE INDEX IF NOT EXISTS "cash_vouchers_supplierId_idx" ON "cash_vouchers"("supplierId");
-- Already created by 20261013100000; declared in schema.prisma now so the schema and the database agree.
CREATE INDEX IF NOT EXISTS "journal_entries_sourceType_sourceId_idx" ON "journal_entries"("sourceType", "sourceId");
