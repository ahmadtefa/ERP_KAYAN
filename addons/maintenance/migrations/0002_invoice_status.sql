-- Whether the invoice the order carries is posted or still a draft.
--
-- A company can refuse to post an invoice (a credit limit, a closed period, an
-- approval policy). The invoice then exists as a draft, and the order has to say
-- so: a retry must post that draft, never raise a second invoice for the same
-- work. The column is what lets the order tell the two apart.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS invoice_status text;

-- Every order that already carries an invoice was posted before this column
-- existed: the invoiced_at stamp is what said so.
UPDATE orders SET invoice_status = 'posted' WHERE invoice_id IS NOT NULL AND invoice_status IS NULL;
