-- Where a run's goods land, and where its materials leave from.
--
-- A run used to move through whatever store happened to be the branch's default
-- that day: the materials left a store and the product came back into the same
-- one, which is neither the raw-materials store the workshop keeps nor the
-- finished-goods store the sales screens sell from. The workshop now says both
-- once, here, and every run uses them.
--
-- Empty means the workshop has not chosen yet, and a run is refused until the
-- finished-goods store is chosen - the alternative was goods appearing in a
-- store nobody meant. The materials store stays optional: empty keeps the
-- branch default the add-on has always used, so an installation that never
-- opens this screen keeps working exactly as it did.
CREATE TABLE IF NOT EXISTS settings_all (
  company_id         uuid PRIMARY KEY DEFAULT current_setting('kayan.company_id')::uuid,
  finished_warehouse text,
  default_warehouse  text,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid
);

-- The view is what the add-on reads, and it is defined as SELECT *: a column
-- added to the table underneath is not visible through it until it is replaced.
CREATE VIEW settings AS
  SELECT * FROM settings_all WHERE company_id = current_setting('kayan.company_id')::uuid;
