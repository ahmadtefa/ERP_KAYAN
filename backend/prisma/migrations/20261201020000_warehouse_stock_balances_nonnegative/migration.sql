-- The warehouse ledger gets the same database backstop the branch ledger has:
-- no write may leave a warehouse holding a negative quantity. Not validated
-- against legacy rows during rollout, but enforced on every new write.
ALTER TABLE warehouse_stock_balances
  ADD CONSTRAINT warehouse_stock_balances_quantity_nonnegative
  CHECK (quantity >= 0)
  NOT VALID;
