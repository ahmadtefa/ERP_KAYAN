-- One licence per company. The link is additive: a licence no company has used
-- yet stays unlinked, and the existing single licence is linked to the existing
-- single company so nothing changes for a one-company installation.
ALTER TABLE "license_installations" ADD COLUMN IF NOT EXISTS "companyId" UUID;
CREATE UNIQUE INDEX IF NOT EXISTS "license_installations_companyId_key" ON "license_installations"("companyId");
ALTER TABLE "license_seat_usage" ADD COLUMN IF NOT EXISTS "companyId" UUID;
CREATE INDEX IF NOT EXISTS "license_seat_usage_companyId_idx" ON "license_seat_usage"("companyId");

UPDATE "license_installations" li
   SET "companyId" = (SELECT c.id FROM "companies" c WHERE c."deletedAt" IS NULL LIMIT 1)
 WHERE li."companyId" IS NULL
   AND (SELECT count(*) FROM "license_installations") = 1
   AND (SELECT count(*) FROM "companies" WHERE "deletedAt" IS NULL) = 1;

UPDATE "license_seat_usage" su
   SET "companyId" = u."companyId"
  FROM "users" u
 WHERE su."userId" = u.id AND su."companyId" IS NULL;
