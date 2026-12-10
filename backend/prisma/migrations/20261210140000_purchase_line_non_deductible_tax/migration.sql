-- Tax a purchase line may not claim back is part of what the goods cost, so it
-- rides in the inventory (or asset) value instead of the VAT account. A line
-- says so itself; the column records the decision and the amount it produced.
ALTER TABLE "purchase_invoice_lines"
  ADD COLUMN IF NOT EXISTS "nonDeductibleTax" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "nonDeductibleTaxAmount" DECIMAL(19,4) NOT NULL DEFAULT 0;
