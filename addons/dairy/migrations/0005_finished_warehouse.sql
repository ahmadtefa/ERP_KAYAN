-- Where a production run's output lands.
--
-- The farm already names the store the milk is received into (the plant). What
-- it never said is where a run's output goes: a run issued its inputs and
-- received its product in whatever store happened to be the default, which is
-- how cheese ends up on the shelf the raw milk is waiting on.
--
-- Empty means the farm has not chosen yet, and a run is refused until it does -
-- the alternative was finished goods appearing in a store nobody meant.
ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS finished_warehouse text;

-- The view is what the add-on reads, and it is defined as SELECT *: a column
-- added to the table underneath is not visible through it until it is replaced.
CREATE OR REPLACE VIEW settings AS
  SELECT * FROM settings_all WHERE company_id = current_setting('kayan.company_id')::uuid;
