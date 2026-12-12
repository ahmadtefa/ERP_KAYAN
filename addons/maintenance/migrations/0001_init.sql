-- The maintenance add-on's own tables («الصيانة»).
--
-- Everything here lives in the add-on's schema, so nothing in this file can
-- touch the program's books or its stock. The two things the add-on genuinely
-- needs from the program - a stock movement and a sales invoice - are asked for
-- through the frame's doors, which apply the program's own rules (valuation at
-- the real cost, customer control account, tax, credit limit, approval policy).
--
-- Customer and item names are kept here as they were when the document was
-- written. The add-on cannot join the program's tables, and a document that
-- printed a customer's old name after a rename would be a document that lied
-- about what it said when it was signed.

-- A device the workshop looks after. One customer may own many.
CREATE TABLE IF NOT EXISTS devices (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id     uuid NOT NULL,
  customer_name   text NOT NULL,
  name_ar         text NOT NULL,
  brand           text,
  model           text,
  serial          text,
  purchase_date   date,
  warranty_months int,
  notes           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid
);

CREATE INDEX IF NOT EXISTS devices_customer_idx ON devices (customer_id);
CREATE UNIQUE INDEX IF NOT EXISTS devices_serial_idx
  ON devices (customer_id, serial)
  WHERE serial IS NOT NULL AND btrim(serial) <> '';

CREATE SEQUENCE IF NOT EXISTS maintenance_order_seq;

-- A maintenance order: the customer's device, what is wrong with it, who works
-- on it, what parts leave the store for it, and the invoice it ended in.
--
-- The money kept on the order is what the program itself said when the
-- documents posted: the invoice's own subtotal, tax and total, and the parts'
-- real cost from the stock movement. Nothing here is recomputed from list
-- prices, so an order's profit can never disagree with the ledger it came from.
CREATE TABLE IF NOT EXISTS orders (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number            text NOT NULL UNIQUE,
  order_date        date NOT NULL,
  customer_id       uuid NOT NULL,
  customer_name     text NOT NULL,
  device_id         uuid REFERENCES devices (id) ON DELETE SET NULL,
  device_name       text,
  serial            text,
  fault             text NOT NULL,
  technician_id     uuid,
  technician_name   text,
  warehouse_id      uuid,
  tax_rate          numeric(9, 4) NOT NULL DEFAULT 14,
  no_parts          boolean NOT NULL DEFAULT false,
  status            text NOT NULL DEFAULT 'DRAFT'
                    CHECK (status IN ('DRAFT', 'WAITING_PART', 'IN_PROGRESS', 'DELIVERED', 'CANCELLED')),
  notes             text,
  -- The parts' real cost that left the store and has not come back.
  parts_cost        numeric(19, 4) NOT NULL DEFAULT 0,
  -- The program's own invoice for this order.
  invoice_id        uuid,
  invoice_number    text,
  invoice_subtotal  numeric(19, 4),
  invoice_tax       numeric(19, 4),
  invoice_total     numeric(19, 4),
  invoiced_at       timestamptz,
  delivered_at      timestamptz,
  cancelled_at      timestamptz,
  cancel_reason     text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid
);

CREATE INDEX IF NOT EXISTS orders_customer_idx ON orders (customer_id, order_date DESC);
CREATE INDEX IF NOT EXISTS orders_status_idx ON orders (status, order_date DESC);
CREATE INDEX IF NOT EXISTS orders_device_idx ON orders (device_id, order_date DESC);
CREATE INDEX IF NOT EXISTS orders_technician_idx ON orders (technician_name, order_date DESC);

-- Service lines: an inspection visit, the labour, or a discount the customer
-- sees on the invoice. Each one carries its own amount, because the whole point
-- of splitting them is that a visit fee is not labour and a discount is not a
-- fee.
CREATE TABLE IF NOT EXISTS service_lines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id    uuid NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('INSPECTION', 'LABOR', 'DISCOUNT')),
  description text,
  amount      numeric(19, 4) NOT NULL CHECK (amount > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid
);

CREATE INDEX IF NOT EXISTS service_lines_order_idx ON service_lines (order_id);

-- The parts an order uses, at the price the customer is charged. The cost is
-- filled from the stock movement when the parts are actually issued, not from
-- the item's card, so a price change after the issue cannot rewrite history.
CREATE TABLE IF NOT EXISTS order_parts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id      uuid NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  item_id       uuid NOT NULL,
  item_code     text,
  item_name     text,
  quantity      numeric(18, 4) NOT NULL CHECK (quantity > 0),
  unit_price    numeric(19, 4) NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
  issued_qty    numeric(18, 4) NOT NULL DEFAULT 0 CHECK (issued_qty >= 0),
  returned_qty  numeric(18, 4) NOT NULL DEFAULT 0 CHECK (returned_qty >= 0),
  cost_per_unit numeric(19, 4) NOT NULL DEFAULT 0 CHECK (cost_per_unit >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  CONSTRAINT order_parts_returned_within_issued CHECK (returned_qty <= issued_qty)
);

CREATE INDEX IF NOT EXISTS order_parts_order_idx ON order_parts (order_id);
CREATE INDEX IF NOT EXISTS order_parts_item_idx ON order_parts (item_id);

-- Every stock movement the order caused, with the program's own document that
-- carried it. A parts return is a movement of its own: reversing an invoice
-- never puts goods back on the shelf, because the goods may not have come back.
CREATE TABLE IF NOT EXISTS part_moves (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id              uuid NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  part_id               uuid REFERENCES order_parts (id) ON DELETE SET NULL,
  item_id               uuid NOT NULL,
  item_code             text,
  item_name             text,
  kind                  text NOT NULL CHECK (kind IN ('ISSUE', 'RETURN')),
  quantity              numeric(18, 4) NOT NULL CHECK (quantity > 0),
  cost                  numeric(19, 4) NOT NULL DEFAULT 0,
  stock_document_id     uuid,
  stock_document_number text,
  -- The entry that moved the value from the stock-difference account to work in
  -- progress (issue) or back (return). A draft here means the company's
  -- approval policy is holding it, and the order says so.
  reclass_journal_id    uuid,
  reclass_status        text,
  moved_at              timestamptz NOT NULL DEFAULT now(),
  moved_by              uuid
);

CREATE INDEX IF NOT EXISTS part_moves_order_idx ON part_moves (order_id, moved_at DESC);
