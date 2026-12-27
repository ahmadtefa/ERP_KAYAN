-- What a farm's expenses are paid from.
--
-- Every expense the farm records - labour, water, equipment, seeds, fertiliser,
-- anything else - is a real cost that left a cash box or a bank, and the rent it
-- pays for its land is the same. The add-on now posts one balanced entry for
-- each: the account of its kind on the debit side, this one on the credit side,
-- dated the day the farm says it spent the money.
--
-- Empty means the farm has not chosen yet, and recording an expense is refused
-- with the name of the empty box rather than posted against a guess.

ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS cash_account text;

CREATE OR REPLACE VIEW settings AS
  SELECT * FROM settings_all WHERE company_id = current_setting('kayan.company_id')::uuid;
