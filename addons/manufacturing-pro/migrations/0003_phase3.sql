-- Phase 3 of the advanced manufacturing add-on: the warehouse an order works in,
-- the sales order it is making for, and what the shelf can actually supply.
--
-- Additive only. Three columns on the add-on's own order table, and the view
-- re-created to carry them. The program's tables and behaviour are untouched:
-- the warehouse is passed to the program's own stock door, which already knows
-- what a warehouse is, and the availability is read through a new read-only door.

ALTER TABLE production_orders_all ADD COLUMN IF NOT EXISTS warehouse_id uuid;
ALTER TABLE production_orders_all ADD COLUMN IF NOT EXISTS warehouse_name text;
ALTER TABLE production_orders_all ADD COLUMN IF NOT EXISTS sales_order_ref text;

CREATE OR REPLACE VIEW production_orders AS
  SELECT * FROM production_orders_all WHERE company_id = current_setting('kayan.company_id')::uuid;
