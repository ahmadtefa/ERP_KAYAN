-- Point of sale: the returns a till rang offline, each one waiting for the
-- sale it belongs to. Additive only: a KAYAN-only company never touches it.

CREATE TABLE IF NOT EXISTS "pos_returns" (
  "id"              UUID NOT NULL,
  "companyId"       UUID NOT NULL,
  "deviceId"        UUID NOT NULL,
  "clientKey"       VARCHAR(120) NOT NULL,
  "payloadHash"     VARCHAR(64) NOT NULL,
  "saleClientKey"   VARCHAR(120) NOT NULL,
  "status"          VARCHAR(16) NOT NULL,
  "returnInvoiceId" UUID,
  "returnNumber"    VARCHAR(40),
  "reason"          VARCHAR(64),
  "message"         TEXT,
  "returnedAt"      TIMESTAMP(3) NOT NULL,
  "totalAmount"     DECIMAL(19,4) NOT NULL,
  "cashAmount"      DECIMAL(19,4),
  "cardAmount"      DECIMAL(19,4),
  "tries"           INTEGER NOT NULL DEFAULT 0,
  "lastTryAt"       TIMESTAMP(3),
  "receivedAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL,
  CONSTRAINT "pos_returns_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "pos_returns_companyId_deviceId_clientKey_key"
  ON "pos_returns" ("companyId", "deviceId", "clientKey");
CREATE INDEX IF NOT EXISTS "pos_returns_companyId_status_idx" ON "pos_returns" ("companyId", "status");
CREATE INDEX IF NOT EXISTS "pos_returns_companyId_deviceId_saleClientKey_idx"
  ON "pos_returns" ("companyId", "deviceId", "saleClientKey");

-- A return is looked up by the credit note it became, and the reports read the
-- returns of a company in the order they were received.
CREATE INDEX IF NOT EXISTS "pos_returns_return_invoice_idx" ON "pos_returns" ("companyId", "returnInvoiceId");
