-- The agriculture add-on's own tables («الزراعة»).
--
-- Nothing here can touch the program's books or its stock: a harvest reaches the
-- store only through the frame's stock door, and the add-on posts no journal of
-- its own. What this add-on owns is the farming record - which land, which
-- cycle, what the cycle cost, and what came off it.
--
-- Company separation is structural, the same way the maintenance add-on does it:
-- each table lives as `<name>_all` and the add-on queries a view of the same name
-- that filters on the company in the session (`kayan.company_id`, set by the
-- frame from the signed-in user). Neither company can see the other's land,
-- cycles, costs or numbers, whatever a statement forgets to ask for.

-- One row per company and counter: cycle numbers restart for each company
-- instead of continuing another company's series.
CREATE TABLE IF NOT EXISTS number_series_all (
  company_id uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  name       text NOT NULL,
  last_value bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (company_id, name)
);

-- A piece of land. The area is kept with its own unit because a feddan and a
-- hectare are not the same number, and a report that added them would lie.
CREATE TABLE IF NOT EXISTS lands_all (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  name_ar     text NOT NULL,
  area        numeric(18, 4) NOT NULL CHECK (area > 0),
  area_unit   text NOT NULL,
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  UNIQUE (company_id, name_ar)
);

-- One crop cycle: a crop on a piece of land from planting to harvest.
--
-- The cost kept here is the sum of the cycle's own expenses, and the unit cost
-- is that sum over what the land actually produced. It is a costing figure the
-- add-on reports, not a valuation the add-on writes into the books: the crop
-- enters the store through the program's own stock document, which values it by
-- the program's own rules.
CREATE TABLE IF NOT EXISTS cycles_all (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  number               text NOT NULL,
  land_id              uuid NOT NULL REFERENCES lands_all (id),
  land_name            text NOT NULL,
  crop_item_id         uuid NOT NULL,
  crop_code            text,
  crop_name            text NOT NULL,
  planted_on           date NOT NULL,
  expected_harvest_on  date,
  status               text NOT NULL DEFAULT 'PLANTED'
                       CHECK (status IN ('PLANTED', 'HARVESTED', 'CANCELLED')),
  notes                text,
  total_cost           numeric(19, 4) NOT NULL DEFAULT 0,
  harvested_qty        numeric(18, 4) NOT NULL DEFAULT 0,
  unit_cost            numeric(19, 4) NOT NULL DEFAULT 0,
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid,
  UNIQUE (company_id, number)
);

-- What the cycle cost: labour, machinery, water, seed, fertiliser, anything
-- else. Each line keeps its own kind, because a cycle report that cannot say
-- where the money went cannot help anybody farm better.
CREATE TABLE IF NOT EXISTS cycle_expenses_all (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  cycle_id      uuid NOT NULL REFERENCES cycles_all (id) ON DELETE CASCADE,
  kind          text NOT NULL
                CHECK (kind IN ('LABOR', 'EQUIPMENT', 'WATER', 'SEEDS', 'FERTILIZER', 'OTHER')),
  description   text,
  amount        numeric(19, 4) NOT NULL CHECK (amount > 0),
  expense_date  date NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid
);

-- What came off the land, and the program's own stock document that put it in
-- the store. A cycle can be harvested more than once (a field picked over
-- several days), so each harvest is its own row with its own document.
CREATE TABLE IF NOT EXISTS cycle_harvests_all (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  cycle_id           uuid NOT NULL REFERENCES cycles_all (id) ON DELETE CASCADE,
  item_id            uuid NOT NULL,
  item_name          text NOT NULL,
  quantity           numeric(18, 4) NOT NULL CHECK (quantity > 0),
  harvest_date       date NOT NULL,
  stock_document_id  uuid,
  stock_document     text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid
);

CREATE INDEX IF NOT EXISTS lands_all_company_idx ON lands_all (company_id);
CREATE INDEX IF NOT EXISTS cycles_all_company_idx ON cycles_all (company_id, planted_on DESC);
CREATE INDEX IF NOT EXISTS cycles_all_land_idx ON cycles_all (land_id);
CREATE INDEX IF NOT EXISTS cycle_expenses_all_cycle_idx ON cycle_expenses_all (cycle_id, expense_date);
CREATE INDEX IF NOT EXISTS cycle_harvests_all_cycle_idx ON cycle_harvests_all (cycle_id, harvest_date);

-- What the add-on queries: the same names, filtered to the company in the
-- session. A later migration that adds a column must re-create the affected view
-- (copy the pattern below).
CREATE VIEW number_series AS
  SELECT * FROM number_series_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW lands AS
  SELECT * FROM lands_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW cycles AS
  SELECT * FROM cycles_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW cycle_expenses AS
  SELECT * FROM cycle_expenses_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW cycle_harvests AS
  SELECT * FROM cycle_harvests_all WHERE company_id = current_setting('kayan.company_id')::uuid;
