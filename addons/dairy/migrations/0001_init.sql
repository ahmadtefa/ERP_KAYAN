-- The dairy farm add-on's own tables («مزرعة الحلاب»).
--
-- The farm's record lives here and nowhere else: the herd and each animal's
-- life, the milking shifts, the ration and what it cost, the vaccinations and
-- the milk withdrawal after a treatment, the breeding and the calf it brings,
-- the milk that reaches the plant, what was made from it, and what each outlet
-- sold.
--
-- Nothing here touches the program's books or its stock directly. Everything
-- that must reach the store or the customer goes through the frame's own doors
-- (a stock movement at the program's valuation, and a real sales invoice), so
-- the milk, the feed and the products appear in inventory, on the item card and
-- in the trial balance exactly like any other goods.
--
-- Company separation is structural, the same way the agriculture and
-- maintenance add-ons do it: each table lives as `<name>_all` with a required
-- `company_id`, and the add-on queries a view of the same name that filters on
-- the company in the session (`kayan.company_id`, set by the frame from the
-- signed-in person). Neither company can see the other's animals, litres,
-- costs or numbers, whatever a statement forgets to ask for.

-- One row per company and counter, so document numbers restart for each
-- company instead of continuing another company's series.
CREATE TABLE IF NOT EXISTS number_series_all (
  company_id uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  name       text NOT NULL,
  last_value bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (company_id, name)
);

-- ---------------------------------------------------------------------------
-- The herd
-- ---------------------------------------------------------------------------

-- One row per animal. The tag is the farm's own number, and it is what every
-- other screen names the animal by, because that is what is written on the ear
-- and on the stall.
--
-- The status is the animal's place in the herd's cycle, not a free label:
-- CALF (عجل), HEIFER (عشار لم تلد), PREGNANT (عشار), MILKING (حلّابة), DRY
-- (جافة), BULL (فحل), SOLD (مبيع), DEAD (نافق). Milking, feed allocation and
-- the withdrawal report all read it.
CREATE TABLE IF NOT EXISTS animals_all (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  tag         text NOT NULL,
  name_ar     text,
  breed       text,
  sex         text NOT NULL DEFAULT 'F' CHECK (sex IN ('F', 'M')),
  birth_date  date,
  dam_tag     text,
  sire        text,
  status      text NOT NULL DEFAULT 'CALF'
              CHECK (status IN ('CALF', 'HEIFER', 'PREGNANT', 'MILKING', 'DRY', 'BULL', 'SOLD', 'DEAD')),
  weight_kg   numeric(10, 2) CHECK (weight_kg IS NULL OR weight_kg > 0),
  entry_date  date NOT NULL DEFAULT CURRENT_DATE,
  exit_date   date,
  exit_reason text,
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  UNIQUE (company_id, tag)
);

-- Every move an animal made: a status change, a weighing, a sale, a death.
-- The animal's own row keeps its current status; this keeps the history, which
-- is what makes "why did this cow stop producing" answerable.
CREATE TABLE IF NOT EXISTS animal_events_all (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  animal_id   uuid NOT NULL REFERENCES animals_all (id) ON DELETE CASCADE,
  animal_tag  text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('STATUS', 'WEIGHT', 'DEATH', 'SALE', 'NOTE')),
  from_status text,
  to_status   text,
  weight_kg   numeric(10, 2),
  event_date  date NOT NULL,
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid
);

-- ---------------------------------------------------------------------------
-- Milking
-- ---------------------------------------------------------------------------

-- One row per animal per shift. Morning and evening are separate rows because
-- they are separate milkings with their own litres and their own quality.
--
-- A rejected litre (mastitis, blood, or milk under antibiotic withdrawal) is
-- recorded on the same row rather than as a separate animal: the shift still
-- happened, and the report has to say how much of it was thrown away and why.
-- A row saved again for the same animal, day and shift corrects the first one
-- instead of adding a second milking that never happened.
CREATE TABLE IF NOT EXISTS milkings_all (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  animal_id      uuid NOT NULL REFERENCES animals_all (id) ON DELETE CASCADE,
  animal_tag     text NOT NULL,
  milk_date      date NOT NULL,
  shift          text NOT NULL CHECK (shift IN ('AM', 'PM')),
  quantity_l     numeric(12, 3) NOT NULL DEFAULT 0 CHECK (quantity_l >= 0),
  rejected_l     numeric(12, 3) NOT NULL DEFAULT 0 CHECK (rejected_l >= 0),
  reject_reason  text,
  fat_pct        numeric(5, 2) CHECK (fat_pct IS NULL OR (fat_pct > 0 AND fat_pct < 20)),
  protein_pct    numeric(5, 2) CHECK (protein_pct IS NULL OR (protein_pct > 0 AND protein_pct < 20)),
  antibiotic     boolean NOT NULL DEFAULT false,
  milked_by      text,
  notes          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  UNIQUE (company_id, animal_id, milk_date, shift)
);

