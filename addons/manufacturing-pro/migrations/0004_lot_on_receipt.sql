-- The lot a receipt produced, kept on the receipt itself.
--
-- The lot lives in the program's own lot engine, and it already names the
-- production order it came from. What the add-on needs beside that is its own
-- record of which receipt made which lot, so the order's screen can show it and a
-- reader does not have to go looking through the program's lot cards.
ALTER TABLE order_receipts_all ADD COLUMN IF NOT EXISTS lot_id uuid;
ALTER TABLE order_receipts_all ADD COLUMN IF NOT EXISTS lot_number text;

CREATE OR REPLACE VIEW order_receipts AS
  SELECT * FROM order_receipts_all WHERE company_id = current_setting('kayan.company_id')::uuid;
