-- The accounts the dairy add-on posts to, one column per role.
--
-- The add-on shipped with seven settings and no account at all, so a farm that
-- switched it on had nowhere to send the cost of feed, milk, production or an
-- outlet sale: the numbers stayed inside the add-on's own screens and never
-- reached the books. Each role is a column here, filled from the company's own
-- chart of accounts when the add-on is activated and editable on the settings
-- screen afterwards.
--
-- Empty stays allowed at the database level: a company whose chart lacks one of
-- these accounts must still be able to open the screen and see which account is
-- missing, instead of the add-on refusing to load.
ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS inventory_account      text;
ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS cogs_account           text;
ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS labor_account          text;
ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS utilities_account      text;
ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS feed_account           text;
ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS health_account         text;
ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS maintenance_account    text;
ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS other_expense_account  text;
-- Where a sale from an outlet lands, and where a production's cost lands.
ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS revenue_account        text;
ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS production_account     text;

-- The view the add-on queries carries the new columns.
CREATE OR REPLACE VIEW settings AS
  SELECT * FROM settings_all WHERE company_id = current_setting('kayan.company_id')::uuid;
