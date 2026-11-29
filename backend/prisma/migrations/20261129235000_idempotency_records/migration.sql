-- A save that reached the server but whose answer was lost (timeout, dropped
-- connection) must not post twice when the user presses the button again.
-- The client sends one Idempotency-Key per intent; the server stores the
-- answer for 24 hours and replays it for the same key, company, user, route
-- and body. Raw-SQL table, no Prisma model.
CREATE TABLE IF NOT EXISTS idempotency_records (
  "companyId" uuid NOT NULL,
  "userId" uuid NOT NULL,
  "key" text NOT NULL,
  "route" text NOT NULL,
  "requestHash" text NOT NULL,
  "state" text NOT NULL DEFAULT 'IN_PROGRESS' CHECK ("state" IN ('IN_PROGRESS', 'DONE')),
  "responseCode" integer,
  "responseBody" jsonb,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("companyId", "userId", "key")
);
CREATE INDEX IF NOT EXISTS idempotency_records_created_idx ON idempotency_records ("createdAt");
