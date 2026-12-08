-- Input VAT accounts, per rate.
--
-- An empty array keeps the historical behaviour: the whole input VAT of every
-- rate is debited to the VAT receivable account. A row for a rate can name a
-- second account for the part that is not deductible, which belongs to the
-- cost of what was bought, not to the tax the company may claim back.
ALTER TABLE "company_settings"
  ADD COLUMN IF NOT EXISTS "inputVatAccounts" JSONB NOT NULL DEFAULT '[]'::jsonb;
