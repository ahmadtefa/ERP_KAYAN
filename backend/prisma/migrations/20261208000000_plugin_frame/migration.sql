-- The frame an add-on plugs into.
--
-- Two tables, both bookkeeping: what is installed, and which company may use
-- it. An add-on's own data never lives here - it lives in a schema of its own
-- (`plugin_<id>`), which is why installing or removing one cannot touch a
-- single row of the customer's books.
CREATE TABLE IF NOT EXISTS "plugins" (
    "id" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "pluginApi" INTEGER NOT NULL,
    "coreMin" TEXT NOT NULL,
    "manifest" JSONB NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "installedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "plugins_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "plugin_companies" (
    "pluginId" TEXT NOT NULL,
    "companyId" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "activatedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "keyFingerprint" TEXT,
    CONSTRAINT "plugin_companies_pkey" PRIMARY KEY ("pluginId", "companyId")
);

ALTER TABLE "plugin_companies"
    ADD CONSTRAINT "plugin_companies_pluginId_fkey"
    FOREIGN KEY ("pluginId") REFERENCES "plugins"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "plugin_companies"
    ADD CONSTRAINT "plugin_companies_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
