-- Paying the harvest's own crew and machine the day they are recorded.
--
-- The cost of a harvest - the crew that cut it and the machine that ran - used
-- to be written into the cycle's cost lines and nothing else. With the switch
-- that carries a cycle's cost into stock turned on, the capitalisation entry
-- credits the labour and equipment accounts, and an account that was only ever
-- credited closes on a credit balance nobody paid: the cost left the profit
-- statement without ever leaving the bank.
--
-- So the payment is posted where it happens, like every other expense of the
-- cycle: the labour (or equipment) account takes the debit and the account the
-- farm pays from gives the money up. The capitalisation that follows credits the
-- same account, and it closes on zero.
--
-- The journal each harvest paid with is kept on the harvest, because saving the
-- same harvest again with a different figure must reverse the payment it made
-- before, not pay twice.

ALTER TABLE cycle_harvests_all ADD COLUMN IF NOT EXISTS labor_payment_journal_id uuid;
ALTER TABLE cycle_harvests_all ADD COLUMN IF NOT EXISTS labor_payment_amount numeric(19, 4);
ALTER TABLE cycle_harvests_all ADD COLUMN IF NOT EXISTS equipment_payment_journal_id uuid;
ALTER TABLE cycle_harvests_all ADD COLUMN IF NOT EXISTS equipment_payment_amount numeric(19, 4);

-- The view was created with SELECT *, so it is re-created to carry the new
-- columns. Same filter as before: the company in the session, and nothing else.
CREATE OR REPLACE VIEW cycle_harvests AS
  SELECT * FROM cycle_harvests_all WHERE company_id = current_setting('kayan.company_id')::uuid;
