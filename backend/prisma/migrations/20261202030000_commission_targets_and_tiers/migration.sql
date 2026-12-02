-- Rep commissions by target: a monthly target per rep, an editable tier table
-- (achievement % of the target -> commission rate %), and the rep a customer
-- belongs to so an invoice earns its commission without being assigned by hand.

-- Nullable on purpose: a restore file written before this column existed has to
-- load into this schema, and a rep with no target is the same as a target of 0.
ALTER TABLE sales_reps ADD COLUMN "monthlyTarget" numeric(19,4) DEFAULT 0;
ALTER TABLE sales_reps ADD CONSTRAINT sales_reps_target_nonnegative CHECK ("monthlyTarget" IS NULL OR "monthlyTarget" >= 0);

-- The rep a customer buys through. Null means the customer has no rep, and an
-- invoice of theirs is put under one by hand as before.
ALTER TABLE customers ADD COLUMN "salesRepId" uuid;
ALTER TABLE customers ADD CONSTRAINT customers_sales_rep_fk FOREIGN KEY ("salesRepId") REFERENCES sales_reps(id) ON DELETE SET NULL;
CREATE INDEX customers_sales_rep ON customers ("companyId", "salesRepId");

-- Achievement bands. fromPercent is the lowest achievement of the band, so the
-- band that applies is the one with the largest fromPercent not above the
-- achievement. The rate of that band is applied to all the rep's sales.
CREATE TABLE commission_tiers (
  id uuid PRIMARY KEY,
  "companyId" uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  "fromPercent" numeric(7,4) NOT NULL CHECK ("fromPercent" >= 0 AND "fromPercent" <= 1000),
  "ratePercent" numeric(7,4) NOT NULL CHECK ("ratePercent" >= 0 AND "ratePercent" <= 100),
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX commission_tiers_from ON commission_tiers ("companyId", "fromPercent");

-- Every company starts with the four bands the business asked for, so the screen
-- opens with something to edit rather than an empty table.
INSERT INTO commission_tiers (id, "companyId", "fromPercent", "ratePercent")
SELECT gen_random_uuid(), c.id, v.f, v.r
  FROM companies c
 CROSS JOIN (VALUES (0, 0), (25, 0.5), (50, 1), (100, 2)) AS v(f, r)
ON CONFLICT ("companyId", "fromPercent") DO NOTHING;
