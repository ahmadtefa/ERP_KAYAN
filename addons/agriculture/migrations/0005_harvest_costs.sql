-- The crew and the machine a harvest took, kept as expenses of the same cycle.
--
-- A harvest is where the money the season spent finally meets the crop, and the
-- two costs that belong to that day - the crew that picked it and the machine
-- that cut it - are ordinary expenses of the cycle. What ties them to the
-- harvest is this column, so saving the same harvest again replaces its two
-- lines instead of adding a second pair.
--
-- Nullable on purpose: every expense recorded before this migration has no
-- harvest, and it stays exactly where it was.
ALTER TABLE cycle_expenses_all ADD COLUMN IF NOT EXISTS harvest_id uuid;

CREATE INDEX IF NOT EXISTS cycle_expenses_all_harvest_idx ON cycle_expenses_all (harvest_id);

-- The expenses view was created with SELECT *, so it is re-created to carry the
-- new column.
CREATE OR REPLACE VIEW cycle_expenses AS
  SELECT * FROM cycle_expenses_all WHERE company_id = current_setting('kayan.company_id')::uuid;
