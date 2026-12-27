-- An operating expense the farm has used up but not yet paid for.
--
-- Labour, electricity and the vet's visit are costs of the month they were
-- used in, whether or not the money has left the bank. A farm that only
-- records what it has already paid shows a cost per litre that jumps around
-- with its payment habits. So an operating expense can now be recorded as
-- accrued: the entry debits the account of its kind and credits an accrued
-- liability, and the day the farm pays, its own payment voucher closes that
-- liability.
--
-- Once per month and kind: the run is recorded here, so recording the same
-- month's labour twice is refused instead of doubling it.

ALTER TABLE settings_all ADD COLUMN IF NOT EXISTS accrual_account text;

ALTER TABLE overhead_costs_all ADD COLUMN IF NOT EXISTS settlement text NOT NULL DEFAULT 'PAID'
  CHECK (settlement IN ('PAID', 'ACCRUED'));

ALTER TABLE overhead_costs_all ADD COLUMN IF NOT EXISTS overhead_month text;

CREATE TABLE IF NOT EXISTS overhead_runs_all (
  company_id     uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  period_month   text NOT NULL,
  kind           text NOT NULL,
  amount         numeric(19, 4) NOT NULL DEFAULT 0,
  journal_number text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, period_month, kind)
);

CREATE OR REPLACE VIEW overhead_runs AS
  SELECT * FROM overhead_runs_all WHERE company_id = current_setting('kayan.company_id')::uuid;

CREATE OR REPLACE VIEW overhead_costs AS
  SELECT * FROM overhead_costs_all WHERE company_id = current_setting('kayan.company_id')::uuid;

CREATE OR REPLACE VIEW settings AS
  SELECT * FROM settings_all WHERE company_id = current_setting('kayan.company_id')::uuid;