-- ---------------------------------------------------------------------------
-- Feeding
-- ---------------------------------------------------------------------------

-- A ration: what the herd (or one group of it) eats in a day. Its lines are
-- per head per day, so the same ration can be issued to 40 heads or to one.
CREATE TABLE IF NOT EXISTS rations_all (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  name_ar    text NOT NULL,
  notes      text,
  is_active  boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  UNIQUE (company_id, name_ar)
);

-- One component of a ration, named by the program's own item so that issuing
-- it moves real stock and carries the program's own cost.
CREATE TABLE IF NOT EXISTS ration_lines_all (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  ration_id    uuid NOT NULL REFERENCES rations_all (id) ON DELETE CASCADE,
  item_id      uuid NOT NULL,
  item_code    text,
  item_name    text NOT NULL,
  qty_per_head numeric(12, 4) NOT NULL CHECK (qty_per_head > 0),
  unit         text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  UNIQUE (company_id, ration_id, item_id)
);

-- One feed issue: a ration consumed on a date by a number of heads, or by one
-- named animal. The value comes back from the program's own stock movement, so
-- the cost the reports use is the cost the books carry - not a price typed in.
CREATE TABLE IF NOT EXISTS feed_issues_all (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  number            text NOT NULL,
  ration_id         uuid NOT NULL REFERENCES rations_all (id),
  ration_name       text NOT NULL,
  animal_id         uuid REFERENCES animals_all (id),
  animal_tag        text,
  heads             integer NOT NULL DEFAULT 1 CHECK (heads > 0),
  issue_date        date NOT NULL,
  warehouse         text,
  stock_document_id uuid,
  stock_document    text,
  total_cost        numeric(19, 4) NOT NULL DEFAULT 0,
  notes             text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  UNIQUE (company_id, number)
);

CREATE TABLE IF NOT EXISTS feed_issue_lines_all (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  issue_id    uuid NOT NULL REFERENCES feed_issues_all (id) ON DELETE CASCADE,
  item_id     uuid NOT NULL,
  item_code   text,
  item_name   text NOT NULL,
  qty         numeric(14, 4) NOT NULL CHECK (qty > 0),
  unit_cost   numeric(19, 4) NOT NULL DEFAULT 0,
  total_cost  numeric(19, 4) NOT NULL DEFAULT 0
);

-- ---------------------------------------------------------------------------
-- Health
-- ---------------------------------------------------------------------------

-- A vaccination, a treatment, a check-up, or a death.
--
-- `withdrawal_until` is the date the milk may go back into the tank. Until
-- then the animal's milk is refused for the plant, which is why the milking
-- screen asks about it and the reception refuses milk from an animal still
-- under withdrawal.
CREATE TABLE IF NOT EXISTS health_events_all (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  animal_id         uuid NOT NULL REFERENCES animals_all (id) ON DELETE CASCADE,
  animal_tag        text NOT NULL,
  kind              text NOT NULL CHECK (kind IN ('VACCINATION', 'TREATMENT', 'CHECKUP', 'DEATH')),
  event_date        date NOT NULL,
  product           text,
  item_id           uuid,
  item_name         text,
  dose              text,
  withdrawal_days   integer NOT NULL DEFAULT 0 CHECK (withdrawal_days >= 0),
  withdrawal_until  date,
  next_due_date     date,
  vet               text,
  stock_cost        numeric(19, 4) NOT NULL DEFAULT 0,
  other_cost        numeric(19, 4) NOT NULL DEFAULT 0,
  stock_document_id uuid,
  stock_document    text,
  notes             text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid
);

