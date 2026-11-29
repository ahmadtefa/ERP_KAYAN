-- A return against a foreign-currency invoice reverses the invoice at the invoice's own rate.
-- The invoice keeps how much of its foreign total has been returned, and each posted return
-- keeps the foreign amount it took off, so reversing the return puts exactly that back.
ALTER TABLE sales_invoice_fx ADD COLUMN "foreignReturned" numeric(19,4) NOT NULL DEFAULT 0 CHECK ("foreignReturned" >= 0);
ALTER TABLE purchase_invoice_fx ADD COLUMN "foreignReturned" numeric(19,4) NOT NULL DEFAULT 0 CHECK ("foreignReturned" >= 0);

CREATE TABLE return_fx (
  "returnId" uuid PRIMARY KEY,
  "companyId" uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  side varchar(10) NOT NULL CHECK (side IN ('SALES','PURCHASE')),
  "invoiceId" uuid NOT NULL,
  currency varchar(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  rate numeric(19,8) NOT NULL CHECK (rate > 0),
  "foreignAmount" numeric(19,4) NOT NULL CHECK ("foreignAmount" >= 0),
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX return_fx_invoice_idx ON return_fx ("invoiceId");
