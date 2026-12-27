-- A general expense the farm has used up but not yet paid for.
--
-- Spreading the farm's monthly general expenses over its cycles is not a
-- payment: nothing left the cash box yet. Posting it against cash would say the
-- money went out, and leaving it unposted understates the cycle's cost, which
-- makes the profit look better than it is. So the monthly entry debits the
-- expense account and credits an accrued liability, and the day the farm
-- actually pays, its own payment voucher closes that liability.
--
-- One entry per month: the run is recorded here so a second run of the same
-- month is refused instead of doubling the farm's overhead.

ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS accrual_account text;

-- Which month a general-expense line belongs to, so recalculating one month
-- never touches another month's lines.
ALTER TABLE cycle_expenses_all ADD COLUMN IF NOT EXISTS overhead_month text;

CREATE TABLE IF NOT EXISTS overhead_runs_all (
  company_id    uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  period_month  text NOT NULL,
  amount        numeric(19, 4) NOT NULL DEFAULT 0,
  journal_number text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, period_month)
);

CREATE OR REPLACE VIEW overhead_runs AS
  SELECT * FROM overhead_runs_all WHERE company_id = current_setting('kayan.company_id')::uuid;

CREATE OR REPLACE VIEW cycle_expenses AS
  SELECT * FROM cycle_expenses_all WHERE company_id = current_setting('kayan.company_id')::uuid;

CREATE OR REPLACE VIEW settings AS
  SELECT * FROM settings_all WHERE company_id = current_setting('kayan.company_id')::uuid;
