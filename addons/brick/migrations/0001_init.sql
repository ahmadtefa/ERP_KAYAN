-- The brick factory add-on's own tables, in its own schema.
--
-- A recipe is what one thousand bricks are made of, and an order walks two
-- stages: mixing and pressing, then curing and drying. The material leaves
-- inventory into work in progress when the order goes to curing, and leaves
-- work in progress as finished goods when curing ends - which is the point of
-- this pack: green bricks are not saleable stock yet.
CREATE TABLE IF NOT EXISTS recipes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name_ar text NOT NULL,
  item_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS recipe_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipe_id uuid NOT NULL REFERENCES recipes (id) ON DELETE CASCADE,
  material_item_id uuid NOT NULL,
  qty_per_thousand numeric(18, 4) NOT NULL CHECK (qty_per_thousand > 0),
  unit_cost numeric(18, 4) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  UNIQUE (recipe_id, material_item_id)
);

CREATE SEQUENCE IF NOT EXISTS brick_order_number_seq;

CREATE TABLE IF NOT EXISTS brick_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number text NOT NULL UNIQUE,
  recipe_id uuid NOT NULL REFERENCES recipes (id),
  planned_thousands numeric(18, 4) NOT NULL CHECK (planned_thousands > 0),
  produced_thousands numeric(18, 4) NOT NULL DEFAULT 0,
  broken_thousands numeric(18, 4) NOT NULL DEFAULT 0,
  waste_percent numeric(9, 4) NOT NULL DEFAULT 0,
  material_cost numeric(18, 4) NOT NULL DEFAULT 0,
  cost_per_thousand numeric(18, 4) NOT NULL DEFAULT 0,
  stage text NOT NULL DEFAULT 'MIXING',
  consumption_journal_id uuid,
  consumption_journal_number text,
  journal_entry_id uuid,
  journal_number text,
  journal_status text,
  created_at timestamptz NOT NULL DEFAULT now(),
  curing_at timestamptz,
  completed_at timestamptz
);

CREATE TABLE IF NOT EXISTS brick_order_consumptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES brick_orders (id) ON DELETE CASCADE,
  material_item_id uuid NOT NULL,
  qty numeric(18, 4) NOT NULL,
  unit_cost numeric(18, 4) NOT NULL DEFAULT 0
);
