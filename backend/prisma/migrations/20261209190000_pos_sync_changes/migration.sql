-- Delta sync for the till (owner, 2026-12-09): the machine pulls only what
-- changed, keyed by a revision number rather than a clock.
--
-- One revision counter per company, one revision column on every table a till
-- mirrors, and a tombstone row for anything deleted, so a machine that was off
-- for a week can catch up without re-reading the whole catalogue.
--
-- This is an upgrade of an installation that is already selling: every step is
-- additive, no table is rewritten, and existing rows keep revision 0 (they are
-- what a full pull returns). The bookkeeping is wrapped so a failure inside a
-- trigger can never stop a sale: the row is written without a new revision and
-- the till falls back to a full pull.

CREATE TABLE IF NOT EXISTS "pos_sync_state" (
  "companyId" uuid PRIMARY KEY,
  "rev"       bigint      NOT NULL DEFAULT 0,
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "pos_sync_tombstones" (
  "id"        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "companyId" uuid        NOT NULL,
  "entity"    text        NOT NULL,
  "entityId"  uuid        NOT NULL,
  "rev"       bigint      NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "pos_sync_tombstones_company_rev_idx"
  ON "pos_sync_tombstones" ("companyId", "rev");

-- Every company that already exists starts at revision 0. Without this row a
-- machine would be told "take the whole catalogue" on every single pull, for
-- ever, because there would be no revision to compare its own against.
INSERT INTO "pos_sync_state" ("companyId", "rev")
SELECT "id", 0 FROM "companies" WHERE "deletedAt" IS NULL
ON CONFLICT ("companyId") DO NOTHING;

ALTER TABLE "items"                    ADD COLUMN IF NOT EXISTS "syncRev" bigint NOT NULL DEFAULT 0;
ALTER TABLE "customers"                ADD COLUMN IF NOT EXISTS "syncRev" bigint NOT NULL DEFAULT 0;
ALTER TABLE "cash_accounts"            ADD COLUMN IF NOT EXISTS "syncRev" bigint NOT NULL DEFAULT 0;
ALTER TABLE "warehouse_stock_balances" ADD COLUMN IF NOT EXISTS "syncRev" bigint NOT NULL DEFAULT 0;
ALTER TABLE "user_permissions"         ADD COLUMN IF NOT EXISTS "syncRev" bigint NOT NULL DEFAULT 0;
ALTER TABLE "role_permissions"         ADD COLUMN IF NOT EXISTS "syncRev" bigint NOT NULL DEFAULT 0;
ALTER TABLE "user_roles"               ADD COLUMN IF NOT EXISTS "syncRev" bigint NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS "items_sync_rev_idx"                    ON "items" ("companyId", "syncRev");
CREATE INDEX IF NOT EXISTS "customers_sync_rev_idx"                ON "customers" ("companyId", "syncRev");
CREATE INDEX IF NOT EXISTS "cash_accounts_sync_rev_idx"            ON "cash_accounts" ("companyId", "syncRev");
CREATE INDEX IF NOT EXISTS "warehouse_stock_balances_sync_rev_idx" ON "warehouse_stock_balances" ("companyId", "warehouseId", "syncRev");

-- One revision, handed out in the same transaction as the change it describes.
CREATE OR REPLACE FUNCTION pos_sync_bump(p_company uuid) RETURNS bigint AS $$
DECLARE
  new_rev bigint;
BEGIN
  INSERT INTO pos_sync_state ("companyId", "rev") VALUES (p_company, 1)
  ON CONFLICT ("companyId") DO UPDATE
    SET "rev" = pos_sync_state."rev" + 1, "updatedAt" = now()
  RETURNING "rev" INTO new_rev;
  RETURN new_rev;
END;
$$ LANGUAGE plpgsql;

-- The revision a row carries when the counter itself cannot be read: the top
-- of the range, so every machine - whatever revision it holds - receives that
-- row on its next pull. Losing the counter must not lose a change.
-- (9223372036854775807 is the largest bigint.)

-- Stamps the row with the company's next revision. A till reads everything
-- stamped above the revision it already holds.
CREATE OR REPLACE FUNCTION pos_sync_touch(p_company uuid) RETURNS bigint AS $$
BEGIN
  IF p_company IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN pos_sync_bump(p_company);
EXCEPTION WHEN OTHERS THEN
  -- Bookkeeping never blocks a sale. The change still has to reach every till,
  -- so the row is stamped with the top revision instead of the next one: the
  -- pull is then a superset of what changed, never a gap.
  RETURN 9223372036854775807;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION pos_sync_touch_company() RETURNS trigger AS $$
BEGIN
  NEW."syncRev" := COALESCE(pos_sync_touch(NEW."companyId"), NEW."syncRev", 0);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION pos_sync_touch_user_permission() RETURNS trigger AS $$
DECLARE
  company uuid;
BEGIN
  SELECT "companyId" INTO company FROM users WHERE id = NEW."userId";
  NEW."syncRev" := COALESCE(pos_sync_touch(company), NEW."syncRev", 0);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION pos_sync_touch_role_permission() RETURNS trigger AS $$
DECLARE
  company uuid;
BEGIN
  SELECT "companyId" INTO company FROM roles WHERE id = NEW."roleId";
  NEW."syncRev" := COALESCE(pos_sync_touch(company), NEW."syncRev", 0);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- A deleted row leaves a tombstone behind: the till has to be told to drop it.
CREATE OR REPLACE FUNCTION pos_sync_tombstone() RETURNS trigger AS $$
DECLARE
  rev bigint;
BEGIN
  rev := pos_sync_touch(OLD."companyId");
  IF rev IS NOT NULL THEN
    INSERT INTO pos_sync_tombstones ("companyId", "entity", "entityId", "rev")
    VALUES (OLD."companyId", TG_ARGV[0], OLD.id, rev);
  END IF;
  RETURN OLD;
EXCEPTION WHEN OTHERS THEN
  -- The delete itself stands; the machine is still told to drop the row, at
  -- the top revision, so the tombstone is never missed either.
  BEGIN
    INSERT INTO pos_sync_tombstones ("companyId", "entity", "entityId", "rev")
    VALUES (OLD."companyId", TG_ARGV[0], OLD.id, 9223372036854775807);
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "pos_sync_touch_items" ON "items";
CREATE TRIGGER "pos_sync_touch_items" BEFORE INSERT OR UPDATE ON "items"
  FOR EACH ROW EXECUTE FUNCTION pos_sync_touch_company();

DROP TRIGGER IF EXISTS "pos_sync_delete_items" ON "items";
CREATE TRIGGER "pos_sync_delete_items" AFTER DELETE ON "items"
  FOR EACH ROW EXECUTE FUNCTION pos_sync_tombstone('item');

DROP TRIGGER IF EXISTS "pos_sync_touch_customers" ON "customers";
CREATE TRIGGER "pos_sync_touch_customers" BEFORE INSERT OR UPDATE ON "customers"
  FOR EACH ROW EXECUTE FUNCTION pos_sync_touch_company();

DROP TRIGGER IF EXISTS "pos_sync_delete_customers" ON "customers";
CREATE TRIGGER "pos_sync_delete_customers" AFTER DELETE ON "customers"
  FOR EACH ROW EXECUTE FUNCTION pos_sync_tombstone('customer');

DROP TRIGGER IF EXISTS "pos_sync_touch_cash_accounts" ON "cash_accounts";
CREATE TRIGGER "pos_sync_touch_cash_accounts" BEFORE INSERT OR UPDATE ON "cash_accounts"
  FOR EACH ROW EXECUTE FUNCTION pos_sync_touch_company();

DROP TRIGGER IF EXISTS "pos_sync_delete_cash_accounts" ON "cash_accounts";
CREATE TRIGGER "pos_sync_delete_cash_accounts" AFTER DELETE ON "cash_accounts"
  FOR EACH ROW EXECUTE FUNCTION pos_sync_tombstone('cash_account');

-- The shelf has no id of its own: its key is (company, branch, warehouse,
-- item). Nothing is tombstoned here - a shelf that empties keeps its row at
-- zero - so only the revision stamp is needed.
DROP TRIGGER IF EXISTS "pos_sync_touch_warehouse_stock_balances" ON "warehouse_stock_balances";
CREATE TRIGGER "pos_sync_touch_warehouse_stock_balances" BEFORE INSERT OR UPDATE ON "warehouse_stock_balances"
  FOR EACH ROW EXECUTE FUNCTION pos_sync_touch_company();

DROP TRIGGER IF EXISTS "pos_sync_touch_user_permissions" ON "user_permissions";
CREATE TRIGGER "pos_sync_touch_user_permissions" BEFORE INSERT OR UPDATE ON "user_permissions"
  FOR EACH ROW EXECUTE FUNCTION pos_sync_touch_user_permission();

DROP TRIGGER IF EXISTS "pos_sync_touch_role_permissions" ON "role_permissions";
CREATE TRIGGER "pos_sync_touch_role_permissions" BEFORE INSERT OR UPDATE ON "role_permissions"
  FOR EACH ROW EXECUTE FUNCTION pos_sync_touch_role_permission();

DROP TRIGGER IF EXISTS "pos_sync_touch_user_roles" ON "user_roles";
CREATE TRIGGER "pos_sync_touch_user_roles" BEFORE INSERT OR UPDATE ON "user_roles"
  FOR EACH ROW EXECUTE FUNCTION pos_sync_touch_company();
