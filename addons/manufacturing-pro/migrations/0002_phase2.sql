-- Phase 2 of the advanced manufacturing add-on: work centres, routings, booked
-- time, quality, rework and by-products.
--
-- All of it is new tables and one new column on the add-on's own order table. The
-- program is untouched: time is carried into the books by a journal entry the
-- program posts, and goods still move only through its stock door.

-- A place work happens, with the rate its hour costs and the account that rate is
-- credited to. Without the account the add-on refuses to book time rather than
-- guessing where the cost goes.
CREATE TABLE IF NOT EXISTS work_centers_all (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  code           text NOT NULL,
  name_ar        text NOT NULL,
  cost_per_hour  numeric(19, 4) NOT NULL DEFAULT 0 CHECK (cost_per_hour >= 0),
  cost_account   text,
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  UNIQUE (company_id, code)
);

-- The steps a recipe goes through: which centre, how many minutes per unit, in
-- what order. A recipe may have none, and then the order is costed by the hours
-- somebody books against it.
CREATE TABLE IF NOT EXISTS routings_all (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  bom_id            uuid NOT NULL REFERENCES boms_all (id) ON DELETE CASCADE,
  step_no           int NOT NULL CHECK (step_no > 0),
  work_center_id    uuid NOT NULL REFERENCES work_centers_all (id),
  work_center_name  text NOT NULL,
  minutes_per_unit  numeric(18, 4) NOT NULL DEFAULT 0 CHECK (minutes_per_unit >= 0),
  description       text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  UNIQUE (bom_id, step_no)
);

-- Time actually booked on an order, and the entry that carried it to the books.
CREATE TABLE IF NOT EXISTS order_time_all (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  order_id          uuid NOT NULL REFERENCES production_orders_all (id) ON DELETE CASCADE,
  work_center_id    uuid NOT NULL,
  work_center_name  text NOT NULL,
  minutes           numeric(18, 4) NOT NULL CHECK (minutes > 0),
  rate_per_hour     numeric(19, 4) NOT NULL DEFAULT 0 CHECK (rate_per_hour >= 0),
  amount            numeric(19, 4) NOT NULL DEFAULT 0,
  journal_id        uuid,
  journal_number    text,
  journal_status    text,
  booked_on         date NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid
);

-- A quality check on an order. The add-on records the result; what to do with
-- rejected pieces is the workshop's decision, and the scrap it records is what
-- moves goods.
CREATE TABLE IF NOT EXISTS quality_checks_all (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  order_id       uuid NOT NULL REFERENCES production_orders_all (id) ON DELETE CASCADE,
  check_name     text NOT NULL,
  result         text NOT NULL CHECK (result IN ('PASS', 'FAIL')),
  checked_qty    numeric(18, 4) NOT NULL DEFAULT 0 CHECK (checked_qty >= 0),
  rejected_qty   numeric(18, 4) NOT NULL DEFAULT 0 CHECK (rejected_qty >= 0),
  notes          text,
  checked_on     date NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid
);

-- What else comes out of a recipe besides the main item, and the share of the
-- order's cost it carries. Without a share the by-product arrives at no cost and
-- the main item keeps all of it.
CREATE TABLE IF NOT EXISTS by_products_all (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  bom_id             uuid NOT NULL REFERENCES boms_all (id) ON DELETE CASCADE,
  item_id            uuid NOT NULL,
  item_code          text,
  item_name          text NOT NULL,
  qty_per_unit       numeric(18, 6) NOT NULL CHECK (qty_per_unit > 0),
  cost_share_percent numeric(9, 4) NOT NULL DEFAULT 0 CHECK (cost_share_percent >= 0 AND cost_share_percent <= 100),
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  UNIQUE (bom_id, item_id)
);

-- A rework order names the order it is reworking, so the scrap that came back
-- into production can be followed from one order to the next.
ALTER TABLE production_orders_all ADD COLUMN IF NOT EXISTS rework_of uuid;
ALTER TABLE production_orders_all ADD COLUMN IF NOT EXISTS rework_of_number text;

CREATE INDEX IF NOT EXISTS routings_all_bom_idx ON routings_all (bom_id, step_no);
CREATE INDEX IF NOT EXISTS order_time_all_order_idx ON order_time_all (order_id, created_at);
CREATE INDEX IF NOT EXISTS quality_checks_all_order_idx ON quality_checks_all (order_id, created_at);
CREATE INDEX IF NOT EXISTS by_products_all_bom_idx ON by_products_all (bom_id);

CREATE VIEW work_centers AS
  SELECT * FROM work_centers_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW routings AS
  SELECT * FROM routings_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW order_time AS
  SELECT * FROM order_time_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW quality_checks AS
  SELECT * FROM quality_checks_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW by_products AS
  SELECT * FROM by_products_all WHERE company_id = current_setting('kayan.company_id')::uuid;
-- The order table gained two columns, so its view is re-created to carry them.
CREATE OR REPLACE VIEW production_orders AS
  SELECT * FROM production_orders_all WHERE company_id = current_setting('kayan.company_id')::uuid;
