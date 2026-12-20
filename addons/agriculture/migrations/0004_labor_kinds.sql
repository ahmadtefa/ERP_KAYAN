-- What kind of labour the expense paid for.
--
-- «عمالة» was one line in the cost report, and a farm knows the difference
-- between planting labour and harvest labour: one is paid before anything grows,
-- the other after. The types are the farm's own list, because every farm divides
-- its work its own way - a default five are seeded for a company the first time
-- it opens the screen, and it adds or switches off from there.
--
-- The expense keeps its kind (LABOR) exactly as before; this is a second level
-- underneath it, so nothing already reported or already costed changes.

CREATE TABLE IF NOT EXISTS labor_kinds_all (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  name_ar     text NOT NULL,
  sort_order  integer NOT NULL DEFAULT 100,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  UNIQUE (company_id, name_ar)
);

-- Nullable on purpose: a labour expense recorded before this migration has no
-- type, and it keeps reporting under «بدون نوع» instead of being guessed into
-- one.
ALTER TABLE cycle_expenses_all ADD COLUMN IF NOT EXISTS labor_kind text;

CREATE INDEX IF NOT EXISTS labor_kinds_all_company_idx ON labor_kinds_all (company_id, sort_order);

-- The view the add-on queries: the company in the session, and nothing else.
CREATE VIEW labor_kinds AS
  SELECT * FROM labor_kinds_all WHERE company_id = current_setting('kayan.company_id')::uuid;

-- The expenses view was created with SELECT *, so it is re-created to carry the
-- new column.
CREATE OR REPLACE VIEW cycle_expenses AS
  SELECT * FROM cycle_expenses_all WHERE company_id = current_setting('kayan.company_id')::uuid;
