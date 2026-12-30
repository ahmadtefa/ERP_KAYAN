-- Where the workshop's spare parts leave from.
--
-- Parts were issued out of the order's own store when the order named one, and
-- out of whatever store happened to be the branch default when it did not - so
-- the store the finished goods wait in was as likely as the parts store. The
-- workshop now names its parts store once, here, and the issue follows it.
--
-- Empty keeps the branch default the add-on has always used, so an installation
-- that never opens this screen keeps working exactly as it did.
CREATE TABLE IF NOT EXISTS settings_all (
  company_id        uuid PRIMARY KEY DEFAULT current_setting('kayan.company_id')::uuid,
  default_warehouse text,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        uuid
);

CREATE VIEW settings AS
  SELECT * FROM settings_all WHERE company_id = current_setting('kayan.company_id')::uuid;
