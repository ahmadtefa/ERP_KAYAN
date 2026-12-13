-- Valuing a harvest at what the cycle actually cost, when the farm asks for it.
--
-- Off by default, and that default is deliberate: with it off the harvest enters
-- the store at the program's own valuation of the crop item, the add-on writes
-- no accounting entry at all, and the cycle's cost lives in the add-on's report.
-- Turning it on is the farm's decision, because capitalizing a cost means
-- crediting the expense accounts the farm actually paid from - and only the farm
-- knows which accounts those are.

-- One row per company: the switch and the accounts it credits.
CREATE TABLE IF NOT EXISTS settings_all (
  company_id          uuid PRIMARY KEY DEFAULT current_setting('kayan.company_id')::uuid,
  harvest_at_cost     boolean NOT NULL DEFAULT false,
  labor_account       text,
  water_account       text,
  equipment_account   text,
  seeds_account       text,
  other_account       text,
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- Which expenses have already been carried into stock. A cycle harvested over
-- several days must not capitalize the same labour twice, and expenses recorded
-- after the first harvest belong to the harvest that follows.
ALTER TABLE cycle_expenses_all ADD COLUMN IF NOT EXISTS capitalized boolean NOT NULL DEFAULT false;

-- How much of the cycle's cost has already gone into stock.
ALTER TABLE cycles_all ADD COLUMN IF NOT EXISTS capitalized_cost numeric(19, 4) NOT NULL DEFAULT 0;

-- The views were created with SELECT *, so they are re-created to carry the new
-- columns. Same filter as before: the company in the session, and nothing else.
CREATE OR REPLACE VIEW cycles AS
  SELECT * FROM cycles_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE OR REPLACE VIEW cycle_expenses AS
  SELECT * FROM cycle_expenses_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW settings AS
  SELECT * FROM settings_all WHERE company_id = current_setting('kayan.company_id')::uuid;
