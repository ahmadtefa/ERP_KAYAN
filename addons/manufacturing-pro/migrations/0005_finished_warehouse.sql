-- Where an order's finished goods land.
--
-- An order carried one store: its materials left it and the product came back
-- into it, so the workshop had no finished-goods store at all and the sales
-- screens sold from a store that received the raw materials too. The workshop
-- now names its finished-goods store once, here, and a receipt lands in it.
--
-- Empty means the workshop has not chosen yet, and a receipt is refused until
-- it does - the alternative was finished goods appearing in a store nobody
-- meant. The store an order's materials leave from stays the order's own field.
ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS finished_warehouse text;

-- The view is what the add-on reads, and it is defined as SELECT *: a column
-- added to the table underneath is not visible through it until it is replaced.
CREATE OR REPLACE VIEW settings AS
  SELECT * FROM settings_all WHERE company_id = current_setting('kayan.company_id')::uuid;
