-- The transfer settlement's write-off keeps the dispatch cost its lines carry:
-- posting reads this flag and does not reprice the issue at the warehouse average.
ALTER TABLE "stock_documents" ADD COLUMN IF NOT EXISTS "statedLineCost" boolean NOT NULL DEFAULT false;
