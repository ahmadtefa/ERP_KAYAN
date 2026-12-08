-- A manual adjustment can put goods on an item the books know nothing about:
-- no balance, no cost history, nothing paid yet. The catalogue price stands in
-- for the cost so the goods do not enter at zero, and the movement says so -
-- the reports show these rows apart instead of blending an estimate into a
-- valuation the business believes is real.
ALTER TABLE "stock_movements" ADD COLUMN "costEstimated" BOOLEAN NOT NULL DEFAULT false;