-- ---------------------------------------------------------------------------
-- Breeding
-- ---------------------------------------------------------------------------

-- One service, its pregnancy check and the calving that follows. The expected
-- calving date is the service date plus the gestation length the farm uses
-- (283 days by default), stored rather than computed on the fly so a farm that
-- uses a different figure keeps its own dates.
CREATE TABLE IF NOT EXISTS breedings_all (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id            uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  animal_id             uuid NOT NULL REFERENCES animals_all (id) ON DELETE CASCADE,
  animal_tag            text NOT NULL,
  method                text NOT NULL DEFAULT 'AI' CHECK (method IN ('AI', 'NATURAL')),
  service_date          date NOT NULL,
  bull                  text,
  technician            text,
  pregnancy_check_date  date,
  pregnancy_status      text NOT NULL DEFAULT 'PENDING' CHECK (pregnancy_status IN ('PENDING', 'PREGNANT', 'EMPTY')),
  expected_calving      date,
  calving_date          date,
  calf_tag              text,
  calf_sex              text CHECK (calf_sex IS NULL OR calf_sex IN ('F', 'M')),
  calf_id               uuid,
  notes                 text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid
);

-- ---------------------------------------------------------------------------
-- What the farm spends that is not stock
-- ---------------------------------------------------------------------------

-- Labour, utilities, the vet's visit, transport, anything the farm pays for in
-- money rather than in goods off the shelf. Kept as a management figure for the
-- cost per litre; the books carry the same money through the program's own
-- vouchers, so this table never posts an entry.
CREATE TABLE IF NOT EXISTS overhead_costs_all (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  kind         text NOT NULL CHECK (kind IN ('LABOR', 'UTILITIES', 'VET', 'TRANSPORT', 'OTHER')),
  description  text,
  amount       numeric(19, 4) NOT NULL CHECK (amount > 0),
  period_from  date NOT NULL,
  period_to    date NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  CHECK (period_to >= period_from)
);

-- ---------------------------------------------------------------------------
-- Milk from the farm to the plant
-- ---------------------------------------------------------------------------

-- What left the farm and what the plant actually received. The difference is
-- recorded with its reason, because a dairy that cannot explain the litres lost
-- between the parlour and the tank cannot cost a litre honestly.
--
-- Two costs are kept. `unit_cost_stock` is what the books already carry per
-- litre (feed and medicine that moved through the store), so the value that
-- enters the plant's store ties to the ledger. `unit_cost_full` adds the
-- overhead the farm recorded, which is the number the owner prices against.
CREATE TABLE IF NOT EXISTS receptions_all (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  number               text NOT NULL,
  reception_date       date NOT NULL,
  shift                text CHECK (shift IS NULL OR shift IN ('AM', 'PM', 'DAY')),
  quantity_sent_l      numeric(12, 3) NOT NULL CHECK (quantity_sent_l > 0),
  quantity_received_l  numeric(12, 3) NOT NULL CHECK (quantity_received_l >= 0),
  difference_l         numeric(12, 3) NOT NULL DEFAULT 0,
  difference_reason    text,
  unit_cost_stock      numeric(19, 4) NOT NULL DEFAULT 0,
  unit_cost_full       numeric(19, 4) NOT NULL DEFAULT 0,
  total_cost           numeric(19, 4) NOT NULL DEFAULT 0,
  item_id              uuid NOT NULL,
  item_code            text,
  item_name            text NOT NULL,
  warehouse            text,
  stock_document_id    uuid,
  stock_document       text,
  notes                text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid,
  UNIQUE (company_id, number)
);

-- ---------------------------------------------------------------------------
-- Manufacturing: milk into cheese, yoghurt, packed milk
-- ---------------------------------------------------------------------------

