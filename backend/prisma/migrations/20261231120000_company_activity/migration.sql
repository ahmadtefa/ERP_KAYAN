-- What the company works with.
--
-- The activity is not a label on the company: it is the add-on the company's
-- screens come from, and it is chosen once, when the company is created. A
-- company that already runs an add-on gets that add-on's activity recorded here,
-- so an installation that is upgraded does not have to answer the question
-- again - and a company that runs none keeps NORMAL, which is the program as it
-- already was.
CREATE TYPE "CompanyActivity" AS ENUM (
  'NORMAL',
  'AGRICULTURE',
  'MANUFACTURING',
  'MANUFACTURING_PRO',
  'MAINTENANCE',
  'DAIRY',
  'CONTRACTING'
);

ALTER TABLE "companies" ADD COLUMN "activity" "CompanyActivity" NOT NULL DEFAULT 'NORMAL';

-- The activity of a company that already exists is the add-on it already runs.
-- One add-on at a time: a company that runs two keeps the one whose work is the
-- whole business (a farm that also packs its crop is still a farm), and the
-- rest stays as it was - the add-on is not switched off by this migration.
UPDATE "companies" AS c
SET "activity" = m."activity"
FROM (
  SELECT
    pc."companyId",
    CASE
      WHEN bool_or(pc."pluginId" = 'agriculture') THEN 'AGRICULTURE'
      WHEN bool_or(pc."pluginId" = 'dairy') THEN 'DAIRY'
      WHEN bool_or(pc."pluginId" = 'manufacturing-pro') THEN 'MANUFACTURING_PRO'
      WHEN bool_or(pc."pluginId" = 'manufacturing') THEN 'MANUFACTURING'
      WHEN bool_or(pc."pluginId" = 'maintenance') THEN 'MAINTENANCE'
      ELSE 'NORMAL'
    END::"CompanyActivity" AS "activity"
  FROM "plugin_companies" AS pc
  WHERE pc."enabled" = true
  GROUP BY pc."companyId"
) AS m
WHERE c."id" = m."companyId"
  AND m."activity" <> 'NORMAL';
