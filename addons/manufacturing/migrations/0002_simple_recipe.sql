-- The simple shape the owner asked for: a recipe on the item card, and one
-- production screen that turns materials into the finished item.
--
-- It replaces the earlier bills-of-material / production-order shape. Those
-- tables are left exactly as they are, and nothing reads them any more: an
-- installation that used the earlier shape keeps its history, and an
-- installation that never used it carries four empty tables nobody opens.
--
-- Company separation is structural, the same way the maintenance add-on does it:
-- each table lives as `<name>_all` and the add-on queries a view of the same
-- name that filters on the company in the session (`kayan.company_id`, set by
-- the frame from the signed-in user). A company that has the add-on enabled can
-- therefore never see another company's recipes, runs or numbers, whatever its
-- own statements ask for - and a run's number starts at one in every company.

-- One row per company and counter: production numbers restart for each company
-- instead of continuing another company's series.
CREATE TABLE IF NOT EXISTS number_series_all (
  company_id uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  name       text NOT NULL,
  last_value bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (company_id, name)
);

-- The recipe of one finished item. One recipe per item: the item card is the
-- key the workshop thinks in, not a separate code it has to remember.
CREATE TABLE IF NOT EXISTS recipes_all (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  item_id     uuid NOT NULL,
  item_code   text,
  item_name   text NOT NULL,
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  UNIQUE (company_id, item_id)
);

-- What one unit of the finished item is made of. The quantity is per single
-- finished unit, so a production run multiplies it by what it started.
CREATE TABLE IF NOT EXISTS recipe_lines_all (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  recipe_id         uuid NOT NULL REFERENCES recipes_all (id) ON DELETE CASCADE,
  component_item_id uuid NOT NULL,
  component_code    text,
  component_name    text NOT NULL,
  qty_per_unit      numeric(18, 6) NOT NULL CHECK (qty_per_unit > 0),
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  UNIQUE (recipe_id, component_item_id)
);

-- One production run: what was made, what came out good, what was scrapped, and
-- the three documents the program itself posted for it.
--
-- The material cost is the value the program's own stock valuation put on the
-- materials that left the store, not a price list the add-on invented. The unit
-- cost is that cost divided by the good units only, which is the rule the owner
-- set: the scrap is carried by the good units instead of disappearing.
CREATE TABLE IF NOT EXISTS productions_all (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  number              text NOT NULL,
  production_date     date NOT NULL,
  item_id             uuid NOT NULL,
  item_code           text,
  item_name           text NOT NULL,
  good_qty            numeric(18, 4) NOT NULL CHECK (good_qty > 0),
  waste_qty           numeric(18, 4) NOT NULL DEFAULT 0 CHECK (waste_qty >= 0),
  material_cost       numeric(19, 4) NOT NULL DEFAULT 0,
  unit_cost           numeric(19, 4) NOT NULL DEFAULT 0,
  issue_document_id   uuid,
  issue_document      text,
  receipt_document_id uuid,
  receipt_document    text,
  waste_document_id   uuid,
  waste_document      text,
  reclass_status      text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  UNIQUE (company_id, number)
);

-- The materials one run consumed, frozen at the quantities and the cost the
-- program used that day. A recipe edited later cannot rewrite a finished run.
CREATE TABLE IF NOT EXISTS production_lines_all (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  production_id     uuid NOT NULL REFERENCES productions_all (id) ON DELETE CASCADE,
  component_item_id uuid NOT NULL,
  component_code    text,
  component_name    text NOT NULL,
  qty               numeric(18, 4) NOT NULL CHECK (qty > 0),
  unit_cost         numeric(19, 4) NOT NULL DEFAULT 0,
  total_cost        numeric(19, 4) NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS productions_all_company_idx ON productions_all (company_id, production_date DESC);
CREATE INDEX IF NOT EXISTS production_lines_all_run_idx ON production_lines_all (production_id);
CREATE INDEX IF NOT EXISTS recipe_lines_all_recipe_idx ON recipe_lines_all (recipe_id);

-- What the add-on queries: the same names it always used, filtered to the
-- company in the session. A later migration that adds a column must re-create
-- the affected view (copy the pattern below).
CREATE VIEW number_series AS
  SELECT * FROM number_series_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW recipes AS
  SELECT * FROM recipes_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW recipe_lines AS
  SELECT * FROM recipe_lines_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW productions AS
  SELECT * FROM productions_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW production_lines AS
  SELECT * FROM production_lines_all WHERE company_id = current_setting('kayan.company_id')::uuid;

-- The superseded shape, kept for an installation that used it. Nothing in this
-- add-on reads or writes these tables any more; they gain the company column so
-- that no table in the add-on's schema is left company-blind.
ALTER TABLE boms ADD COLUMN IF NOT EXISTS company_id uuid;
ALTER TABLE bom_components ADD COLUMN IF NOT EXISTS company_id uuid;
ALTER TABLE production_orders ADD COLUMN IF NOT EXISTS company_id uuid;
ALTER TABLE order_consumptions ADD COLUMN IF NOT EXISTS company_id uuid;
