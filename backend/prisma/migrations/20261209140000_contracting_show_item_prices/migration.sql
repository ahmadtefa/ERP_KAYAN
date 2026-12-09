-- Whether the customer's copy of a «فاتورة توريد وتركيب» prints a price on each
-- item. Off unless the invoice asks for it: the station is sold as one job, and
-- a line price on the paper is a separate decision from how the total is worked
-- out. A lump invoice carries no line prices at all, so this only changes what
-- an itemized invoice prints.
ALTER TABLE "contracting_invoices"
  ADD COLUMN IF NOT EXISTS "showItemPrices" boolean NOT NULL DEFAULT false;
