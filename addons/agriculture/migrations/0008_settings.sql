-- The farm's own settings, one row per company.
--
-- Every one of them defaults to what the add-on already did, so an installation
-- that never opens this screen keeps exactly the figures it had: feddans, the
-- branch's default warehouse, rent by days and area, no general expenses spread,
-- every period in the reports, and no harvest alert.

-- The unit the reports show area and yield in.
ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS area_unit text NOT NULL DEFAULT 'فدان'
  CHECK (area_unit IN ('فدان', 'هكتار'));

-- The warehouse supplies leave from when the form does not name one.
ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS default_warehouse text;

-- How the land rent is spread over the cycles of its period.
ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS rent_method text NOT NULL DEFAULT 'AREA_DAYS'
  CHECK (rent_method IN ('AREA_DAYS', 'EQUAL'));

-- General expenses of the farm, carried onto its cycles: a monthly amount, a
-- share of the cycle's own cost, or both.
ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS overhead_monthly numeric(19, 4) NOT NULL DEFAULT 0
  CHECK (overhead_monthly >= 0);
ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS overhead_percent numeric(7, 4) NOT NULL DEFAULT 0
  CHECK (overhead_percent >= 0 AND overhead_percent <= 100);

-- What the reports show before anybody chooses a period.
ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS report_period text NOT NULL DEFAULT 'ALL'
  CHECK (report_period IN ('ALL', 'MONTH', 'SEASON'));

-- How many days before the expected harvest a cycle is worth a look.
ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS harvest_alert_days integer NOT NULL DEFAULT 0
  CHECK (harvest_alert_days >= 0 AND harvest_alert_days <= 365);

-- A general-expense line the add-on wrote itself. Recalculating deletes these
-- and writes them again; every expense the farm typed is left alone.
ALTER TABLE cycle_expenses_all ADD COLUMN IF NOT EXISTS overhead boolean NOT NULL DEFAULT false;

CREATE OR REPLACE VIEW cycle_expenses AS
  SELECT * FROM cycle_expenses_all WHERE company_id = current_setting('kayan.company_id')::uuid;

CREATE OR REPLACE VIEW settings AS
  SELECT * FROM settings_all WHERE company_id = current_setting('kayan.company_id')::uuid;
