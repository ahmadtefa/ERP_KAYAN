-- Posting no longer queues behind every other posting of the company.
-- The period row was locked FOR UPDATE on every stock movement and journal insert, so two people posting at
-- the same time waited for each other. FOR SHARE lets any number of postings hold the period together, while
-- closing the period (an UPDATE of that row) still waits for every open posting and blocks new ones until it
-- commits, so a close cannot slip between a check and its insert.
CREATE OR REPLACE FUNCTION kayan_require_open_fiscal_period(
  p_company_id uuid,
  p_date date
) RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_status "PeriodStatus";
BEGIN
  SELECT status
    INTO v_status
    FROM fiscal_periods
   WHERE "companyId" = p_company_id
     AND "startDate" <= p_date
     AND "endDate" >= p_date
   ORDER BY "startDate" DESC
   LIMIT 1
   FOR SHARE;

  IF v_status IS NULL THEN
    RETURN;
  END IF;

  IF v_status <> 'OPEN' THEN
    RAISE EXCEPTION 'Fiscal period is closed for company % on %', p_company_id, p_date
      USING ERRCODE = '23514';
  END IF;
END;
$$;
