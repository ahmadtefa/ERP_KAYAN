-- The advanced manufacturing add-on's own tables («تصنيع متقدم»).
--
-- It is a separate add-on on purpose: a company runs either the simple
-- manufacturing add-on or this one, never both, so stock is never consumed
-- twice. Nothing here touches the program's tables, and the program's code is
-- untouched - the add-on reaches the program only through the frame's doors
-- (stock movement at the program's own valuation, and a journal entry the
-- program posts under the signed-in person's permissions).
--
-- Company separation is structural, like the other add-ons: each table lives as
-- `<name>_all` and the add-on reads a view of the same name filtered on the
-- company in the session (`kayan.company_id`, set by the frame per request).

CREATE TABLE IF NOT EXISTS number_series_all (
  company_id uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  name       text NOT NULL,
  last_value bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (company_id, name)
);

-- Where the labour and overhead an order absorbs are carried. Without these the
-- add-on refuses to post the cost entry rather than guessing an account.
CREATE TABLE IF NOT EXISTS settings_all (
  company_id       uuid PRIMARY KEY DEFAULT current_setting('kayan.company_id')::uuid,
  labor_account    text,
  overhead_account text,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- A recipe for one finished or semi-finished item. A component that itself has
-- a recipe makes the recipe multi-level: the order explodes it down to what is
-- actually bought.
CREATE TABLE IF NOT EXISTS boms_all (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  code        text NOT NULL,
  item_id     uuid NOT NULL,
  item_code   text,
  item_name   text NOT NULL,
  output_qty  numeric(18, 4) NOT NULL DEFAULT 1 CHECK (output_qty > 0),
  notes       text,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  UNIQUE (company_id, code),
  UNIQUE (company_id, item_id)
);

-- One component of a recipe.
--
--   qty_per_unit   what one unit of the finished item needs
--   scrap_percent  the standard allowance for waste, so the order asks for more
--                  than the drawing says
--   alt_group      components sharing a group are substitutes: the order needs
--                  one of them, not all, and whoever issues material says which
CREATE TABLE IF NOT EXISTS bom_lines_all (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  bom_id            uuid NOT NULL REFERENCES boms_all (id) ON DELETE CASCADE,
  component_item_id uuid NOT NULL,
  component_code    text,
  component_name    text NOT NULL,
  qty_per_unit      numeric(18, 6) NOT NULL CHECK (qty_per_unit > 0),
  scrap_percent     numeric(9, 4) NOT NULL DEFAULT 0 CHECK (scrap_percent >= 0),
  alt_group         text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  UNIQUE (bom_id, component_item_id)
);

-- The standard cost of an item: what it should cost, kept by the farm/workshop
-- itself. The add-on cannot read the program's item costs, so these are entered
-- and the variance is measured against them.
CREATE TABLE IF NOT EXISTS standards_all (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  item_id        uuid NOT NULL,
  item_code      text,
  item_name      text NOT NULL,
  material_cost  numeric(19, 4) NOT NULL DEFAULT 0 CHECK (material_cost >= 0),
  labor_cost     numeric(19, 4) NOT NULL DEFAULT 0 CHECK (labor_cost >= 0),
  overhead_cost  numeric(19, 4) NOT NULL DEFAULT 0 CHECK (overhead_cost >= 0),
  scrap_percent  numeric(9, 4) NOT NULL DEFAULT 0 CHECK (scrap_percent >= 0),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid,
  UNIQUE (company_id, item_id)
);

-- A production order: what is being made, how much, and where it stands.
--
-- The money on it is what the program actually posted: the material cost of what
-- left the store, and the labour and overhead entries. Nothing here is a price
-- list the add-on made up.
CREATE TABLE IF NOT EXISTS production_orders_all (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  number               text NOT NULL,
  bom_id               uuid NOT NULL REFERENCES boms_all (id),
  bom_code             text NOT NULL,
  item_id              uuid NOT NULL,
  item_code            text,
  item_name            text NOT NULL,
  planned_qty          numeric(18, 4) NOT NULL CHECK (planned_qty > 0),
  status               text NOT NULL DEFAULT 'PLANNED'
                       CHECK (status IN ('PLANNED', 'RUNNING', 'CLOSED', 'CANCELLED')),
  planned_start        date,
  planned_end          date,
  standard_cost        numeric(19, 4) NOT NULL DEFAULT 0,
  material_cost        numeric(19, 4) NOT NULL DEFAULT 0,
  labor_cost           numeric(19, 4) NOT NULL DEFAULT 0,
  overhead_cost        numeric(19, 4) NOT NULL DEFAULT 0,
  capitalized_cost     numeric(19, 4) NOT NULL DEFAULT 0,
  good_qty             numeric(18, 4) NOT NULL DEFAULT 0,
  scrap_qty            numeric(18, 4) NOT NULL DEFAULT 0,
  started_at           timestamptz,
  closed_at            timestamptz,
  cancel_reason        text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid,
  UNIQUE (company_id, number)
);

-- Material that left the store for this order, one document per issue.
CREATE TABLE IF NOT EXISTS order_issues_all (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  order_id           uuid NOT NULL REFERENCES production_orders_all (id) ON DELETE CASCADE,
  component_item_id  uuid NOT NULL,
  component_code     text,
  component_name     text NOT NULL,
  qty                numeric(18, 4) NOT NULL CHECK (qty > 0),
  unit_cost          numeric(19, 4) NOT NULL DEFAULT 0,
  total_cost         numeric(19, 4) NOT NULL DEFAULT 0,
  stock_document_id  uuid,
  stock_document     text,
  issued_on          date NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid
);

-- What came out of the order, good and scrapped, one document per receipt.
CREATE TABLE IF NOT EXISTS order_receipts_all (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  order_id           uuid NOT NULL REFERENCES production_orders_all (id) ON DELETE CASCADE,
  good_qty           numeric(18, 4) NOT NULL DEFAULT 0 CHECK (good_qty >= 0),
  scrap_qty          numeric(18, 4) NOT NULL DEFAULT 0 CHECK (scrap_qty >= 0),
  unit_cost          numeric(19, 4) NOT NULL DEFAULT 0,
  stock_document_id  uuid,
  stock_document     text,
  waste_document_id  uuid,
  waste_document     text,
  received_on        date NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid
);

-- Labour and overhead the order absorbed, with the entry the program posted.
CREATE TABLE IF NOT EXISTS order_costs_all (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  order_id        uuid NOT NULL REFERENCES production_orders_all (id) ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN ('LABOR', 'OVERHEAD')),
  hours           numeric(18, 4) NOT NULL DEFAULT 0 CHECK (hours >= 0),
  rate            numeric(19, 4) NOT NULL DEFAULT 0 CHECK (rate >= 0),
  amount          numeric(19, 4) NOT NULL CHECK (amount > 0),
  journal_id      uuid,
  journal_number  text,
  journal_status  text,
  cost_date       date NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid
);

CREATE INDEX IF NOT EXISTS bom_lines_all_bom_idx ON bom_lines_all (bom_id);
CREATE INDEX IF NOT EXISTS orders_all_company_idx ON production_orders_all (company_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS issues_all_order_idx ON order_issues_all (order_id, created_at);
CREATE INDEX IF NOT EXISTS receipts_all_order_idx ON order_receipts_all (order_id, created_at);
CREATE INDEX IF NOT EXISTS costs_all_order_idx ON order_costs_all (order_id, created_at);

-- What the add-on queries: the same names, filtered to the company in the
-- session. A later migration that adds a column must re-create its view.
CREATE VIEW number_series AS
  SELECT * FROM number_series_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW settings AS
  SELECT * FROM settings_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW boms AS
  SELECT * FROM boms_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW bom_lines AS
  SELECT * FROM bom_lines_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW standards AS
  SELECT * FROM standards_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW production_orders AS
  SELECT * FROM production_orders_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW order_issues AS
  SELECT * FROM order_issues_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW order_receipts AS
  SELECT * FROM order_receipts_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW order_costs AS
  SELECT * FROM order_costs_all WHERE company_id = current_setting('kayan.company_id')::uuid;