-- One production run: what went in (milk and whatever else came off the shelf),
-- what came out, and what was lost. The finished product enters the store at
-- the cost of what made it, divided over the good quantity only - the rule the
-- owner set for manufacturing: waste is carried in the unit cost, not hidden in
-- an expense account.
CREATE TABLE IF NOT EXISTS productions_all (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  number             text NOT NULL,
  production_date    date NOT NULL,
  product_item_id    uuid NOT NULL,
  product_code       text,
  product_name       text NOT NULL,
  quantity           numeric(18, 4) NOT NULL CHECK (quantity > 0),
  waste_qty          numeric(18, 4) NOT NULL DEFAULT 0 CHECK (waste_qty >= 0),
  milk_l             numeric(18, 4) NOT NULL DEFAULT 0 CHECK (milk_l >= 0),
  other_cost         numeric(19, 4) NOT NULL DEFAULT 0 CHECK (other_cost >= 0),
  material_cost      numeric(19, 4) NOT NULL DEFAULT 0,
  total_cost         numeric(19, 4) NOT NULL DEFAULT 0,
  unit_cost          numeric(19, 4) NOT NULL DEFAULT 0,
  out_document_id    uuid,
  out_document       text,
  in_document_id     uuid,
  in_document        text,
  waste_document_id  uuid,
  waste_document     text,
  notes              text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  UNIQUE (company_id, number)
);

CREATE TABLE IF NOT EXISTS production_inputs_all (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  production_id uuid NOT NULL REFERENCES productions_all (id) ON DELETE CASCADE,
  source        text NOT NULL CHECK (source IN ('MILK', 'STORE')),
  item_id       uuid NOT NULL,
  item_code     text,
  item_name     text NOT NULL,
  qty           numeric(18, 4) NOT NULL CHECK (qty > 0),
  unit_cost     numeric(19, 4) NOT NULL DEFAULT 0,
  total_cost    numeric(19, 4) NOT NULL DEFAULT 0
);

-- ---------------------------------------------------------------------------
-- Outlets
-- ---------------------------------------------------------------------------

-- A shop the products go to. It is a real customer in the program, so the sale
-- raises a real invoice with the customer's balance, tax and printed paper, and
-- a real warehouse, so the outlet's stock is its own.
CREATE TABLE IF NOT EXISTS outlets_all (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  name_ar       text NOT NULL,
  customer_id   uuid NOT NULL,
  customer_name text NOT NULL,
  warehouse     text NOT NULL,
  is_active     boolean NOT NULL DEFAULT true,
  notes         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  UNIQUE (company_id, name_ar)
);

-- Product moved from the plant to an outlet: out of the plant's store and into
-- the outlet's, at the cost it was made at, so the outlet's profit is measured
-- against the real cost and not against a list price.
CREATE TABLE IF NOT EXISTS outlet_transfers_all (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  number            text NOT NULL,
  transfer_date     date NOT NULL,
  outlet_id         uuid NOT NULL REFERENCES outlets_all (id),
  outlet_name       text NOT NULL,
  item_id           uuid NOT NULL,
  item_code         text,
  item_name         text NOT NULL,
  quantity          numeric(18, 4) NOT NULL CHECK (quantity > 0),
  unit_cost         numeric(19, 4) NOT NULL DEFAULT 0,
  total_cost        numeric(19, 4) NOT NULL DEFAULT 0,
  out_document_id   uuid,
  out_document      text,
  in_document_id    uuid,
  in_document       text,
  notes             text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  UNIQUE (company_id, number)
);

-- What an outlet sold, and the program's own invoice that carries it. The cost
-- is the cost of the goods the outlet held, so profit per outlet is revenue
-- minus what the goods actually cost - the figure the owner asked for.
CREATE TABLE IF NOT EXISTS outlet_sales_all (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL DEFAULT current_setting('kayan.company_id')::uuid,
  number         text NOT NULL,
  sale_date      date NOT NULL,
  outlet_id      uuid NOT NULL REFERENCES outlets_all (id),
  outlet_name    text NOT NULL,
  item_id        uuid NOT NULL,
  item_code      text,
  item_name      text NOT NULL,
  quantity       numeric(18, 4) NOT NULL CHECK (quantity > 0),
  unit_price     numeric(19, 4) NOT NULL CHECK (unit_price >= 0),
  total_amount   numeric(19, 4) NOT NULL DEFAULT 0,
  cost_amount    numeric(19, 4) NOT NULL DEFAULT 0,
  invoice_id     uuid,
  invoice_number text,
  invoice_status text,
  notes          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  UNIQUE (company_id, number)
);

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------

