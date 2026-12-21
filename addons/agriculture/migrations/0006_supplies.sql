-- What the cycle took out of the store: seed, fertiliser, pesticide.
--
-- A spare part in a workshop and a sack of seed on a farm are the same thing to
-- the program: an item leaves the store on a real stock document, and its actual
-- cost - the value the program itself put on what moved - is what the work paid.
-- What the add-on keeps is the line it was issued against, and the movements
-- behind it, so a return goes back to the shelf it came from.
--
-- The cycle's cost is its expenses plus these supplies, net of what came back.

CREATE TABLE IF NOT EXISTS cycle_supplies_all (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  cycle_id       uuid NOT NULL REFERENCES cycles_all (id) ON DELETE CASCADE,
  item_id        uuid NOT NULL,
  item_code      text,
  item_name      text NOT NULL,
  issued_qty     numeric(18, 4) NOT NULL DEFAULT 0 CHECK (issued_qty >= 0),
  returned_qty   numeric(18, 4) NOT NULL DEFAULT 0 CHECK (returned_qty >= 0),
  cost_per_unit  numeric(19, 4) NOT NULL DEFAULT 0 CHECK (cost_per_unit >= 0),
  warehouse_id   uuid,
  warehouse_name text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  CONSTRAINT cycle_supplies_returned_within_issued CHECK (returned_qty <= issued_qty)
);

CREATE INDEX IF NOT EXISTS cycle_supplies_all_cycle_idx ON cycle_supplies_all (cycle_id, created_at);

-- Every stock movement the cycle caused, with the program's own document that
-- carried it. An issue and a return are two movements, never one line edited.
CREATE TABLE IF NOT EXISTS cycle_supply_moves_all (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id            uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  cycle_id              uuid NOT NULL REFERENCES cycles_all (id) ON DELETE CASCADE,
  supply_id             uuid REFERENCES cycle_supplies_all (id) ON DELETE SET NULL,
  item_id               uuid NOT NULL,
  item_code             text,
  item_name             text NOT NULL,
  kind                  text NOT NULL CHECK (kind IN ('ISSUE', 'RETURN')),
  quantity              numeric(18, 4) NOT NULL CHECK (quantity > 0),
  cost                  numeric(19, 4) NOT NULL DEFAULT 0,
  stock_document_id     uuid,
  stock_document_number text,
  reclass_journal_id    uuid,
  reclass_status        text,
  moved_at              timestamptz NOT NULL DEFAULT now(),
  created_by            uuid
);

CREATE INDEX IF NOT EXISTS cycle_supply_moves_all_cycle_idx ON cycle_supply_moves_all (cycle_id, moved_at DESC);

-- What the cycle's supplies have cost so far, net of returns. Kept on the cycle
-- so the cost report and the per-feddan figures read it with the expenses.
ALTER TABLE cycles_all ADD COLUMN IF NOT EXISTS supplies_cost numeric(19, 4) NOT NULL DEFAULT 0;

CREATE VIEW cycle_supplies AS
  SELECT * FROM cycle_supplies_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW cycle_supply_moves AS
  SELECT * FROM cycle_supply_moves_all WHERE company_id = current_setting('kayan.company_id')::uuid;

-- The cycles view was created with SELECT *, so it is re-created to carry the new
-- column.
CREATE OR REPLACE VIEW cycles AS
  SELECT * FROM cycles_all WHERE company_id = current_setting('kayan.company_id')::uuid;
