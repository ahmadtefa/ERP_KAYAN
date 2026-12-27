-- The account an operating expense is paid from.
--
-- The four expense accounts say what the money was spent on; without the other
-- side there is no entry to post, only a number. A farm pays its labour and its
-- electricity out of a cash box or a bank account, and that is what this column
-- names - picked from the company's own chart, like the rest.
ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS cash_account text;

CREATE OR REPLACE VIEW settings AS
  SELECT * FROM settings_all WHERE company_id = current_setting('kayan.company_id')::uuid;
