-- The rent a piece of land costs, spread over the cycles it was paid for.
--
-- Rent is paid for a period, not for a crop, so a field that grew wheat and then
-- maize in one year has to carry its share of that year's rent twice - once per
-- cycle - in proportion to how much of the period each cycle used and how much of
-- the land it planted. The share is written as an ordinary expense of the cycle,
-- so it reaches the cost report and the per-feddan figures the same way every
-- other pound does.

CREATE TABLE IF NOT EXISTS land_rents_all (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  land_id     uuid NOT NULL REFERENCES lands_all (id),
  land_name   text NOT NULL,
  amount      numeric(19, 4) NOT NULL CHECK (amount > 0),
  period_from date NOT NULL,
  period_to   date NOT NULL,
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  CONSTRAINT land_rents_period_order CHECK (period_to >= period_from)
);

CREATE INDEX IF NOT EXISTS land_rents_all_land_idx ON land_rents_all (company_id, land_id, period_from DESC);

-- Which rent an expense line came from. A rent that is recalculated - because a
-- cycle was added to the same period - replaces its own lines and leaves every
-- other expense alone.
ALTER TABLE cycle_expenses_all ADD COLUMN IF NOT EXISTS rent_id uuid;

CREATE INDEX IF NOT EXISTS cycle_expenses_all_rent_idx ON cycle_expenses_all (rent_id);

CREATE VIEW land_rents AS
  SELECT * FROM land_rents_all WHERE company_id = current_setting('kayan.company_id')::uuid;

CREATE OR REPLACE VIEW cycle_expenses AS
  SELECT * FROM cycle_expenses_all WHERE company_id = current_setting('kayan.company_id')::uuid;
