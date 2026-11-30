-- A stock issue needs a cost centre, and the only automatic choice is the sole
-- active one. Give every company that has no cost centre at all one general
-- centre so its first issue is not refused. Companies that already have a
-- centre (even an inactive or deleted one) are left alone. Safe to run twice.
INSERT INTO "cost_centers" ("id", "companyId", "code", "nameEn", "nameAr", "type", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid(), c."id", 'GENERAL', 'General', 'عام', 'ADMINISTRATIVE_UNIT', true, now(), now()
FROM "companies" c
WHERE NOT EXISTS (SELECT 1 FROM "cost_centers" cc WHERE cc."companyId" = c."id")
ON CONFLICT ("companyId", "code") DO NOTHING;
