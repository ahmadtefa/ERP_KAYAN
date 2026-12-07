-- The manufacturing add-on's own tables. They live in its own schema, so
-- nothing here can touch the program's books; the ledger moves only through
-- the frame's journal door.
CREATE TABLE IF NOT EXISTS boms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name_ar text NOT NULL,
  item_id uuid NOT NULL,
  output_qty numeric(18, 4) NOT NULL CHECK (output_qty > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS bom_components (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bom_id uuid NOT NULL REFERENCES boms (id) ON DELETE CASCADE,
  component_item_id uuid NOT NULL,
  qty numeric(18, 4) NOT NULL CHECK (qty > 0),
  unit_cost numeric(18, 4) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0)
);

CREATE SEQUENCE IF NOT EXISTS production_order_number_seq;

CREATE TABLE IF NOT EXISTS production_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number text NOT NULL UNIQUE,
  bom_id uuid NOT NULL REFERENCES boms (id),
  planned_qty numeric(18, 4) NOT NULL CHECK (planned_qty > 0),
  produced_qty numeric(18, 4) NOT NULL DEFAULT 0,
  waste_qty numeric(18, 4) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'OPEN',
  material_cost numeric(18, 4) NOT NULL DEFAULT 0,
  unit_cost numeric(18, 4) NOT NULL DEFAULT 0,
  waste_percent numeric(9, 4) NOT NULL DEFAULT 0,
  journal_entry_id uuid,
  journal_number text,
  journal_status text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE TABLE IF NOT EXISTS order_consumptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES production_orders (id) ON DELETE CASCADE,
  component_item_id uuid NOT NULL,
  qty numeric(18, 4) NOT NULL CHECK (qty > 0),
  unit_cost numeric(18, 4) NOT NULL DEFAULT 0
);
