-- Where the crop lands.
--
-- A harvest is finished goods: it leaves the field and enters a store, and the
-- farm says once which store that is instead of choosing it at every harvest.
-- Empty means the farm has not chosen yet, and a harvest is refused until it
-- does - the alternative was a harvest landing in whatever warehouse happened
-- to be the default that day.
ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS finished_warehouse text;

-- The view is what the add-on reads, and it is defined as SELECT *: a column
-- added to the table underneath is not visible through it until it is replaced.
CREATE OR REPLACE VIEW settings AS
  SELECT * FROM settings_all WHERE company_id = current_setting('kayan.company_id')::uuid;
