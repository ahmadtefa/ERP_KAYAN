-- Point of sale: a till that raises the same invoice a person would.
--
-- Three tables and four columns. Nothing here changes how a sale posts: a
-- sale from a till is a normal sales invoice, which is the whole point. What
-- this adds is where the invoice came from (which machine, which shelf,
-- which cash box), and how a batch resent after a dropped connection is
-- recognised instead of booked twice.

-- ── one row per till ────────────────────────────────────────────────────────
CREATE TABLE "pos_devices" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "code" VARCHAR(24) NOT NULL,
    "nameAr" VARCHAR(80) NOT NULL,
    "nameEn" VARCHAR(80) NOT NULL,
    "warehouseId" UUID NOT NULL,
    "cashAccountId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "allowOverIssue" BOOLEAN NOT NULL DEFAULT true,
    "pairingCodeHash" VARCHAR(64),
    "pairingExpiresAt" TIMESTAMP(3),
    "lastSeenAt" TIMESTAMP(3),
    "lastSyncAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "revokedBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pos_devices_pkey" PRIMARY KEY ("id")
);

-- A device is a row somebody configured; the things it names must exist.
-- RESTRICT, not CASCADE: deleting the shelf a till sells from would leave the
-- till pointing at nothing, and the person should retire the till first.
ALTER TABLE "pos_devices" ADD CONSTRAINT "pos_devices_company_fk"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;
ALTER TABLE "pos_devices" ADD CONSTRAINT "pos_devices_branch_fk"
    FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE RESTRICT;
ALTER TABLE "pos_devices" ADD CONSTRAINT "pos_devices_warehouse_fk"
    FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT;
ALTER TABLE "pos_devices" ADD CONSTRAINT "pos_devices_cash_account_fk"
    FOREIGN KEY ("cashAccountId") REFERENCES "cash_accounts"("id") ON DELETE RESTRICT;
ALTER TABLE "pos_devices" ADD CONSTRAINT "pos_devices_customer_fk"
    FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE RESTRICT;
ALTER TABLE "pos_devices" ADD CONSTRAINT "pos_devices_user_fk"
    FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT;

CREATE UNIQUE INDEX "pos_devices_companyId_code_key" ON "pos_devices"("companyId", "code");
-- Two tills may not sell from the same shelf: their counts would drift apart
-- and neither could be reconciled on its own.
CREATE UNIQUE INDEX "pos_devices_companyId_warehouseId_key" ON "pos_devices"("companyId", "warehouseId");
CREATE INDEX "pos_devices_companyId_branchId_idx" ON "pos_devices"("companyId", "branchId");
CREATE INDEX "pos_devices_userId_idx" ON "pos_devices"("userId");

-- ── one row per sale the till sent ──────────────────────────────────────────
-- The idempotency record. A sale that became an invoice points at it; a sale
-- that was held or refused keeps its own row so the till's figures are never
-- lost and the machine is told the same answer every time it asks.
CREATE TABLE "pos_sales" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "clientKey" VARCHAR(120) NOT NULL,
    "payloadHash" VARCHAR(64) NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "invoiceId" UUID,
    "reason" VARCHAR(64),
    "message" TEXT,
    "soldAt" TIMESTAMP(3) NOT NULL,
    "totalAmount" DECIMAL(19,4) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pos_sales_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "pos_sales" ADD CONSTRAINT "pos_sales_company_fk"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;
ALTER TABLE "pos_sales" ADD CONSTRAINT "pos_sales_device_fk"
    FOREIGN KEY ("deviceId") REFERENCES "pos_devices"("id") ON DELETE RESTRICT;
ALTER TABLE "pos_sales" ADD CONSTRAINT "pos_sales_invoice_fk"
    FOREIGN KEY ("invoiceId") REFERENCES "sales_invoices"("id") ON DELETE RESTRICT;

CREATE UNIQUE INDEX "pos_sales_companyId_deviceId_clientKey_key"
    ON "pos_sales"("companyId", "deviceId", "clientKey");
CREATE INDEX "pos_sales_companyId_status_idx" ON "pos_sales"("companyId", "status");

-- ── one row per sync request ────────────────────────────────────────────────
-- A disputed sale is traced to the batch it arrived in, and a machine that
-- keeps failing is visible instead of silent.
CREATE TABLE "pos_sync_batches" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "batchKey" VARCHAR(120) NOT NULL,
    "payloadHash" VARCHAR(64) NOT NULL,
    "received" INTEGER NOT NULL DEFAULT 0,
    "synced" INTEGER NOT NULL DEFAULT 0,
    "held" INTEGER NOT NULL DEFAULT 0,
    "refused" INTEGER NOT NULL DEFAULT 0,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pos_sync_batches_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "pos_sync_batches" ADD CONSTRAINT "pos_sync_batches_company_fk"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT;
ALTER TABLE "pos_sync_batches" ADD CONSTRAINT "pos_sync_batches_device_fk"
    FOREIGN KEY ("deviceId") REFERENCES "pos_devices"("id") ON DELETE RESTRICT;

CREATE UNIQUE INDEX "pos_sync_batches_companyId_deviceId_batchKey_key"
    ON "pos_sync_batches"("companyId", "deviceId", "batchKey");

-- ── the invoice learns where it came from ───────────────────────────────────
-- Nullable throughout: every invoice raised before today, and every invoice
-- raised at a desk, has no till behind it.
ALTER TABLE "sales_invoices" ADD COLUMN "posDeviceId" UUID;
ALTER TABLE "sales_invoices" ADD COLUMN "clientKey" VARCHAR(120);
ALTER TABLE "sales_invoices" ADD COLUMN "clientKeyHash" VARCHAR(64);
ALTER TABLE "sales_invoices" ADD COLUMN "posReceiptNumber" VARCHAR(40);
ALTER TABLE "sales_invoices" ADD COLUMN "posSoldAt" TIMESTAMP(3);

ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_pos_device_fk"
    FOREIGN KEY ("posDeviceId") REFERENCES "pos_devices"("id") ON DELETE RESTRICT;

-- The guard itself, not a comment about one: the same sale cannot become two
-- invoices even if two retries race. NULLs are distinct in PostgreSQL, so the
-- thousands of invoices with no till are unaffected.
CREATE UNIQUE INDEX "sales_invoice_pos_client_key"
    ON "sales_invoices"("companyId", "posDeviceId", "clientKey");
