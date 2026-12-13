-- One installation, several companies: every row an add-on keeps now belongs to
-- exactly one company, and the add-on cannot reach another company's rows even
-- by mistake.
--
-- The mechanism is structural rather than remembered. Each table is renamed with
-- an `_all` suffix and exposed to the add-on under its old name through a view
-- that filters on the company in the session (`kayan.company_id`, set by the
-- frame for each request from the signed-in user). An insert that names no
-- company lands on the session's company; a read, an update or a delete only
-- ever sees that company's rows - including inside sub-queries and reports,
-- which is where a forgotten filter would otherwise leak another company's
-- numbers. The add-on's own code keeps querying `orders`, `devices`, … exactly
-- as before.

-- 1. The column. Nullable first, because existing rows have to be attributed
--    before it can be required.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS company_id uuid;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS company_id uuid;
ALTER TABLE service_lines ADD COLUMN IF NOT EXISTS company_id uuid;
ALTER TABLE order_parts ADD COLUMN IF NOT EXISTS company_id uuid;
ALTER TABLE part_moves ADD COLUMN IF NOT EXISTS company_id uuid;

-- 2. Attribution. The person who created a document is the only record of which
--    company it was created in, so that is what is used first; a line or a
--    movement follows the order it belongs to.
UPDATE orders o SET company_id = u."companyId"
  FROM public.users u
 WHERE o.company_id IS NULL AND o.created_by = u.id;

UPDATE devices d SET company_id = u."companyId"
  FROM public.users u
 WHERE d.company_id IS NULL AND d.created_by = u.id;

UPDATE service_lines s SET company_id = o.company_id
  FROM orders o
 WHERE s.company_id IS NULL AND s.order_id = o.id;

UPDATE order_parts p SET company_id = o.company_id
  FROM orders o
 WHERE p.company_id IS NULL AND p.order_id = o.id;

UPDATE part_moves m SET company_id = o.company_id
  FROM orders o
 WHERE m.company_id IS NULL AND m.order_id = o.id;

-- An installation that has only ever had one company cannot be ambiguous: the
-- documents that carry no creator belong to it.
UPDATE orders SET company_id = (SELECT id FROM public.companies)
 WHERE company_id IS NULL AND (SELECT count(*) FROM public.companies) = 1;
UPDATE devices SET company_id = (SELECT id FROM public.companies)
 WHERE company_id IS NULL AND (SELECT count(*) FROM public.companies) = 1;

-- Children of a document adopted just above follow their parent.
UPDATE service_lines s SET company_id = o.company_id
  FROM orders o
 WHERE s.company_id IS NULL AND s.order_id = o.id;
UPDATE order_parts p SET company_id = o.company_id
  FROM orders o
 WHERE p.company_id IS NULL AND p.order_id = o.id;
UPDATE part_moves m SET company_id = o.company_id
  FROM orders o
 WHERE m.company_id IS NULL AND m.order_id = o.id;

-- 3. Refuse rather than guess. On an installation with several companies, a
--    document that cannot be attributed would otherwise be handed to the wrong
--    company, and a maintenance order in the wrong company is a wrong invoice
--    and a wrong stock movement. The upgrade stops here with a message naming
--    what to fix instead.
DO $$
DECLARE
  orphan_orders int;
  orphan_devices int;
BEGIN
  SELECT count(*) INTO orphan_orders FROM orders WHERE company_id IS NULL;
  SELECT count(*) INTO orphan_devices FROM devices WHERE company_id IS NULL;
  IF orphan_orders > 0 OR orphan_devices > 0 THEN
    RAISE EXCEPTION
      'إضافة الصيانة فيها % أمر و% جهاز مسجلين قبل تقسيم البيانات على الشركات، ومش معروف تبع أي شركة. الإصلاح: راجع سجل البرنامج، أو ابدأ الإضافة على شركة واحدة.',
      orphan_orders, orphan_devices;
  END IF;
END $$;

-- 4. Required, and defaulted to the company in the session, so an insert that
--    names no company can only land on the company making the request.
ALTER TABLE orders ALTER COLUMN company_id SET DEFAULT current_setting('kayan.company_id')::uuid;
ALTER TABLE devices ALTER COLUMN company_id SET DEFAULT current_setting('kayan.company_id')::uuid;
ALTER TABLE service_lines ALTER COLUMN company_id SET DEFAULT current_setting('kayan.company_id')::uuid;
ALTER TABLE order_parts ALTER COLUMN company_id SET DEFAULT current_setting('kayan.company_id')::uuid;
ALTER TABLE part_moves ALTER COLUMN company_id SET DEFAULT current_setting('kayan.company_id')::uuid;

ALTER TABLE orders ALTER COLUMN company_id SET NOT NULL;
ALTER TABLE devices ALTER COLUMN company_id SET NOT NULL;
ALTER TABLE service_lines ALTER COLUMN company_id SET NOT NULL;
ALTER TABLE order_parts ALTER COLUMN company_id SET NOT NULL;
ALTER TABLE part_moves ALTER COLUMN company_id SET NOT NULL;

-- 5. Numbers are per company. The old unique constraint would have made two
--    companies' first order collide; the add-on now draws its numbers from
--    number_series below, one counter per company.
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_number_key;
CREATE UNIQUE INDEX IF NOT EXISTS orders_company_number_idx ON orders (company_id, number);

CREATE INDEX IF NOT EXISTS orders_company_idx ON orders (company_id, order_date DESC);
CREATE INDEX IF NOT EXISTS devices_company_idx ON devices (company_id);
CREATE INDEX IF NOT EXISTS service_lines_company_idx ON service_lines (company_id);
CREATE INDEX IF NOT EXISTS order_parts_company_idx ON order_parts (company_id);
CREATE INDEX IF NOT EXISTS part_moves_company_idx ON part_moves (company_id);

-- 6. One counter per company: an order number means the same thing in every
--    company, and a company's series starts at one.
CREATE TABLE IF NOT EXISTS number_series (
  company_id uuid NOT NULL,
  name       text NOT NULL,
  last_value bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (company_id, name)
);

INSERT INTO number_series (company_id, name, last_value)
SELECT o.company_id,
       'order-' || to_char(o.order_date, 'YYYY'),
       max(NULLIF(split_part(o.number, '-', 3), '')::bigint)
  FROM orders o
 WHERE to_char(o.order_date, 'YYYY') =
       (SELECT to_char(max(o2.order_date), 'YYYY') FROM orders o2 WHERE o2.company_id = o.company_id)
 GROUP BY o.company_id, to_char(o.order_date, 'YYYY')
ON CONFLICT (company_id, name) DO NOTHING;

-- 7. The views the add-on actually queries. `SELECT *` is expanded once, here,
--    so a later migration that adds a column to a table must re-create its view
--    (this file's own last statement is the pattern to copy).
ALTER TABLE devices RENAME TO devices_all;
ALTER TABLE orders RENAME TO orders_all;
ALTER TABLE service_lines RENAME TO service_lines_all;
ALTER TABLE order_parts RENAME TO order_parts_all;
ALTER TABLE part_moves RENAME TO part_moves_all;
ALTER TABLE number_series RENAME TO number_series_all;

CREATE VIEW devices AS
  SELECT * FROM devices_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW orders AS
  SELECT * FROM orders_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW service_lines AS
  SELECT * FROM service_lines_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW order_parts AS
  SELECT * FROM order_parts_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW part_moves AS
  SELECT * FROM part_moves_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW number_series AS
  SELECT * FROM number_series_all WHERE company_id = current_setting('kayan.company_id')::uuid;