-- What the add-on needs to know that only the farm can say: which item is raw
-- milk, which warehouse is the plant, which cost basis to carry a litre into
-- the plant at, and which month the reports show by default (the screens have
-- no date picker of their own, so the month lives here where the farm can set
-- it).
CREATE TABLE IF NOT EXISTS settings_all (
  company_id          uuid PRIMARY KEY DEFAULT current_setting('kayan.company_id')::uuid,
  raw_milk_item_id    uuid,
  raw_milk_item_name  text,
  plant_warehouse     text,
  cost_basis          text NOT NULL DEFAULT 'STOCK' CHECK (cost_basis IN ('STOCK', 'FULL')),
  milk_price          numeric(19, 4) NOT NULL DEFAULT 0,
  gestation_days      integer NOT NULL DEFAULT 283 CHECK (gestation_days BETWEEN 250 AND 320),
  report_month        text,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  updated_by          uuid
);

-- ---------------------------------------------------------------------------
-- Indexes
-- ---------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS animals_all_company_idx ON animals_all (company_id, status);
CREATE INDEX IF NOT EXISTS animal_events_all_animal_idx ON animal_events_all (animal_id, event_date);
CREATE INDEX IF NOT EXISTS milkings_all_company_date_idx ON milkings_all (company_id, milk_date);
CREATE INDEX IF NOT EXISTS milkings_all_animal_idx ON milkings_all (animal_id, milk_date);
CREATE INDEX IF NOT EXISTS ration_lines_all_ration_idx ON ration_lines_all (ration_id);
CREATE INDEX IF NOT EXISTS feed_issues_all_company_date_idx ON feed_issues_all (company_id, issue_date);
CREATE INDEX IF NOT EXISTS feed_issue_lines_all_issue_idx ON feed_issue_lines_all (issue_id);
CREATE INDEX IF NOT EXISTS health_events_all_animal_idx ON health_events_all (animal_id, event_date);
CREATE INDEX IF NOT EXISTS health_events_all_company_date_idx ON health_events_all (company_id, event_date);
CREATE INDEX IF NOT EXISTS breedings_all_animal_idx ON breedings_all (animal_id, service_date);
CREATE INDEX IF NOT EXISTS overhead_costs_all_company_idx ON overhead_costs_all (company_id, period_from);
CREATE INDEX IF NOT EXISTS receptions_all_company_date_idx ON receptions_all (company_id, reception_date);
CREATE INDEX IF NOT EXISTS productions_all_company_date_idx ON productions_all (company_id, production_date);
CREATE INDEX IF NOT EXISTS production_inputs_all_production_idx ON production_inputs_all (production_id);
CREATE INDEX IF NOT EXISTS outlet_transfers_all_outlet_idx ON outlet_transfers_all (outlet_id, transfer_date);
CREATE INDEX IF NOT EXISTS outlet_sales_all_outlet_idx ON outlet_sales_all (outlet_id, sale_date);

-- ---------------------------------------------------------------------------
-- What the add-on queries: the same names, filtered to the company in the
-- session. A later migration that adds a column must re-create the affected
-- view (copy the pattern below).
-- ---------------------------------------------------------------------------

CREATE VIEW number_series AS
  SELECT * FROM number_series_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW animals AS
  SELECT * FROM animals_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW animal_events AS
  SELECT * FROM animal_events_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW milkings AS
  SELECT * FROM milkings_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW rations AS
  SELECT * FROM rations_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW ration_lines AS
  SELECT * FROM ration_lines_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW feed_issues AS
  SELECT * FROM feed_issues_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW feed_issue_lines AS
  SELECT * FROM feed_issue_lines_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW health_events AS
  SELECT * FROM health_events_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW breedings AS
  SELECT * FROM breedings_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW overhead_costs AS
  SELECT * FROM overhead_costs_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW receptions AS
  SELECT * FROM receptions_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW productions AS
  SELECT * FROM productions_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW production_inputs AS
  SELECT * FROM production_inputs_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW outlets AS
  SELECT * FROM outlets_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW outlet_transfers AS
  SELECT * FROM outlet_transfers_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW outlet_sales AS
  SELECT * FROM outlet_sales_all WHERE company_id = current_setting('kayan.company_id')::uuid;
CREATE VIEW settings AS
  SELECT * FROM settings_all WHERE company_id = current_setting('kayan.company_id')::uuid;
