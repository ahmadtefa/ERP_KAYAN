-- WhatsApp alerts to the shop's own employees: the number each one gave, the
-- provider the shop chose, and every message the program tried to send.
--
-- The provider is a setting because the account behind it belongs to the shop,
-- not to the program. The default is the local provider: it records the
-- message and never leaves the machine, so the feature can be switched on,
-- read and tested before anyone pays for a business account.
ALTER TABLE hr_employees ADD COLUMN phone varchar(40);

ALTER TABLE company_settings
  ADD COLUMN "whatsappEmployeeAlertsEnabled" boolean NOT NULL DEFAULT false,
  ADD COLUMN "whatsappProvider" varchar(32) NOT NULL DEFAULT 'local',
  ADD COLUMN "whatsappSenderId" varchar(64);

ALTER TABLE company_settings ADD CONSTRAINT company_settings_whatsapp_provider_values CHECK (
  "whatsappProvider" IN ('local', 'cloud')
);

CREATE TABLE whatsapp_messages (
  id uuid PRIMARY KEY,
  "companyId" uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  "notificationId" uuid REFERENCES notifications(id) ON DELETE CASCADE,
  "employeeId" uuid REFERENCES hr_employees(id) ON DELETE SET NULL,
  "recipientPhone" varchar(40) NOT NULL,
  "recipientName" varchar(160),
  kind varchar(64) NOT NULL,
  body text NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'SENT', 'DELIVERED', 'FAILED')),
  provider varchar(32) NOT NULL,
  "providerMessageId" varchar(120),
  attempts integer NOT NULL DEFAULT 0,
  "lastError" text,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "sentAt" timestamptz
);

-- One message per employee per notification, whatever else happens: a scan
-- that runs twice must not send the same alert twice.
CREATE UNIQUE INDEX whatsapp_messages_once
  ON whatsapp_messages ("companyId", "notificationId", "employeeId");
CREATE INDEX whatsapp_messages_pending ON whatsapp_messages ("companyId", status);
