-- A sales return can give back value only: the customer is credited for the
-- goods, but the goods never come back, so no stock movement is written and no
-- cost leaves cost of goods sold. The flag lives on the credit note.
ALTER TABLE "sales_invoices" ADD COLUMN "valueOnly" BOOLEAN NOT NULL DEFAULT false;
