-- Whether the store counts what arrived before it enters stock.
--
-- Off for every company that already exists, and off for every company made from
-- now on: an invoice posts into stock exactly as it always has, with the same
-- entries and the same figures. Switching it on is what makes an invoice book its
-- goods to a goods-awaiting-receipt account and wait for the store's count.
ALTER TABLE "company_settings" ADD COLUMN "purchaseReceiptCounting" BOOLEAN NOT NULL DEFAULT false;
