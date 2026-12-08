-- The feed mill add-on's own tables, in its own schema.
--
-- A formula is a recipe per ton: every ingredient carries a percentage of the
-- ton and its own price per ton, so the ton cost is a sum the program can
-- re-derive at any time instead of a number typed once. Milling orders and
-- what each one consumed stay here too; the books move only through the
-- frame's journal door.
CREATE TABLE IF NOT EXISTS formulas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name_ar text NOT NULL,
  item_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS formula_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  formula_id uuid NOT NULL REFERENCES formulas (id) ON DELETE CASCADE,
  ingredient_item_id uuid NOT NULL,
  percent numeric(9, 4) NOT NULL CHECK (percent > 0 AND percent <= 100),
  cost_per_ton numeric(18, 4) NOT NULL DEFAULT 0 CHECK (cost_per_ton >= 0),
  UNIQUE (formula_id, ingredient_item_id)
);

CREATE SEQUENCE IF NOT EXISTS milling_order_number_seq;

CREATE TABLE IF NOT EXISTS milling_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number text NOT NULL UNIQUE,
  formula_id uuid NOT NULL REFERENCES formulas (id),
  planned_tons numeric(18, 4) NOT NULL CHECK (planned_tons > 0),
  produced_tons numeric(18, 4) NOT NULL DEFAULT 0,
  waste_tons numeric(18, 4) NOT NULL DEFAULT 0,
  waste_percent numeric(9, 4) NOT NULL DEFAULT 0,
  bag_size_kg integer,
  bags integer NOT NULL DEFAULT 0,
  material_cost numeric(18, 4) NOT NULL DEFAULT 0,
  ton_cost numeric(18, 4) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'OPEN',
  journal_entry_id uuid,
  journal_number text,
  journal_status text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE TABLE IF NOT EXISTS milling_order_consumptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES milling_orders (id) ON DELETE CASCADE,
  ingredient_item_id uuid NOT NULL,
  percent numeric(9, 4) NOT NULL,
  tons numeric(18, 4) NOT NULL,
  cost_per_ton numeric(18, 4) NOT NULL DEFAULT 0
);
