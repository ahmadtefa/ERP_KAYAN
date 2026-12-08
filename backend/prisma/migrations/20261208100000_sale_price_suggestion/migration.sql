-- The shop's own margin, and how the price it produces is rounded. The price
-- itself is never stored: it is worked out from the average cost the stock
-- already carries, so a change here restates every suggestion at once.
ALTER TABLE company_settings
  ADD COLUMN "salePriceSuggestionEnabled" boolean NOT NULL DEFAULT true,
  ADD COLUMN "salePriceTargetMargin" decimal(5, 2),
  ADD COLUMN "salePriceRounding" decimal(4, 2) NOT NULL DEFAULT 0.50,
  ADD COLUMN "salePriceShowActualMargin" boolean NOT NULL DEFAULT true;

ALTER TABLE company_settings ADD CONSTRAINT company_settings_sale_price_margin_range CHECK (
  "salePriceTargetMargin" IS NULL OR
  ("salePriceTargetMargin" >= 1 AND "salePriceTargetMargin" <= 300)
);

ALTER TABLE company_settings ADD CONSTRAINT company_settings_sale_price_rounding_values CHECK (
  "salePriceRounding" IN (0, 0.25, 0.50, 1.00)
);
