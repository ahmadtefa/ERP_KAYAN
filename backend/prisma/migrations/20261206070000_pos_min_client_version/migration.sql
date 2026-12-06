-- Point of sale: the oldest till program this company accepts. Additive only.

ALTER TABLE "company_settings"
  ADD COLUMN IF NOT EXISTS "posMinClientVersion" VARCHAR(20);
