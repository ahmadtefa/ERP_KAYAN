-- A «كاش» invoice settles in the entry that posts it.
--
-- The invoice names the box or bank it was paid into (sales) or paid from
-- (purchase). Its journal entry then carries the settlement beside the invoice
-- itself - cash/bank debited and the customer credited, or the supplier debited
-- and the box credited - so the partner's account closes in the same posting
-- and no separate receipt or payment voucher has to be written afterwards.
--
-- Null on both tables means the document is on credit, which is what every
-- existing row already is.
ALTER TABLE "sales_invoices" ADD COLUMN "cashAccountId" uuid;
ALTER TABLE "purchase_invoices" ADD COLUMN "cashAccountId" uuid;

-- The box a cash invoice settles into when the form did not name one, set once
-- in the company settings. Null means the invoice must name its own.
ALTER TABLE "company_settings" ADD COLUMN "defaultCashAccountId" uuid;

ALTER TABLE "sales_invoices"
  ADD CONSTRAINT "sales_invoices_cashAccountId_fkey"
  FOREIGN KEY ("cashAccountId") REFERENCES "cash_accounts"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "purchase_invoices"
  ADD CONSTRAINT "purchase_invoices_cashAccountId_fkey"
  FOREIGN KEY ("cashAccountId") REFERENCES "cash_accounts"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "sales_invoices_cashAccountId_idx" ON "sales_invoices"("cashAccountId");
CREATE INDEX "purchase_invoices_cashAccountId_idx" ON "purchase_invoices"("cashAccountId");
