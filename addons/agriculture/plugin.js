'use strict';

/**
 * The agriculture add-on.
 *
 * Three things, in the order a farm works: a piece of land, a crop cycle on
 * that land, and what the cycle cost until it was harvested. The harvest goes
 * into the store through the program's own stock door, so the crop appears in
 * inventory, on the item card and in every stock report exactly like any other
 * goods.
 *
 * What the add-on does not do is write accounting entries. The cycle's cost is
 * the farm's own record of what it spent; the program's stock document values
 * the crop by the program's own rules. An add-on that invented an entry to
 * capitalize a harvest would be guessing which expense account the farm paid
 * from, and a guess in the books is worse than a gap.
 *
 * Every table carries the company it belongs to, and every statement filters on
 * it: two companies on one installation share this schema and must never see
 * each other's land, cycles or numbers.
 */

const LAND_LIST_SQL = `
  SELECT l.name_ar AS "nameAr",
         l.area::text AS "area",
         l.area_unit AS "areaUnit",
         COALESCE(l.notes, '') AS notes,
         (SELECT COUNT(*)::int FROM cycles c
           WHERE c.company_id = l.company_id AND c.land_id = l.id) AS "cyclesCount"
    FROM lands l
   WHERE l.company_id = $1::uuid
   ORDER BY l.name_ar`;

const CYCLE_LIST_SQL = `
  SELECT c.number,
         c.land_name AS "landName",
         COALESCE(c.planted_area::text, '') AS "plantedArea",
         COALESCE(c.planted_area_unit, '') AS "plantedAreaUnit",
         c.crop_name AS "cropName",
         c.planted_on::text AS "plantedOn",
         c.expected_harvest_on::text AS "expectedHarvestOn",
         c.status,
         c.total_cost::text AS "totalCost",
         c.harvested_qty::text AS "harvestedQty",
         c.unit_cost::text AS "unitCost"
    FROM cycles c
   WHERE c.company_id = $1::uuid
   ORDER BY c.planted_on DESC, c.number DESC`;

const LABOR_KIND_LIST_SQL = `
  SELECT k.name_ar AS "nameAr",
         k.sort_order::int AS "sortOrder",
         CASE WHEN k.is_active THEN 'مفعّل' ELSE 'موقوف' END AS "isActiveLabel"
    FROM labor_kinds k
   WHERE k.company_id = $1::uuid
   ORDER BY k.sort_order, k.name_ar`;

/** Labour by type, under the one labour line the cost report already shows. */
const LABOR_REPORT_SQL = `
  SELECT c.number AS "cycleNumber",
         c.land_name AS "landName",
         c.crop_name AS "cropName",
         COALESCE(e.labor_kind, 'بدون نوع') AS "laborKind",
         SUM(e.amount)::numeric(19, 4)::text AS amount
    FROM cycle_expenses e
    JOIN cycles c ON c.id = e.cycle_id AND c.company_id = e.company_id
   WHERE e.company_id = $1::uuid AND e.kind = 'LABOR'
   GROUP BY c.number, c.land_name, c.crop_name, COALESCE(e.labor_kind, 'بدون نوع')
   ORDER BY c.number, COALESCE(e.labor_kind, 'بدون نوع')`;

const EXPENSE_LIST_SQL = `
  SELECT c.number AS "cycleNumber",
         e.expense_date::text AS "expenseDate",
         e.kind,
         CASE e.kind
           WHEN 'LABOR' THEN 'عمالة'
           WHEN 'EQUIPMENT' THEN 'معدات'
           WHEN 'WATER' THEN 'مياه'
           WHEN 'SEEDS' THEN 'تقاوي'
           WHEN 'FERTILIZER' THEN 'أسمدة ومبيدات'
           ELSE 'أخرى'
         END AS "kindLabel",
         COALESCE(e.labor_kind, '') AS "laborKind",
         COALESCE(e.description, '') AS description,
         e.amount::text AS amount
    FROM cycle_expenses e
    JOIN cycles c ON c.id = e.cycle_id AND c.company_id = e.company_id
   WHERE e.company_id = $1::uuid
   ORDER BY e.expense_date DESC, e.created_at DESC`;

const RENT_LIST_SQL = `
  SELECT r.land_name AS "landName",
         r.amount::text AS amount,
         r.period_from::text AS "periodFrom",
         r.period_to::text AS "periodTo",
         COALESCE(r.notes, '') AS notes,
         (SELECT COUNT(DISTINCT e.cycle_id)::int FROM cycle_expenses e
           WHERE e.rent_id = r.id) AS "cyclesCount",
         COALESCE((SELECT SUM(e.amount) FROM cycle_expenses e
                    WHERE e.rent_id = r.id), 0)::numeric(19, 4)::text AS "distributed"
    FROM land_rents r
   WHERE r.company_id = $1::uuid
   ORDER BY r.period_from DESC, r.land_name`;

const SUPPLY_LIST_SQL = `
  SELECT c.number AS "cycleNumber",
         s.item_code AS "itemCode",
         s.item_name AS "itemName",
         s.issued_qty::text AS "issuedQty",
         s.returned_qty::text AS "returnedQty",
         (GREATEST(s.issued_qty - s.returned_qty, 0) * s.cost_per_unit)::numeric(19, 4)::text AS cost,
         COALESCE(s.warehouse_name, '') AS "warehouseName"
    FROM cycle_supplies s
    JOIN cycles c ON c.id = s.cycle_id AND c.company_id = s.company_id
   WHERE s.company_id = $1::uuid
   ORDER BY s.created_at DESC, s.item_name`;

const HARVEST_LIST_SQL = `
  SELECT c.number AS "cycleNumber",
         h.harvest_date::text AS "harvestDate",
         h.item_name AS "cropName",
         h.quantity::text AS quantity,
         COALESCE(h.stock_document, '') AS "stockDocument",
         -- What this one instalment cost: the crew and the machine recorded with
         -- it, and nothing else - a harvest does not carry the season's expenses.
         COALESCE((SELECT SUM(e.amount) FROM cycle_expenses e
                    WHERE e.harvest_id = h.id AND e.kind = 'LABOR'), 0)::numeric(19, 4)::text AS "harvestLabor",
         COALESCE((SELECT SUM(e.amount) FROM cycle_expenses e
                    WHERE e.harvest_id = h.id AND e.kind = 'EQUIPMENT'), 0)::numeric(19, 4)::text AS "harvestEquipment",
         COALESCE((SELECT SUM(e.amount) FROM cycle_expenses e
                    WHERE e.harvest_id = h.id), 0)::numeric(19, 4)::text AS "instalmentCost",
         -- And where the cycle stands after it: the whole season's cost over the
         -- whole quantity, which is what a per-unit figure means on a field
         -- picked over several days.
         c.harvested_qty::text AS "cycleHarvestedQty",
         c.unit_cost::text AS "cycleUnitCost"
    FROM cycle_harvests h
    JOIN cycles c ON c.id = h.cycle_id AND c.company_id = h.company_id
   WHERE h.company_id = $1::uuid
   ORDER BY h.harvest_date DESC, h.created_at DESC`;

const CYCLE_REPORT_SQL = `
  SELECT c.number,
         c.land_name AS "landName",
         c.crop_name AS "cropName",
         c.status,
         COALESCE(SUM(e.amount) FILTER (WHERE e.kind = 'LABOR'), 0)::numeric(19, 4)::text AS "laborCost",
         COALESCE(SUM(e.amount) FILTER (WHERE e.kind = 'EQUIPMENT'), 0)::numeric(19, 4)::text AS "equipmentCost",
         COALESCE(SUM(e.amount) FILTER (WHERE e.kind = 'WATER'), 0)::numeric(19, 4)::text AS "waterCost",
         COALESCE(SUM(e.amount) FILTER (WHERE e.kind IN ('SEEDS', 'FERTILIZER')), 0)::numeric(19, 4)::text AS "inputsCost",
         COALESCE(SUM(e.amount) FILTER (WHERE e.kind = 'OTHER'), 0)::numeric(19, 4)::text AS "otherCost",
         c.total_cost::text AS "totalCost",
         c.supplies_cost::text AS "suppliesCost",
         c.harvested_qty::text AS "harvestedQty",
         c.unit_cost::text AS "unitCost",
         COALESCE(c.planted_area::text, '') AS "plantedArea",
         COALESCE(c.planted_area_unit, '') AS "plantedAreaUnit",
         c.planted_on::text AS "plantedOn"
    FROM cycles c
    LEFT JOIN cycle_expenses e
           ON e.cycle_id = c.id AND e.company_id = c.company_id
   WHERE c.company_id = $1::uuid
   -- Every selected column is grouped: the add-on reads a view, and PostgreSQL
   -- only infers "the other columns follow the primary key" for a real table.
   GROUP BY c.id, c.number, c.land_name, c.crop_name, c.status,
            c.total_cost, c.supplies_cost, c.harvested_qty, c.unit_cost, c.planted_on,
            c.planted_area, c.planted_area_unit
   ORDER BY c.planted_on DESC, c.number DESC`;

const SETTINGS_SQL = `
  SELECT harvest_at_cost AS "harvestAtCost",
         CASE WHEN harvest_at_cost THEN 'مفعّل' ELSE 'مقفول' END AS "harvestAtCostLabel",
         area_unit AS "areaUnit",
         COALESCE(default_warehouse, '') AS "defaultWarehouse",
         COALESCE(finished_warehouse, '') AS "finishedWarehouse",
         rent_method AS "rentMethod",
         CASE rent_method WHEN 'EQUAL' THEN 'بالتساوي على الدورات'
                          ELSE 'بالأيام والمساحة' END AS "rentMethodLabel",
         overhead_monthly::text AS "overheadMonthly",
         overhead_percent::text AS "overheadPercent",
         report_period AS "reportPeriod",
         CASE report_period WHEN 'MONTH' THEN 'الشهر الحالي'
                            WHEN 'SEASON' THEN 'الموسم الحالي'
                            ELSE 'كل الفترات' END AS "reportPeriodLabel",
         harvest_alert_days::int AS "harvestAlertDays",
         COALESCE(labor_account, '') AS "laborAccount",
         COALESCE(water_account, '') AS "waterAccount",
         COALESCE(equipment_account, '') AS "equipmentAccount",
         COALESCE(seeds_account, '') AS "seedsAccount",
         COALESCE(other_account, '') AS "otherAccount",
         COALESCE(cash_account, '') AS "cashAccount",
         COALESCE(accrual_account, '') AS "accrualAccount"
    FROM settings
   WHERE company_id = $1::uuid`;

/**
 * The account a posting needs, or a refusal that names it.
 *
 * A farm that never picked the account cannot post, and saying which box is
 * empty is the difference between a person fixing it in a minute and a person
 * giving up on the add-on.
 */
function accountFor(settings, key, labelAr, fail) {
  const code = text(settings && settings[key]);
  if (!code) {
    fail(
      `مفيش حساب «${labelAr}» في إعدادات الزراعة، فمفيش ترحيل. ` +
        `الإصلاح: افتح «إعدادات الزراعة» ← «حفظ إعدادات الزراعة» واختار حساب ${labelAr}، وبعدها أعد التسجيل.`,
    );
  }
  return code;
}

/**
 * One balanced entry: what the farm spent, and what paid for it.
 *
 * Two lines, equal and opposite, dated the day the farm says the money moved -
 * the company's own day, never the server's clock.
 */
async function postBalanced(core, { entryDate, description, debit, credit, amount }) {
  return core.postJournal({
    entryDate,
    description,
    lines: [
      { accountCode: debit, debit: fixed(amount, 4), description },
      { accountCode: credit, credit: fixed(amount, 4), description },
    ],
  });
}

/** The accounts each kind of expense is carried to, and what to call them. */
const KIND_ACCOUNT = {
  LABOR: { key: 'laborAccount', labelAr: 'العمالة' },
  WATER: { key: 'waterAccount', labelAr: 'المياه' },
  EQUIPMENT: { key: 'equipmentAccount', labelAr: 'المعدات' },
  SEEDS: { key: 'seedsAccount', labelAr: 'التقاوي والأسمدة' },
  FERTILIZER: { key: 'seedsAccount', labelAr: 'التقاوي والأسمدة' },
  OTHER: { key: 'otherAccount', labelAr: 'مصروفات أخرى' },
};

const ACCOUNT_CODE = /^\d{2,8}$/;

// Seeds and fertilizer are stock: they enter the warehouse on a purchase and
// leave it on «صرف مستلزمات للدورة» at the store's own cost, so the expense
// form no longer offers them - the same bag could otherwise be counted twice,
// once as a typed amount and once as an issue. The two names stay accepted
// here because a file written before that change carries them, and the reports
// still add them up; refusing them at the door would make an old record
// unreadable rather than making a new one right.
const KINDS = new Set(['LABOR', 'EQUIPMENT', 'WATER', 'SEEDS', 'FERTILIZER', 'OTHER']);

/**
 * The area units a farm may use, in square metres.
 *
 * The land keeps its own unit and so does the cycle, because a feddan and a
 * hectare are not the same number. Reports that put them side by side convert
 * here, once, and report per feddan - the unit the farm reads in.
 */
const AREA_IN_SQUARE_METRES = {
  'فدان': 4200.83,
  'قيراط': 175.035,
  'هكتار': 10000,
  'متر مربع': 1,
};
const SQUARE_METRES_PER_FEDDAN = 4200.83;

/**
 * The four labour types the expense form offers, in the order a season runs them.
 *
 * They are also the list a company starts with: the farm can add its own types
 * from «أنواع العمالة», and those appear in the list and in the reports. The
 * four stay valid whatever the farm does to the list, so an expense recorded
 * against one of them never becomes unwritable.
 */
const LABOR_KIND_CHOICES = ['زراعة', 'عزيق', 'حصاد', 'أخرى'];
const DEFAULT_LABOR_KINDS = LABOR_KIND_CHOICES;

/**
 * The account the farm pays from, and the box that holds it.
 *
 * The program's balance guard reads a box's own balance. An account with no box
 * bound to it is an account nothing guards: the farm can pay out of it until it
 * is deep in the red, and the books will say the money was there. So a payment
 * needs both - the account in the settings, and a box on that account.
 */
async function payingAccountFor(core, settings, labelAr, fail) {
  const code = accountFor(settings, 'cashAccount', labelAr, fail);
  const box = core && typeof core.findCashBox === 'function' ? await core.findCashBox(code) : null;
  if (!box) {
    fail(
      `حساب «${labelAr}» (${code}) مش مربوط بأي خزنة ولا بنك في البرنامج، ` +
        'والبرنامج بيحرس رصيد الخزنة مش رصيد الحساب، فمفيش حاجة تمنع الصرف من غير رصيد. ' +
        'الإصلاح: افتح «الخزائن» واعمل خزنة أو بنك على الحساب ده، وبعدها أعد التسجيل.',
    );
  }
  return code;
}

/**
 * The stores a screen may offer, by what the program says each store is for.
 *
 * `purpose` null means every store, which is what the transfer screen wants: a
 * transfer is the path between the two kinds. The rows carry `id` as the code
 * because that is what every screen stores - a warehouse is named by its code in
 * the add-on's own tables.
 */
async function warehouseChoices(db, companyId, purpose) {
  const rows = await db.rows(
    `SELECT code AS id,
            COALESCE(NULLIF("nameAr", ''), code) || ' (' || code || ')' AS "nameAr",
            code
       FROM public.warehouses
      WHERE "companyId" = $1::uuid AND "isActive" = true AND "deletedAt" IS NULL
      ORDER BY code`,
    [companyId],
  );
  if (!purpose) return rows;
  const marked = await db.rows(
    `SELECT code
       FROM public.warehouses
      WHERE "companyId" = $1::uuid AND "isActive" = true AND "deletedAt" IS NULL
        AND purpose::text = $2`,
    [companyId, purpose],
  );
  if (marked.length === 0) return rows;
  const wanted = new Set(marked.map((row) => row.code));
  return rows.filter((row) => wanted.has(row.id));
}

function text(value) {
  return value === null || value === undefined ? '' : String(value).trim();
}

function positive(value) {
  const raw = text(value);
  const parsed = Number(raw);
  if (!raw || !Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

function fixed(value, decimals) {
  return Number(value).toFixed(decimals);
}

/** A planted area in feddans, so a qirat and a hectare can be compared. */
function inFeddans(area, unit) {
  const factor = AREA_IN_SQUARE_METRES[text(unit)] ?? null;
  const value = Number(area);
  if (!factor || !Number.isFinite(value) || value <= 0) return null;
  return (value * factor) / SQUARE_METRES_PER_FEDDAN;
}

/** The same area in the unit the farm reports in: a feddan or a hectare. */
function inReportUnit(area, unit, reportUnit) {
  const feddans = inFeddans(area, unit);
  if (feddans === null) return null;
  return text(reportUnit) === 'هكتار' ? (feddans * SQUARE_METRES_PER_FEDDAN) / 10_000 : feddans;
}

/** How many days a date range covers, both ends counted. */
function daysBetween(from, to) {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
}

/** The month a monthly entry belongs to, from the request or this month. */
function monthOf(value, fail) {
  const raw = text(value);
  const month = raw || new Date().toISOString().slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) {
    fail('شهر المصاريف العامة لازم يكون بالشكل سنة-شهر، مثال 2026-12.');
  }
  const monthNumber = Number(month.slice(5, 7));
  if (monthNumber < 1 || monthNumber > 12) {
    fail('شهر المصاريف العامة لازم يكون من 01 إلى 12.');
  }
  return month;
}

/** The last day of that month: the day a month's own expense is dated. */
function lastDayOf(month) {
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5, 7));
  return new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
}

function dateOrToday(value) {
  const raw = text(value);
  if (!raw) return new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  return raw;
}

module.exports = {
  activate(context) {
    const logger = context.logger;

    function companyOf(companyId) {
      const id = text(companyId);
      if (!id) {
        throw new Error('الإضافة استُدعيت من غير شركة في الجلسة، فمش ممكن تحدد بيانات مين تقرا أو تكتب.');
      }
      return id;
    }

    async function nextNumber(db, companyId, series) {
      const rows = await db.rows(
        `INSERT INTO number_series (company_id, name, last_value)
              VALUES ($1::uuid, $2, 1)
         ON CONFLICT (company_id, name)
              DO UPDATE SET last_value = number_series.last_value + 1
          RETURNING last_value::int AS value`,
        [companyId, series],
      );
      return Number(rows[0].value);
    }

    /**
     * The company's labour types, seeded with the default five the first time it
     * asks. A farm that never opens the screen still gets the list it needs to
     * record a labour expense.
     */
    async function ensureLaborKinds(db, companyId) {
      // Every built-in type the company does not have yet is added; one the farm
      // switched off stays off, and one it renamed keeps its own name.
      for (let index = 0; index < DEFAULT_LABOR_KINDS.length; index += 1) {
        await db.rows(
          `INSERT INTO labor_kinds (company_id, name_ar, sort_order)
                VALUES ($1::uuid, $2, $3)
           ON CONFLICT (company_id, name_ar) DO NOTHING`,
          [companyId, DEFAULT_LABOR_KINDS[index], (index + 1) * 10],
        );
      }
    }

    /** The names a labour expense may be given, in the farm's own order. */
    async function activeLaborKinds(db, companyId) {
      const rows = await db.rows(
        'SELECT name_ar AS "nameAr" FROM labor_kinds WHERE company_id = $1::uuid AND is_active ORDER BY sort_order, name_ar',
        [companyId],
      );
      return rows.map((row) => row.nameAr);
    }

    /** The cycle's cost figures as they stand now, read back after a change. */
    async function cycleCosts(db, companyId, cycleId) {
      const rows = await db.rows(
        `SELECT c.number,
                c.total_cost::text AS "totalCost",
                c.supplies_cost::text AS "suppliesCost",
                c.harvested_qty::text AS "harvestedQty",
                c.unit_cost::text AS "unitCost"
           FROM cycles c
          WHERE c.company_id = $1::uuid AND c.id = $2::uuid`,
        [companyId, cycleId],
      );
      return rows[0];
    }

    /**
     * Spreads one rent over the cycles that used its period.
     *
     * A cycle takes the part of the rent the days it overlapped the period
     * account for, and within that the part of the land it planted. The lines it
     * writes replace the ones this rent wrote before, so recalculating after a
     * cycle is added never doubles a pound.
     */
    async function distributeRent(db, companyId, rent, method = 'AREA_DAYS') {
      await db.run('DELETE FROM cycle_expenses WHERE company_id = $1::uuid AND rent_id = $2::uuid', [
        companyId,
        rent.id,
      ]);
      const land = await db.rows(
        `SELECT area::text AS area, area_unit AS "areaUnit" FROM lands
          WHERE company_id = $1::uuid AND id = $2::uuid`,
        [companyId, rent.land_id],
      );
      const landFeddans = land.length > 0 ? inFeddans(land[0].area, land[0].areaUnit) : null;
      if (!landFeddans) return 0;

      const periodDays = Math.max(
        1,
        Math.round((Date.parse(rent.period_to) - Date.parse(rent.period_from)) / 86_400_000) + 1,
      );
      const cycles = await db.rows(
        `SELECT c.id, c.number, c.planted_on::text AS "plantedOn",
                COALESCE(c.expected_harvest_on::text, $3) AS "endsOn",
                COALESCE(c.planted_area::text, $4) AS "plantedArea",
                COALESCE(c.planted_area_unit, $5) AS "plantedAreaUnit"
           FROM cycles c
          WHERE c.company_id = $1::uuid AND c.land_id = $2::uuid`,
        [companyId, rent.land_id, rent.period_to, land[0].area, land[0].areaUnit],
      );

      // Which cycles the period covers at all - the equal split needs that count
      // before it can divide anything.
      const covering = cycles.filter((cycle) => {
        const startsOn = cycle.plantedOn > rent.period_from ? cycle.plantedOn : rent.period_from;
        const endsOn = cycle.endsOn < rent.period_to ? cycle.endsOn : rent.period_to;
        return daysBetween(startsOn, endsOn) > 0;
      });
      const equalShare = method === 'EQUAL' && covering.length > 0 ? Number(rent.amount) / covering.length : null;

      let written = 0;
      for (const cycle of covering) {
        const startsOn = cycle.plantedOn > rent.period_from ? cycle.plantedOn : rent.period_from;
        const endsOn = cycle.endsOn < rent.period_to ? cycle.endsOn : rent.period_to;
        const overlapDays = daysBetween(startsOn, endsOn);
        const cycleFeddans = inFeddans(cycle.plantedArea, cycle.plantedAreaUnit) ?? landFeddans;
        const share =
          equalShare ??
          Number(rent.amount) * (overlapDays / periodDays) * Math.min(cycleFeddans / landFeddans, 1);
        if (!(share > 0)) continue;
        await db.run(
          `INSERT INTO cycle_expenses (company_id, cycle_id, kind, description, amount, expense_date, rent_id,
                                       created_by)
                VALUES ($1::uuid, $2::uuid, 'OTHER', $3, $4::numeric, $5::date, $6::uuid, $7::uuid)`,
          [
            companyId,
            cycle.id,
            `إيجار الأرض ${rent.land_name} - الدورة ${cycle.number}`,
            fixed(share, 4),
            rent.period_from,
            rent.id,
            rent.created_by ?? null,
          ],
        );
        await refreshCycleCost(db, companyId, cycle.id);
        written += 1;
      }
      return written;
    }

    /**
     * Whether a planting date falls in the period the reports open on.
     *
     * `ALL` is every cycle, which is what the reports showed before this setting
     * existed. A month is the calendar month today is in, and a season is its
     * year - the same seasons the comparison report groups by.
     */
    function inReportPeriod(plantedOn, period) {
      if (!plantedOn || period === 'ALL') return true;
      const today = new Date().toISOString().slice(0, 10);
      if (period === 'MONTH') return plantedOn.slice(0, 7) === today.slice(0, 7);
      return plantedOn.slice(0, 4) === today.slice(0, 4);
    }

    async function cycleByNumber(db, companyId, number, fail) {
      const rows = await db.rows(
        'SELECT * FROM cycles WHERE company_id = $1::uuid AND number = $2',
        [companyId, number],
      );
      if (rows.length === 0) {
        fail(
          `مفيش دورة زراعية بالرقم «${number}» في الشركة الحالية. ` +
            'الإصلاح: راجع رقم الدورة من شاشة «الدورات الزراعية».',
        );
      }
      return rows[0];
    }

    /** The cycle's cost and its cost per harvested unit, from its own expenses. */
    async function refreshCycleCost(db, companyId, cycleId) {
      const rows = await db.rows(
        `UPDATE cycles c
            SET total_cost = COALESCE((SELECT SUM(e.amount) FROM cycle_expenses e
                                        WHERE e.cycle_id = c.id AND e.company_id = c.company_id), 0)
                             + c.supplies_cost,
                unit_cost = CASE
                              WHEN c.harvested_qty > 0 THEN
                                (COALESCE((SELECT SUM(e.amount) FROM cycle_expenses e
                                            WHERE e.cycle_id = c.id AND e.company_id = c.company_id), 0)
                                 + c.supplies_cost) / c.harvested_qty
                              ELSE 0
                            END
          WHERE c.company_id = $1::uuid AND c.id = $2::uuid
      RETURNING c.number, c.total_cost::text AS "totalCost",
                c.supplies_cost::text AS "suppliesCost",
                c.harvested_qty::text AS "harvestedQty", c.unit_cost::text AS "unitCost"`,
        [companyId, cycleId],
      );
      return rows[0];
    }

    return {
      routes: [
        // ------------------------------------------------------------------
        // Land
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'lands',
          permission: 'plugin.agriculture.lands.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(LAND_LIST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'POST',
          path: 'lands',
          permission: 'plugin.agriculture.lands.manage',
          handler: async ({ db, body, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const nameAr = text(body && body.nameAr);
            const area = positive(body && body.area);
            const areaUnit = text(body && body.areaUnit);
            const notes = text(body && body.notes);
            if (!nameAr) fail('اسم الأرض مطلوب.');
            if (area === null) fail('المساحة لازم تكون رقم أكبر من صفر.');
            if (!areaUnit) fail('اختر وحدة المساحة (فدان، قيراط، هكتار، أو متر مربع).');

            const existing = await db.rows(
              'SELECT 1 FROM lands WHERE company_id = $1::uuid AND lower(btrim(name_ar)) = lower(btrim($2))',
              [company, nameAr],
            );
            if (existing.length > 0) {
              fail(
                `فيه أرض بالاسم «${nameAr}» مسجلة بالفعل. ` +
                  'الإصلاح: استخدم اسماً مختلفاً، أو سجّل الدورة على الأرض الموجودة.',
              );
            }
            const rows = await db.rows(
              `INSERT INTO lands (company_id, name_ar, area, area_unit, notes, created_by)
                    VALUES ($1::uuid, $2, $3::numeric, $4, $5, $6::uuid)
                 RETURNING name_ar AS "nameAr", area::text AS area, area_unit AS "areaUnit"`,
              [company, nameAr, fixed(area, 4), areaUnit, notes || null, user?.userId ?? null],
            );
            logger.log(`land ${nameAr} created in company ${company}`);
            return { item: rows[0] };
          },
        },

        // ------------------------------------------------------------------
        // Crop cycles
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'cycles',
          permission: 'plugin.agriculture.cycles.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(CYCLE_LIST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'POST',
          path: 'cycles',
          permission: 'plugin.agriculture.cycles.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const landName = text(body && body.landName);
            const cropItemId = text(body && body.cropItemId);
            const plantedOn = dateOrToday(body && body.plantedOn);
            const expectedRaw = text(body && body.expectedHarvestOn);
            const expectedHarvestOn = expectedRaw ? dateOrToday(expectedRaw) : null;
            const notes = text(body && body.notes);
            if (!landName) fail('اسم الأرض مطلوب.');
            if (!cropItemId) fail('اختر محصول الدورة من قائمة الأصناف.');
            if (!plantedOn) fail('تاريخ الزراعة مطلوب بالشكل سنة-شهر-يوم، مثال 2026-12-13.');
            if (expectedRaw && expectedHarvestOn === null) fail('الحصاد المتوقع لازم يكون بالشكل سنة-شهر-يوم.');

            const lands = await db.rows(
              `SELECT id, name_ar AS "nameAr", area::text AS "area", area_unit AS "areaUnit" FROM lands
                WHERE company_id = $1::uuid AND lower(btrim(name_ar)) = lower(btrim($2))`,
              [company, landName],
            );
            if (lands.length === 0) {
              fail(
                `مفيش أرض بالاسم «${landName}». ` +
                  'الإصلاح: سجّل الأرض الأول من شاشة «أرض جديدة»، وبعدها ابدأ الدورة.',
              );
            }
            const crop = await core.findItem(cropItemId);
            if (!crop.isStockTracked) {
              fail(
                `المحصول «${crop.nameAr}» مش صنف مخزون، فالحصاد مش هيدخل المخزن. ` +
                  'الإصلاح: علّم صنف المحصول كصنف مخزون من شاشة الأصناف.',
              );
            }

            // The planted part of the land. Left empty it is the whole land, so a
            // farm that never splits a field keeps filling in nothing.
            const plantedAreaRaw = text(body && body.plantedArea);
            const plantedArea = plantedAreaRaw ? positive(plantedAreaRaw) : null;
            if (plantedAreaRaw && plantedArea === null) {
              fail(
                'المساحة المزروعة لازم تكون رقم أكبر من صفر. ' +
                  'الإصلاح: اكتب المساحة، أو سيبها فاضية والدورة تاخد مساحة الأرض كلها.',
              );
            }
            const plantedAreaUnitRaw = text(body && body.plantedAreaUnit);
            if (plantedAreaUnitRaw && !(plantedAreaUnitRaw in AREA_IN_SQUARE_METRES)) {
              fail('وحدة المساحة لازم تكون فدان أو قيراط أو هكتار أو متر مربع.');
            }
            const plantedAreaValue = plantedArea ?? Number(lands[0].area);
            const plantedAreaUnit = plantedAreaUnitRaw || lands[0].areaUnit;

            const seq = await nextNumber(db, company, 'cycle');
            const number = `AG-${String(seq).padStart(6, '0')}`;
            const rows = await db.rows(
              `INSERT INTO cycles (company_id, number, land_id, land_name, crop_item_id, crop_code, crop_name,
                                   planted_on, expected_harvest_on, notes, created_by,
                                   planted_area, planted_area_unit)
                    VALUES ($1::uuid, $2, $3::uuid, $4, $5::uuid, $6, $7, $8::date, $9::date, $10, $11::uuid,
                            $12::numeric, $13)
                 RETURNING number, land_name AS "landName", crop_name AS "cropName",
                           planted_on::text AS "plantedOn", status,
                           planted_area::text AS "plantedArea",
                           planted_area_unit AS "plantedAreaUnit"`,
              [
                company,
                number,
                lands[0].id,
                lands[0].nameAr,
                cropItemId,
                crop.code ?? '',
                crop.nameAr || crop.nameEn,
                plantedOn,
                expectedHarvestOn,
                notes || null,
                user?.userId ?? null,
                fixed(plantedAreaValue, 4),
                plantedAreaUnit,
              ],
            );
            logger.log(`cycle ${number} created in company ${company}`);
            return { item: rows[0] };
          },
        },

        // ------------------------------------------------------------------
        // What the cycle cost
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'cycles/expenses',
          permission: 'plugin.agriculture.cycles.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(EXPENSE_LIST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'POST',
          path: 'cycles/expenses',
          permission: 'plugin.agriculture.expenses.manage',
          handler: async ({ db, core, body, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const cycleNumber = text(body && body.cycleNumber);
            const kind = text(body && body.kind).toUpperCase();
            const description = text(body && body.description);
            const amount = positive(body && body.amount);
            const expenseDate = dateOrToday(body && body.expenseDate);
            if (!cycleNumber) fail('رقم الدورة مطلوب.');
            if (!KINDS.has(kind)) fail('اختر نوع المصروف (عمالة، معدات، مياه، أو أخرى). التقاوي والأسمدة بتتصرف من «صرف مستلزمات للدورة» من المخزن، مش كمصروف بمبلغ.');
            if (amount === null) fail('مبلغ المصروف لازم يكون رقم أكبر من صفر.');
            if (expenseDate === null) fail('تاريخ المصروف لازم يكون بالشكل سنة-شهر-يوم.');

            const cycle = await cycleByNumber(db, company, cycleNumber, fail);
            if (cycle.status === 'CANCELLED') {
              fail(`الدورة «${cycleNumber}» ملغاة، فمش ممكن يتسجل عليها مصروف.`);
            }

            // A labour expense says which kind of labour it paid for. The list is
            // the farm's own, so an unknown name is refused with the names that
            // are actually on it rather than accepted and misfiled.
            let laborKind = null;
            if (kind === 'LABOR') {
              await ensureLaborKinds(db, company);
              const names = await activeLaborKinds(db, company);
              const chosen = text(body && body.laborKind);
              if (!chosen) {
                fail(
                  'مصروف العمالة محتاج «نوع العمالة»: ' +
                    (names.length > 0 ? names.join('، ') : 'مفيش أنواع مسجلة') +
                    '. الإصلاح: اختار النوع، أو ضيف نوع جديد من شاشة «أنواع العمالة».',
                );
              }
              if (!names.includes(chosen) && !LABOR_KIND_CHOICES.includes(chosen)) {
                fail(
                  `مفيش نوع عمالة اسمه «${chosen}» في الشركة دي. ` +
                    'الإصلاح: اكتب النوع زي ما هو في شاشة «أنواع العمالة»، أو ضيفه من هناك الأول.' +
                    (names.length > 0 ? ` الأنواع المتاحة: ${names.join('، ')}.` : ''),
                );
              }
              laborKind = chosen;
            }

            // What the money bought, and what paid for it. Both are checked
            // before the line is written: a farm that never picked one learns
            // it now, with nothing recorded and nothing posted.
            const expenseSettings = (await db.rows(SETTINGS_SQL, [company]))[0] ?? null;
            const kindAccount = KIND_ACCOUNT[kind] ?? KIND_ACCOUNT.OTHER;
            const expenseAccount = accountFor(expenseSettings, kindAccount.key, kindAccount.labelAr, fail);
            const paidFrom = await payingAccountFor(core, expenseSettings, 'الدفع (النقدية أو البنك)', fail);

            const inserted = await db.rows(
              `INSERT INTO cycle_expenses (company_id, cycle_id, kind, labor_kind, description, amount, expense_date,
                                           created_by)
                    VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::numeric, $7::date, $8::uuid)
                 RETURNING id`,
              [
                company,
                cycle.id,
                kind,
                laborKind,
                description || null,
                fixed(amount, 4),
                expenseDate,
                user?.userId ?? null,
              ],
            );
            // The cost is real the day it was spent, not the day the crop is
            // sold: the expense account carries it and the cash box gives it up.
            let entry;
            try {
              entry = await postBalanced(core, {
                entryDate: expenseDate,
                description: `مصروف ${kindAccount.labelAr} - الدورة ${cycleNumber}`,
                debit: expenseAccount,
                credit: paidFrom,
                amount,
              });
            } catch (error) {
              // The line goes with the entry it could not post: a cost sitting
              // in the report with no journal behind it would be carried into
              // the crop's value at harvest against nothing.
              await db.run('DELETE FROM cycle_expenses WHERE company_id = $1::uuid AND id = $2::uuid', [
                company,
                inserted[0].id,
              ]);
              fail(
                `البرنامج رفض ترحيل قيد المصروف: ${error.message} ` +
                  'الإصلاح: راجع حساب المصروف وحساب الدفع في دليل الحسابات، وبعدها أعد تسجيل المصروف.',
              );
            }
            const totals = await refreshCycleCost(db, company, cycle.id);
            return {
              item: {
                cycleNumber,
                kind,
                laborKind: laborKind ?? '',
                amount: fixed(amount, 4),
                totalCost: totals.totalCost,
                unitCost: totals.unitCost,
                journalNumber: entry.number,
              },
            };
          },
        },

        // ------------------------------------------------------------------
        // Harvest: the crop reaches the store through the program's own door
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'cycles/harvests',
          permission: 'plugin.agriculture.cycles.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(HARVEST_LIST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'POST',
          path: 'cycles/harvests',
          permission: 'plugin.agriculture.harvests.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const cycleNumber = text(body && body.cycleNumber);
            const quantity = positive(body && body.quantity);
            const harvestDate = dateOrToday(body && body.harvestDate);
            if (!cycleNumber) fail('رقم الدورة مطلوب.');
            if (quantity === null) fail('الكمية المحصودة لازم تكون رقم أكبر من صفر.');
            if (harvestDate === null) fail('تاريخ الحصاد لازم يكون بالشكل سنة-شهر-يوم.');

            // What the harvest itself cost: the crew and the machine. Both are
            // optional and both are zero when left empty, so a farm that does not
            // split them out keeps working exactly as before.
            const harvestLaborRaw = text(body && body.harvestLabor);
            const harvestEquipmentRaw = text(body && body.harvestEquipment);
            const harvestLabor = harvestLaborRaw ? positive(harvestLaborRaw) : 0;
            const harvestEquipment = harvestEquipmentRaw ? positive(harvestEquipmentRaw) : 0;
            if (harvestLaborRaw && harvestLabor === null) {
              fail('عمالة الحصاد لازم تكون رقم أكبر من صفر، أو تسيبها فاضية.');
            }
            if (harvestEquipmentRaw && harvestEquipment === null) {
              fail('تكلفة معدة الحصاد لازم تكون رقم أكبر من صفر، أو تسيبها فاضية.');
            }

            const cycle = await cycleByNumber(db, company, cycleNumber, fail);
            if (cycle.status === 'CANCELLED') {
              fail(`الدورة «${cycleNumber}» ملغاة، فمش ممكن يتسجل عليها حصاد.`);
            }

            // The crew and the machine are paid the day they are recorded, like
            // every other expense of the cycle. Both accounts are named before a
            // line is written, so a farm that never picked one learns it now with
            // nothing recorded and nothing posted.
            const harvestSettings = (await db.rows(SETTINGS_SQL, [company]))[0] ?? null;

            // The same money recorded twice. A farm that already put this
            // harvest's labour on the cycle from «مصروف على الدورة» and then types
            // it again here would pay it twice and cost it twice, so the second
            // way is refused and the first one is named.
            if (harvestLabor > 0) {
              const already = await db.rows(
                `SELECT amount::text AS amount FROM cycle_expenses
                  WHERE company_id = $1::uuid AND cycle_id = $2::uuid AND harvest_id IS NULL
                    AND kind = 'LABOR' AND labor_kind = 'حصاد'
                    AND expense_date = $3::date AND amount = $4::numeric`,
                [company, cycle.id, harvestDate, fixed(harvestLabor, 4)],
              );
              if (already.length > 0) {
                fail(
                  `عمالة الحصاد (${fixed(harvestLabor, 4)}) مسجلة بالفعل على الدورة ${cycleNumber} كمصروف في نفس التاريخ. ` +
                    'الإصلاح: سيب خانة عمالة الحصاد فاضية لو سجلتها من «مصروف على الدورة»، أو امسح المصروف القديم الأول.',
                );
              }
            }
            if (harvestEquipment > 0) {
              const already = await db.rows(
                `SELECT amount::text AS amount FROM cycle_expenses
                  WHERE company_id = $1::uuid AND cycle_id = $2::uuid AND harvest_id IS NULL
                    AND kind = 'EQUIPMENT' AND expense_date = $3::date AND amount = $4::numeric`,
                [company, cycle.id, harvestDate, fixed(harvestEquipment, 4)],
              );
              if (already.length > 0) {
                fail(
                  `تكلفة معدة الحصاد (${fixed(harvestEquipment, 4)}) مسجلة بالفعل على الدورة ${cycleNumber} كمصروف في نفس التاريخ. ` +
                    'الإصلاح: سيب خانة معدة الحصاد فاضية لو سجلتها من «مصروف على الدورة»، أو امسح المصروف القديم الأول.',
                );
              }
            }

            // The same harvest saved again - the button pressed twice, or the
            // person came back and saved the same quantities - is the same
            // harvest, not a second one. Its own cost lines are removed and
            // written again in this same step, so nothing is counted twice.
            const prior = await db.rows(
              `SELECT id,
                      labor_payment_journal_id AS "laborJournal", labor_payment_amount::text AS "laborPaid",
                      equipment_payment_journal_id AS "equipmentJournal",
                      equipment_payment_amount::text AS "equipmentPaid"
                 FROM cycle_harvests
                WHERE company_id = $1::uuid AND cycle_id = $2::uuid
                  AND harvest_date = $3::date AND quantity = $4::numeric
                ORDER BY created_at
                LIMIT 1`,
              [company, cycle.id, harvestDate, fixed(quantity, 4)],
            );
            const repeated = prior.length > 0;
            const harvestId = repeated
              ? prior[0].id
              : (
                  await db.rows(
                    `INSERT INTO cycle_harvests (company_id, cycle_id, item_id, item_name, quantity, harvest_date,
                                                 created_by)
                          VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::numeric, $6::date, $7::uuid)
                       RETURNING id`,
                    [
                      company,
                      cycle.id,
                      cycle.crop_item_id,
                      cycle.crop_name,
                      fixed(quantity, 4),
                      harvestDate,
                      user?.userId ?? null,
                    ],
                  )
                )[0].id;

            // A harvest whose cost already went into stock cannot have its
            // figures changed underneath that entry: the crop would keep the old
            // value and the correction would be carried a second time. The same
            // figures saved again are fine - that is the button pressed twice.
            const carriedBefore =
              repeated && prior.length > 0
                ? (
                    await db.rows(
                      `SELECT count(*)::int AS n FROM cycle_expenses
                        WHERE company_id = $1::uuid AND harvest_id = $2::uuid AND capitalized`,
                      [company, harvestId],
                    )
                  )[0].n
                : 0;
            if (carriedBefore > 0) {
              const sameAsPaid =
                Number(prior[0].laborPaid ?? 0) === Number(fixed(harvestLabor, 4)) &&
                Number(prior[0].equipmentPaid ?? 0) === Number(fixed(harvestEquipment, 4));
              if (!sameAsPaid) {
                fail(
                  `تكلفة الحصاد ده اتحملت على المخزون بالفعل، فمش ممكن تتغير أرقامه. ` +
                    'الإصلاح: ارجع قيد تحميل التكلفة من شاشة القيود الأول، وبعدها أعد تسجيل الحصاد، ' +
                    'أو سجّل حصاد جديد بالفرق.',
                );
              }
            }

            // Delete the old lines of this harvest, then write the ones just
            // typed: the two halves of the same edit, in one operation.
            await db.run('DELETE FROM cycle_expenses WHERE company_id = $1::uuid AND harvest_id = $2::uuid', [
              company,
              harvestId,
            ]);
            if (harvestLabor > 0) {
              await db.run(
                `INSERT INTO cycle_expenses (company_id, cycle_id, kind, labor_kind, description, amount, expense_date,
                                             harvest_id, created_by)
                      VALUES ($1::uuid, $2::uuid, 'LABOR', 'حصاد', $3, $4::numeric, $5::date, $6::uuid, $7::uuid)`,
                [
                  company,
                  cycle.id,
                  `عمالة حصاد ${cycleNumber}`,
                  fixed(harvestLabor, 4),
                  harvestDate,
                  harvestId,
                  user?.userId ?? null,
                ],
              );
            }
            if (harvestEquipment > 0) {
              await db.run(
                `INSERT INTO cycle_expenses (company_id, cycle_id, kind, description, amount, expense_date,
                                             harvest_id, created_by)
                      VALUES ($1::uuid, $2::uuid, 'EQUIPMENT', $3, $4::numeric, $5::date, $6::uuid, $7::uuid)`,
                [
                  company,
                  cycle.id,
                  `معدة حصاد ${cycleNumber}`,
                  fixed(harvestEquipment, 4),
                  harvestDate,
                  harvestId,
                  user?.userId ?? null,
                ],
              );
            }

            // Paying for them: the labour (or the machine) account is debited and
            // the money leaves the account the farm pays from, on the day of the
            // harvest. The capitalisation below credits the same account, so what
            // went into the crop's value is a cost the farm actually paid.
            const paidBefore = repeated
              ? {
                  labor: { journal: prior[0].laborJournal ?? null, amount: Number(prior[0].laborPaid ?? 0) },
                  equipment: {
                    journal: prior[0].equipmentJournal ?? null,
                    amount: Number(prior[0].equipmentPaid ?? 0),
                  },
                }
              : { labor: { journal: null, amount: 0 }, equipment: { journal: null, amount: 0 } };
            let paid = {
              labor: { journal: paidBefore.labor.journal, amount: paidBefore.labor.amount },
              equipment: { journal: paidBefore.equipment.journal, amount: paidBefore.equipment.amount },
            };
            // An account is needed when something is paid now, and also when an
            // earlier save is being given back: the reversal names the same two
            // accounts the payment did.
            const harvestLaborAccount =
              harvestLabor > 0 || paid.labor.journal
                ? accountFor(harvestSettings, 'laborAccount', 'العمالة', fail)
                : null;
            const harvestEquipmentAccount =
              harvestEquipment > 0 || paid.equipment.journal
                ? accountFor(harvestSettings, 'equipmentAccount', 'المعدات', fail)
                : null;
            const harvestPaidFrom =
              harvestLabor > 0 || harvestEquipment > 0 || paid.labor.journal || paid.equipment.journal
                ? await payingAccountFor(core, harvestSettings, 'الدفع (النقدية أو البنك)', fail)
                : null;
            const postedPayments = [];
            const payFor = async (labelAr, account, journal, amountPaid, amountNow) => {
              // Same figure saved again is the same payment: nothing is posted.
              if (journal && amountPaid === amountNow) return { journal, amount: amountPaid };
              if (journal && amountPaid !== amountNow) {
                // What the earlier save paid goes back the way it came, and the
                // figure typed now is paid once.
                const reversal = await postBalanced(core, {
                  entryDate: harvestDate,
                  description: `عكس ${labelAr} حصاد ${cycleNumber}`,
                  debit: harvestPaidFrom,
                  credit: account,
                  amount: amountPaid,
                });
                postedPayments.push({ journalId: reversal.id ?? null, amount: amountPaid, labelAr });
              }
              if (!(amountNow > 0)) return { journal: null, amount: 0 };
              const entry = await postBalanced(core, {
                entryDate: harvestDate,
                description: `${labelAr} حصاد ${cycleNumber}`,
                debit: account,
                credit: harvestPaidFrom,
                amount: amountNow,
              });
              postedPayments.push({ journalId: entry.id ?? null, amount: amountNow, labelAr });
              return { journal: entry.id ?? null, amount: amountNow };
            };
            try {
              if (harvestLabor > 0 || paid.labor.journal) {
                paid.labor = await payFor(
                  'عمالة',
                  harvestLaborAccount,
                  paid.labor.journal,
                  paid.labor.amount,
                  harvestLabor > 0 ? Number(fixed(harvestLabor, 4)) : 0,
                );
              }
              if (harvestEquipment > 0 || paid.equipment.journal) {
                paid.equipment = await payFor(
                  'معدة',
                  harvestEquipmentAccount,
                  paid.equipment.journal,
                  paid.equipment.amount,
                  harvestEquipment > 0 ? Number(fixed(harvestEquipment, 4)) : 0,
                );
              }
            } catch (error) {
              await db.run('DELETE FROM cycle_expenses WHERE company_id = $1::uuid AND harvest_id = $2::uuid', [
                company,
                harvestId,
              ]);
              if (!repeated) {
                await db.run('DELETE FROM cycle_harvests WHERE company_id = $1::uuid AND id = $2::uuid', [
                  company,
                  harvestId,
                ]);
              }
              fail(
                `البرنامج رفض ترحيل قيد عمالة/معدة الحصاد: ${error.message} ` +
                  'الإصلاح: راجع حساب العمالة وحساب المعدات وحساب الدفع في دليل الحسابات، وبعدها أعد تسجيل الحصاد.',
              );
            }
            await db.run(
              `UPDATE cycle_harvests
                  SET labor_payment_journal_id = $3::uuid, labor_payment_amount = $4::numeric,
                      equipment_payment_journal_id = $5::uuid, equipment_payment_amount = $6::numeric
                WHERE company_id = $1::uuid AND id = $2::uuid`,
              [
                company,
                harvestId,
                paid.labor.journal,
                paid.labor.amount > 0 ? fixed(paid.labor.amount, 4) : null,
                paid.equipment.journal,
                paid.equipment.amount > 0 ? fixed(paid.equipment.amount, 4) : null,
              ],
            );

            // The lines just written carry the same figures the carried ones did,
            // so they are marked carried again: the next harvest takes only what
            // came after them.
            if (carriedBefore > 0) {
              await db.run(
                `UPDATE cycle_expenses SET capitalized = true
                  WHERE company_id = $1::uuid AND harvest_id = $2::uuid`,
                [company, harvestId],
              );
            }

            // What this harvest is worth. Off by default: the program values the
            // crop item itself and the add-on writes no entry at all. When the
            // farm turned it on, the cost of the cycle that has not gone into
            // stock yet is carried in - debited to the stock difference the
            // program's own document credits, and credited to the expense
            // accounts the farm said it pays from.
            const settings = harvestSettings;
            let capitalized = 0;
            let costJournal = null;
            if (settings && settings.harvestAtCost === true) {
              const pending = await db.rows(
                `SELECT kind, SUM(amount)::numeric(19, 4)::text AS amount
                   FROM cycle_expenses
                  WHERE company_id = $1::uuid AND cycle_id = $2::uuid AND capitalized = false
                  GROUP BY kind
                  ORDER BY kind`,
                [company, cycle.id],
              );
              capitalized = pending.reduce((total, row) => total + Number(row.amount), 0);
              if (capitalized > 0) {
                const lines = [
                  {
                    accountRole: 'inventoryDifference',
                    debit: fixed(capitalized, 4),
                    description: `تكلفة الدورة ${cycleNumber} المحمّلة على المخزون`,
                  },
                ];
                for (const row of pending) {
                  const account = KIND_ACCOUNT[row.kind] ?? KIND_ACCOUNT.OTHER;
                  const code = text(settings[account.key]);
                  if (!code) {
                    fail(
                      `إعداد «تقييد تكلفة الدورة في قيمة المخزون» مفعّل، ومصروف ${account.labelAr} مسجل من غير حساب. ` +
                        `الإصلاح: افتح «حفظ إعدادات الزراعة» واكتب كود حساب ${account.labelAr}، وبعدها أعد الحصاد.`,
                    );
                  }
                  lines.push({
                    accountCode: code,
                    credit: fixed(Number(row.amount), 4),
                    description: `${account.labelAr} - الدورة ${cycleNumber}`,
                  });
                }
                costJournal = await core.postJournal({
                  entryDate: harvestDate,
                  description: `تقييد تكلفة الدورة ${cycleNumber} في المخزون`,
                  lines,
                });
              }
            }

            // The program's own stock document carries the crop into the store.
            // No reclassification: this is a harvest arriving, not an add-on
            // spending work in progress, and the add-on never debited one.
            // The crop lands in the store the farm named once, in its settings.
            // A harvest is finished goods: it must not land in whatever store
            // happened to be the default that day, so the choice is required
            // and the refusal says where to make it.
            const finishedSettings = (await db.rows(SETTINGS_SQL, [company]))[0] ?? {};
            const finishedWarehouseCode = text(finishedSettings.finishedWarehouse);
            if (!finishedWarehouseCode) {
              fail(
                'مفيش «مخزن المنتج النهائي» متحدد في إعدادات الزراعة، فالحصاد مش هيتسجل في أي مخزن. ' +
                  'الإصلاح: افتح «إعدادات الزراعة» واختار مخزن المحصول، وبعدها أعد تسجيل الحصاد.',
              );
            }
            const finishedWarehouse = await core.findWarehouse(finishedWarehouseCode);
            if (!finishedWarehouse) {
              fail(
                `مخزن المنتج النهائي «${finishedWarehouseCode}» مش موجود في البرنامج. ` +
                  'الإصلاح: افتح «إعدادات الزراعة» واختار مخزن موجود.',
              );
            }
            let moved;
            try {
              moved = await core.adjustStock({
                documentDate: harvestDate,
                reason: `حصاد ${cycle.crop_name} - الدورة ${cycleNumber}`,
                reclass: 'none',
                warehouseId: finishedWarehouse.id,
                idempotencyKey: `agri:${company}:${cycle.id}:${harvestDate}:${fixed(quantity, 4)}`,
                lines: [
                  {
                    itemId: cycle.crop_item_id,
                    quantity: fixed(quantity, 4),
                    ...(capitalized > 0 ? { unitCost: fixed(capitalized / quantity, 4) } : {}),
                  },
                ],
              });
            } catch (error) {
              // Nothing of this harvest stays behind when the store refuses it:
              // the payments it just posted are given back, its own cost lines
              // go, and the harvest row itself goes unless it was already there
              // from an earlier save.
              for (const payment of postedPayments) {
                if (!payment.journalId) continue;
                try {
                  const account = payment.labelAr === 'عمالة' ? harvestLaborAccount : harvestEquipmentAccount;
                  await postBalanced(core, {
                    entryDate: harvestDate,
                    description: `عكس ${payment.labelAr} حصاد ${cycleNumber}`,
                    debit: harvestPaidFrom,
                    credit: account,
                    amount: payment.amount,
                  });
                } catch {
                  // The refusal below already tells the person to check the
                  // entries; a second failure here must not hide it.
                }
              }
              await db.run('DELETE FROM cycle_expenses WHERE company_id = $1::uuid AND harvest_id = $2::uuid', [
                company,
                harvestId,
              ]);
              if (!repeated) {
                await db.run('DELETE FROM cycle_harvests WHERE company_id = $1::uuid AND id = $2::uuid', [
                  company,
                  harvestId,
                ]);
              }
              fail(
                `البرنامج رفض تسجيل الحصاد في المخزن: ${error.message}` +
                  (costJournal
                    ? ` اتسجل قيد تكلفة الدورة «${costJournal.number}» قبل كده — راجعه وارجعه من شاشة القيود لو مش هتكمل.`
                    : ''),
              );
            }

            // The cost is in stock now, so those expenses are marked as carried
            // and the next harvest takes only what came after them.
            if (capitalized > 0) {
              await db.run(
                `UPDATE cycle_expenses SET capitalized = true
                  WHERE company_id = $1::uuid AND cycle_id = $2::uuid AND capitalized = false`,
                [company, cycle.id],
              );
              await db.run(
                `UPDATE cycles SET capitalized_cost = capitalized_cost + $3::numeric
                  WHERE company_id = $1::uuid AND id = $2::uuid`,
                [company, cycle.id, fixed(capitalized, 4)],
              );
            }

            await db.run(
              `UPDATE cycle_harvests
                  SET stock_document_id = $3::uuid, stock_document = $4
                WHERE company_id = $1::uuid AND id = $2::uuid`,
              [company, harvestId, moved.documentId, moved.documentNumber],
            );
            // A harvest saved a second time does not add its quantity again.
            if (!repeated) {
              await db.run(
                `UPDATE cycles
                    SET harvested_qty = harvested_qty + $3::numeric,
                        status = 'HARVESTED'
                  WHERE company_id = $1::uuid AND id = $2::uuid`,
                [company, cycle.id, fixed(quantity, 4)],
              );
            }
            const totals = await refreshCycleCost(db, company, cycle.id);

            logger.log(`harvest of ${quantity} on cycle ${cycleNumber} posted in company ${company}`);
            return {
              item: {
                cycleNumber,
                cropName: cycle.crop_name,
                quantity: fixed(quantity, 4),
                stockDocument: moved.documentNumber,
                harvestedQty: totals.harvestedQty,
                totalCost: totals.totalCost,
                unitCost: totals.unitCost,
                capitalizedCost: fixed(capitalized, 4),
                harvestLabor: fixed(harvestLabor, 4),
                harvestEquipment: fixed(harvestEquipment, 4),
                costJournal: costJournal ? costJournal.number : null,
                costJournalStatus: costJournal ? costJournal.status : 'none',
              },
            };
          },
        },

        // ------------------------------------------------------------------
        // The farm's own choice: what a harvest is worth in the store
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'settings',
          permission: 'plugin.agriculture.lands.read',
          handler: async ({ db, companyId }) => {
            const rows = await db.rows(SETTINGS_SQL, [companyOf(companyId)]);
            const current = rows[0] ?? null;
            const value = (key, fallback) => (current ? current[key] : fallback);
            // The settings screen is one form, so this read answers with the
            // values the form posts back - the keys are the field keys - and
            // keeps the labels beside them for anyone reading the same answer.
            return {
              items: [
                {
                  harvestAtCost: current ? current.harvestAtCost === true : false,
                  harvestAtCostLabel: value('harvestAtCostLabel', 'مقفول'),
                  areaUnit: value('areaUnit', 'فدان'),
                  defaultWarehouse: value('defaultWarehouse', ''),
                  finishedWarehouse: value('finishedWarehouse', ''),
                  rentMethod: value('rentMethod', 'AREA_DAYS'),
                  rentMethodLabel: value('rentMethodLabel', 'بالأيام والمساحة'),
                  overheadMonthly: value('overheadMonthly', '0.0000'),
                  overheadPercent: value('overheadPercent', '0.0000'),
                  reportPeriod: value('reportPeriod', 'ALL'),
                  reportPeriodLabel: value('reportPeriodLabel', 'كل الفترات'),
                  harvestAlertDays: String(value('harvestAlertDays', 0)),
                  laborAccount: value('laborAccount', ''),
                  waterAccount: value('waterAccount', ''),
                  equipmentAccount: value('equipmentAccount', ''),
                  seedsAccount: value('seedsAccount', ''),
                  otherAccount: value('otherAccount', ''),
                  cashAccount: value('cashAccount', ''),
                  accrualAccount: value('accrualAccount', ''),
                },
              ],
            };
          },
        },
        {
          // The accounts the settings screen offers, by name and code: typing a
          // code from memory was how a farm posted its labour to the wrong
          // account. Only accounts a transfer may post to are offered.
          method: 'GET',
          path: 'choices/accounts',
          permission: 'plugin.agriculture.settings.manage',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(
              `SELECT code AS value,
                      "nameAr" || ' (' || code || ')' AS "nameAr",
                      "nameAr" AS "nameOnly",
                      code
                 FROM public.accounts
                WHERE "companyId" = $1::uuid AND "isActive" = true AND "deletedAt" IS NULL
                  AND "isPostable" = true
                ORDER BY code`,
              [companyOf(companyId)],
            ),
          }),
        },
        {
          // The accounts money can be paid from: the chart accounts behind the
          // company's own cash boxes and banks, and nothing else. The picker
          // used to offer every postable account, which is how an expense gets
          // paid from an account that is not a box at all.
          // The accounts the settings screen offers, by name and code: typing a
          // code from memory was how a farm posted its labour to the wrong
          // account. Only accounts a transfer may post to are offered.
          method: 'GET',
          path: 'choices/cash-accounts',
          permission: 'plugin.agriculture.settings.manage',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(
              `SELECT code AS value,
                      "nameAr" || ' (' || code || ')' AS "nameAr",
                      "nameAr" AS "nameOnly",
                      code
                 FROM public.accounts a
                WHERE "companyId" = $1::uuid AND "isActive" = true AND "deletedAt" IS NULL
                  AND "isPostable" = true
                  AND EXISTS (
                    SELECT 1 FROM public.cash_accounts ca
                     WHERE ca."companyId" = a."companyId" AND ca."accountId" = a.id
                       AND ca."deletedAt" IS NULL
                  )
                ORDER BY code`,
              [companyOf(companyId)],
            ),
          }),
        },
        {
          // The cycles a document can belong to, by number: a number typed from
          // memory put a harvest on a cycle that was already closed.
          method: 'GET',
          path: 'choices/cycles',
          permission: 'plugin.agriculture.lands.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(
              `SELECT c.number AS value,
                      c.number || ' — ' || c.crop_name || ' (' || c.land_name || ')' AS "nameAr"
                 FROM cycles c
                WHERE c.company_id = $1::uuid
                ORDER BY c.planted_on DESC, c.number DESC`,
              [companyOf(companyId)],
            ),
          }),
        },
        {
          // The warehouses the farm may offer, by what the program says each
          // store is for. A store's purpose is the program's own column: RAW for
          // what the farm consumes, FINISHED for what it produces. Offering
          // every store in every list is how a storekeeper ends up issuing
          // supplies out of the store the crop is waiting in.
          //
          // A company that has not marked a single store gets its whole list
          // back instead of an empty one: the filter must never be the reason
          // the work stops, and the program's settings warn that the separation
          // is not set up.
          method: 'GET',
          path: 'choices/warehouses',
          permission: 'plugin.agriculture.settings.manage',
          handler: async ({ db, companyId }) => ({
            items: await warehouseChoices(db, companyOf(companyId), null),
          }),
        },
        {
          // The stores supplies leave from: the raw-materials ones.
          method: 'GET',
          path: 'choices/raw-warehouses',
          permission: 'plugin.agriculture.settings.manage',
          handler: async ({ db, companyId }) => ({
            items: await warehouseChoices(db, companyOf(companyId), 'RAW'),
          }),
        },
        {
          // The stores a harvest may land in: the finished-goods ones. A company
          // that has not marked any gets its whole list, so the mandatory choice
          // can still be made.
          method: 'GET',
          path: 'choices/finished-warehouses',
          permission: 'plugin.agriculture.settings.manage',
          handler: async ({ db, companyId }) => ({
            items: await warehouseChoices(db, companyOf(companyId), 'FINISHED'),
          }),
        },
        {
          // The posting accounts, apart from the settings table: five more columns
          // on the same screen would push it off a laptop.
          method: 'GET',
          path: 'settings/accounts',
          permission: 'plugin.agriculture.lands.read',
          handler: async ({ db, companyId }) => {
            const rows = await db.rows(SETTINGS_SQL, [companyOf(companyId)]);
            const settings = rows[0] ?? {
              harvestAtCost: false,
              harvestAtCostLabel: 'مقفول',
              areaUnit: 'فدان',
              defaultWarehouse: '',
              rentMethod: 'AREA_DAYS',
              rentMethodLabel: 'بالأيام والمساحة',
              overheadMonthly: '0.0000',
              overheadPercent: '0.0000',
              reportPeriod: 'ALL',
              reportPeriodLabel: 'كل الفترات',
              harvestAlertDays: 0,
              laborAccount: '',
              waterAccount: '',
              equipmentAccount: '',
              seedsAccount: '',
              otherAccount: '',
              cashAccount: '',
              accrualAccount: '',
            };
            return {
              items: [
                { account: 'حساب العمالة', code: settings.laborAccount || 'غير محدد' },
                { account: 'حساب المياه', code: settings.waterAccount || 'غير محدد' },
                { account: 'حساب المعدات', code: settings.equipmentAccount || 'غير محدد' },
                { account: 'حساب التقاوي والأسمدة', code: settings.seedsAccount || 'غير محدد' },
                { account: 'حساب مصروفات أخرى', code: settings.otherAccount || 'غير محدد' },
                { account: 'حساب الدفع (النقدية أو البنك)', code: settings.cashAccount || 'غير محدد' },
                { account: 'حساب المصروفات المستحقة', code: settings.accrualAccount || 'غير محدد' },
              ],
            };
          },
        },
        {
          method: 'POST',
          path: 'settings',
          permission: 'plugin.agriculture.settings.manage',
          handler: async ({ db, body, fail, companyId }) => {
            const company = companyOf(companyId);
            const harvestAtCost = body && (body.harvestAtCost === true || text(body.harvestAtCost) === 'true');
            const codes = {
              laborAccount: text(body && body.laborAccount),
              waterAccount: text(body && body.waterAccount),
              equipmentAccount: text(body && body.equipmentAccount),
              seedsAccount: text(body && body.seedsAccount),
              otherAccount: text(body && body.otherAccount),
              cashAccount: text(body && body.cashAccount),
              accrualAccount: text(body && body.accrualAccount),
            };
            const labels = {
              laborAccount: 'العمالة',
              waterAccount: 'المياه',
              equipmentAccount: 'المعدات',
              seedsAccount: 'التقاوي والأسمدة',
              otherAccount: 'مصروفات أخرى',
              cashAccount: 'الدفع (النقدية أو البنك)',
              accrualAccount: 'المصروفات المستحقة',
            };
            const areaUnit = text(body && body.areaUnit) || 'فدان';
            if (!['فدان', 'هكتار'].includes(areaUnit)) {
              fail('وحدة المساحة لازم تكون «فدان» أو «هكتار».');
            }
            const rentMethod = text(body && body.rentMethod) || 'AREA_DAYS';
            if (!['AREA_DAYS', 'EQUAL'].includes(rentMethod)) {
              fail('طريقة توزيع الإيجار لازم تكون «بالأيام والمساحة» أو «بالتساوي على الدورات».');
            }
            const reportPeriod = text(body && body.reportPeriod) || 'ALL';
            if (!['ALL', 'MONTH', 'SEASON'].includes(reportPeriod)) {
              fail('فترة التقارير لازم تكون «كل الفترات» أو «الشهر الحالي» أو «الموسم الحالي».');
            }
            const overheadMonthly = Number(text(body && body.overheadMonthly) || '0');
            if (!Number.isFinite(overheadMonthly) || overheadMonthly < 0) {
              fail('المصاريف العامة الشهرية لازم تكون رقم من صفر وطالع.');
            }
            const overheadPercent = Number(text(body && body.overheadPercent) || '0');
            if (!Number.isFinite(overheadPercent) || overheadPercent < 0 || overheadPercent > 100) {
              fail('نسبة المصاريف العامة لازم تكون من صفر إلى ١٠٠.');
            }
            const alertRaw = text(body && body.harvestAlertDays) || '0';
            const harvestAlertDays = Number(alertRaw);
            if (!Number.isInteger(harvestAlertDays) || harvestAlertDays < 0 || harvestAlertDays > 365) {
              fail('التنبيه قبل الحصاد لازم يكون عدد أيام من صفر إلى ٣٦٥.');
            }
            const defaultWarehouse = text(body && body.defaultWarehouse);
            const finishedWarehouse = text(body && body.finishedWarehouse);
            for (const [key, code] of Object.entries(codes)) {
              if (code && !ACCOUNT_CODE.test(code)) {
                fail(
                  `كود حساب ${labels[key]} لازم يكون أرقام دليل الحسابات (من ٢ إلى ٨ أرقام). ` +
                    'الإصلاح: افتح دليل الحسابات وانسخ كود الحساب كما هو، ثم أعد الحفظ.',
                );
              }
            }
            // A box the person did not touch arrives empty, and an empty box
            // keeps the account it already had: activation fills these from the
            // chart, and saving the screen must not wipe them.
            const existing = (await db.rows(SETTINGS_SQL, [company]))[0] ?? {};
            const keep = (key) => codes[key] || existing[key] || null;
            await db.run(
              `INSERT INTO settings (company_id, harvest_at_cost, labor_account, water_account,
                                     equipment_account, seeds_account, other_account, cash_account,
                                     accrual_account,
                                     area_unit, default_warehouse, finished_warehouse, rent_method,
                                     overhead_monthly, overhead_percent, report_period, harvest_alert_days,
                                     updated_at)
                    VALUES ($1::uuid, $2::boolean, $3, $4, $5, $6, $7, $8, $9,
                            $10, $11, $17, $12, $13::numeric, $14::numeric, $15, $16::int, now())
               ON CONFLICT (company_id)
                    DO UPDATE SET harvest_at_cost = EXCLUDED.harvest_at_cost,
                                  labor_account = EXCLUDED.labor_account,
                                  water_account = EXCLUDED.water_account,
                                  equipment_account = EXCLUDED.equipment_account,
                                  seeds_account = EXCLUDED.seeds_account,
                                  other_account = EXCLUDED.other_account,
                                  cash_account = EXCLUDED.cash_account,
                                  accrual_account = EXCLUDED.accrual_account,
                                  area_unit = EXCLUDED.area_unit,
                                  default_warehouse = EXCLUDED.default_warehouse,
                                  finished_warehouse = EXCLUDED.finished_warehouse,
                                  rent_method = EXCLUDED.rent_method,
                                  overhead_monthly = EXCLUDED.overhead_monthly,
                                  overhead_percent = EXCLUDED.overhead_percent,
                                  report_period = EXCLUDED.report_period,
                                  harvest_alert_days = EXCLUDED.harvest_alert_days,
                                  updated_at = now()`,
              [
                company,
                harvestAtCost,
                keep('laborAccount'),
                keep('waterAccount'),
                keep('equipmentAccount'),
                keep('seedsAccount'),
                keep('otherAccount'),
                keep('cashAccount'),
                keep('accrualAccount'),
                areaUnit,
                defaultWarehouse || null,
                rentMethod,
                fixed(overheadMonthly, 4),
                fixed(overheadPercent, 4),
                reportPeriod,
                harvestAlertDays,
                finishedWarehouse || existing.finishedWarehouse || null,
              ],
            );
            const rows = await db.rows(SETTINGS_SQL, [company]);
            return { item: rows[0] };
          },
        },

        // ------------------------------------------------------------------
        // What each cycle cost
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'labor-kinds',
          method: 'GET',
          permission: 'plugin.agriculture.expenses.manage',
          handler: async ({ db, companyId }) => {
            const company = companyOf(companyId);
            await ensureLaborKinds(db, company);
            return { items: await db.rows(LABOR_KIND_LIST_SQL, [company]) };
          },
        },
        {
          // Add a type, or change one that is already there. The name is the key,
          // so saving the same name again switches it on or off instead of
          // creating a second line with the same words.
          path: 'labor-kinds',
          method: 'POST',
          permission: 'plugin.agriculture.settings.manage',
          handler: async ({ db, companyId, body, user, fail }) => {
            const company = companyOf(companyId);
            const nameAr = text(body && body.nameAr);
            if (!nameAr) fail('اسم نوع العمالة مطلوب.');
            const sortRaw = text(body && body.sortOrder);
            const sortOrder = sortRaw ? Number(sortRaw) : 100;
            if (!Number.isFinite(sortOrder) || sortOrder < 0) {
              fail('الترتيب لازم يكون رقم من صفر وطالع.');
            }
            const activeRaw = body && body.isActive;
            const off = activeRaw === false || ['false', '0', 'موقوف', 'متوقف'].includes(text(activeRaw).toLowerCase());
            const isActive = activeRaw === undefined || activeRaw === null || text(activeRaw) === '' ? true : !off;
            const rows = await db.rows(
              `INSERT INTO labor_kinds (company_id, name_ar, sort_order, is_active, created_by)
                    VALUES ($1::uuid, $2, $3, $4, $5::uuid)
               ON CONFLICT (company_id, name_ar) DO UPDATE
                    SET sort_order = EXCLUDED.sort_order, is_active = EXCLUDED.is_active
                 RETURNING name_ar AS "nameAr", sort_order::int AS "sortOrder",
                           CASE WHEN is_active THEN 'مفعّل' ELSE 'موقوف' END AS "isActiveLabel"`,
              [company, nameAr, Math.trunc(sortOrder), isActive, user?.userId ?? null],
            );
            return { item: rows[0] };
          },
        },
        // ----------------------------------------------------------------
        // What the cycle took out of the store
        // ----------------------------------------------------------------
        {
          path: 'cycles/supplies',
          method: 'GET',
          permission: 'plugin.agriculture.cycles.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(SUPPLY_LIST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          path: 'cycles/supplies',
          method: 'POST',
          permission: 'plugin.agriculture.expenses.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const cycleNumber = text(body && body.cycleNumber);
            const itemId = text(body && body.itemId);
            const quantity = positive(body && body.quantity);
            const movedOn = dateOrToday(body && body.movedOn);
            if (!cycleNumber) fail('رقم الدورة مطلوب.');
            if (!itemId) fail('اختار الصنف اللي بيتصرف من المخزن.');
            if (quantity === null) fail('الكمية المصروفة لازم تكون رقم أكبر من صفر.');
            if (movedOn === null) fail('تاريخ الصرف لازم يكون بالشكل سنة-شهر-يوم.');

            const cycle = await cycleByNumber(db, company, cycleNumber, fail);
            if (cycle.status === 'CANCELLED') {
              fail(`الدورة «${cycleNumber}» ملغاة، فمش ممكن يتصرف عليها مستلزمات.`);
            }

            const item = await core.findItem(itemId);
            if (!item.isStockTracked) {
              fail(
                `الصنف «${item.nameAr}» مش صنف مخزون، فمش ممكن يتصرف من المخزن. ` +
                  'الإصلاح: علّمه كصنف مخزون من شاشة الأصناف.',
              );
            }
            let warehouseCode = text(body && body.warehouseCode);
            if (!warehouseCode) {
              const saved = (await db.rows(SETTINGS_SQL, [company]))[0];
              warehouseCode = saved ? text(saved.defaultWarehouse) : '';
            }
            const warehouse = warehouseCode ? await core.findWarehouse(warehouseCode) : null;

            // The store's own valuation prices what leaves: the add-on asks for
            // the movement and takes the cost the document comes back with, so a
            // cycle never carries a cost somebody typed.
            const moved = await core.adjustStock({
              documentDate: movedOn,
              reason: `مستلزمات الدورة ${cycleNumber} - ${item.nameAr}`,
              reclass: 'workInProgress',
              idempotencyKey: `agri-supply-${cycle.id}-${itemId}-${fixed(quantity, 4)}-${movedOn}`,
              ...(warehouse ? { warehouseId: warehouse.id } : {}),
              lines: [{ itemId, quantity: `-${fixed(quantity, 4)}` }],
            });
            const priced = Array.isArray(moved.lines) && moved.lines.length > 0 ? moved.lines[0] : null;
            const unitCost = Number(text(priced && priced.unitCost) || '0');
            const lineCost = Number(text(priced && priced.totalCost) || fixed(unitCost * quantity, 4));

            const existing = await db.rows(
              `SELECT id FROM cycle_supplies
                WHERE company_id = $1::uuid AND cycle_id = $2::uuid AND item_id = $3::uuid
                ORDER BY created_at LIMIT 1`,
              [company, cycle.id, itemId],
            );
            let supplyId;
            if (existing.length > 0) {
              supplyId = existing[0].id;
              await db.run(
                `UPDATE cycle_supplies
                    SET issued_qty = issued_qty + $2::numeric,
                        cost_per_unit = CASE WHEN issued_qty = 0 THEN $3::numeric
                                             ELSE ROUND(((issued_qty * cost_per_unit) + $4::numeric)
                                                        / (issued_qty + $2::numeric), 4)
                                        END,
                        warehouse_id = COALESCE($5::uuid, warehouse_id),
                        warehouse_name = COALESCE($6, warehouse_name)
                  WHERE company_id = $1::uuid AND id = $7::uuid`,
                [
                  company,
                  fixed(quantity, 4),
                  fixed(unitCost, 4),
                  fixed(lineCost, 4),
                  warehouse ? warehouse.id : null,
                  warehouse ? warehouse.nameAr : null,
                  supplyId,
                ],
              );
            } else {
              supplyId = (
                await db.rows(
                  `INSERT INTO cycle_supplies (company_id, cycle_id, item_id, item_code, item_name, issued_qty,
                                               cost_per_unit, warehouse_id, warehouse_name, created_by)
                        VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::numeric, $7::numeric, $8::uuid, $9,
                                $10::uuid)
                     RETURNING id`,
                  [
                    company,
                    cycle.id,
                    itemId,
                    item.code ?? '',
                    item.nameAr,
                    fixed(quantity, 4),
                    fixed(unitCost, 4),
                    warehouse ? warehouse.id : null,
                    warehouse ? warehouse.nameAr : null,
                    user?.userId ?? null,
                  ],
                )
              )[0].id;
            }

            await db.run(
              `INSERT INTO cycle_supply_moves (company_id, cycle_id, supply_id, item_id, item_code, item_name, kind,
                                               quantity, cost, stock_document_id, stock_document_number,
                                               reclass_journal_id, reclass_status, created_by)
                    VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, 'ISSUE', $7::numeric, $8::numeric,
                            $9::uuid, $10, $11::uuid, $12, $13::uuid)`,
              [
                company,
                cycle.id,
                supplyId,
                itemId,
                item.code ?? '',
                item.nameAr,
                fixed(quantity, 4),
                fixed(lineCost, 4),
                moved.documentId,
                moved.documentNumber,
                moved.reclassJournalId ?? null,
                moved.reclassStatus ?? 'none',
                user?.userId ?? null,
              ],
            );
            await db.run(
              `UPDATE cycles SET supplies_cost = supplies_cost + $3::numeric
                WHERE company_id = $1::uuid AND id = $2::uuid`,
              [company, cycle.id, fixed(lineCost, 4)],
            );
            await refreshCycleCost(db, company, cycle.id);
            const totals = await cycleCosts(db, company, cycle.id);

            logger.log(`supplies issued to cycle ${cycleNumber} in company ${company}`);
            return {
              item: {
                cycleNumber,
                itemName: item.nameAr,
                quantity: fixed(quantity, 4),
                unitCost: fixed(unitCost, 4),
                cost: fixed(lineCost, 4),
                stockDocument: moved.documentNumber,
                reclassStatus: moved.reclassStatus ?? 'none',
                suppliesCost: totals.suppliesCost,
                totalCost: totals.totalCost,
                unitCostPerHarvested: totals.unitCost,
              },
            };
          },
        },
        {
          // The issues a return may come from: one row per supply the farm has
          // not fully sent back, with what is still out. A return used to ask
          // for the cycle and the item and then find the supply behind them;
          // the storekeeper returning a bag of fertiliser does not remember
          // which cycle it was drawn against, but the paper in his hand carries
          // the issue it came from.
          path: 'choices/supply-issues',
          method: 'GET',
          permission: 'plugin.agriculture.supplies.return',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(
              `SELECT s.id::text AS id,
                      c.number || ' — ' || s.item_name || ' — مصروف ' ||
                        s.issued_qty::text || ' / راجع ' || s.returned_qty::text AS "nameAr",
                      c.number || ' ' || COALESCE(s.item_code, '') || ' ' || s.item_name AS "searchText"
                 FROM cycle_supplies s
                 JOIN cycles c ON c.id = s.cycle_id AND c.company_id = s.company_id
                WHERE s.company_id = $1::uuid AND s.issued_qty > s.returned_qty
                ORDER BY c.number DESC, s.item_name`,
              [companyOf(companyId)],
            ),
          }),
        },
        {
          // What came back goes back to the shelf it left, at the cost it left
          // with, and comes off the cycle's supplies.
          path: 'cycles/supplies/returns',
          method: 'POST',
          permission: 'plugin.agriculture.expenses.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const quantity = positive(body && body.quantity);
            const movedOn = dateOrToday(body && body.movedOn);
            if (quantity === null) fail('الكمية الراجعة لازم تكون رقم أكبر من صفر.');
            if (movedOn === null) fail('تاريخ الرجوع لازم يكون بالشكل سنة-شهر-يوم.');

            // Which issue this comes back from. The chosen issue carries the
            // cycle, the item, the store it left and the cost it left at, so the
            // return is posted against the same paper the storekeeper is
            // holding - and the cycle and item fields stay for an older screen.
            const chosenIssueId = text(body && body.supplyId);
            let supply;
            let cycle;
            let itemId;
            if (chosenIssueId) {
              supply = await db.rows(
                `SELECT s.id, s.item_id, s.item_code, s.item_name, s.issued_qty::text AS "issuedQty",
                        s.returned_qty::text AS "returnedQty", s.cost_per_unit::text AS "costPerUnit",
                        s.warehouse_id, s.cycle_id, c.number AS "cycleNumber"
                   FROM cycle_supplies s
                   JOIN cycles c ON c.id = s.cycle_id AND c.company_id = s.company_id
                  WHERE s.company_id = $1::uuid AND s.id = $2::uuid`,
                [company, chosenIssueId],
              );
              if (supply.length === 0) {
                fail(
                  'أمر الصرف المختار مش موجود في الشركة الحالية. ' +
                    'الإصلاح: اختار أمر الصرف من القائمة اللي بتعرض أوامر الصرف المفتوحة.',
                );
              }
              cycle = await cycleByNumber(db, company, supply[0].cycleNumber, fail);
              itemId = supply[0].item_id;
            } else {
              const cycleNumber = text(body && body.cycleNumber);
              itemId = text(body && body.itemId);
              if (!cycleNumber) fail('اختار أمر الصرف اللي بيرجع منه، أو رقم الدورة.');
              if (!itemId) fail('اختار الصنف الراجع للمخزن.');
              cycle = await cycleByNumber(db, company, cycleNumber, fail);
              supply = await db.rows(
                `SELECT id, item_code, item_name, issued_qty::text AS "issuedQty",
                        returned_qty::text AS "returnedQty", cost_per_unit::text AS "costPerUnit",
                        warehouse_id
                   FROM cycle_supplies
                  WHERE company_id = $1::uuid AND cycle_id = $2::uuid AND item_id = $3::uuid
                  ORDER BY created_at LIMIT 1`,
                [company, cycle.id, itemId],
              );
            }
            const cycleNumber = cycle.number;
            if (supply.length === 0) {
              fail(
                `مفيش مستلزمات من الصنف ده مصروفة للدورة ${cycleNumber}. ` +
                  'الإصلاح: راجع المستلزمات المصروفة من شاشة «مستلزمات الدورة».',
              );
            }
            const line = supply[0];
            const outstanding = Number(line.issuedQty) - Number(line.returnedQty);
            if (quantity > outstanding) {
              fail(
                `الكمية الراجعة أكبر من المصروف. المتبقي من الصنف ده ${outstanding}. ` +
                  'الإصلاح: اكتب كمية أقل من أو تساوي المتبقي.',
              );
            }
            // What comes back is valued at what it left with. `cost_per_unit`
            // on the supply row is the weighted average of every issue of this
            // item to this cycle - each issue folded its own store cost into it
            // - so a return is priced from the farm's own record and never from
            // a guess. The store cannot price it by itself: once the shelf is
            // empty there is no balance left to value, which is exactly the case
            // a return is made in. A typed cost is only an override.
            const typedCost = positive(body && body.unitCost);
            const issueCost = Number(text(line.costPerUnit) || '0');
            const returnCost = typedCost !== null ? typedCost : issueCost > 0 ? issueCost : null;
            if (returnCost === null) {
              fail(
                `الصنف «${line.item_name}» اتصرف للدورة من غير تكلفة مسجّلة، فمفيش سعر يرجع بيه. ` +
                  'الإصلاح: اكتب تكلفة الوحدة في الخانة، أو صحّح حركة الصرف الأصلية.',
              );
            }
            const moved = await core.adjustStock({
              documentDate: movedOn,
              reason: `رجوع مستلزمات من الدورة ${cycleNumber} - ${line.item_name}`,
              reclass: 'workInProgress',
              idempotencyKey: `agri-supply-return-${cycle.id}-${itemId}-${fixed(quantity, 4)}-${movedOn}`,
              ...(line.warehouse_id ? { warehouseId: line.warehouse_id } : {}),
              lines: [{
                itemId,
                quantity: fixed(quantity, 4),
                unitCost: fixed(returnCost, 4),
              }],
            });
            const priced = Array.isArray(moved.lines) && moved.lines.length > 0 ? moved.lines[0] : null;
            const lineCost = Number(text(priced && priced.totalCost) || fixed(Number(line.costPerUnit) * quantity, 4));

            await db.run(
              `UPDATE cycle_supplies SET returned_qty = returned_qty + $2::numeric
                WHERE company_id = $1::uuid AND id = $3::uuid`,
              [company, fixed(quantity, 4), line.id],
            );
            await db.run(
              `INSERT INTO cycle_supply_moves (company_id, cycle_id, supply_id, item_id, item_code, item_name, kind,
                                               quantity, cost, stock_document_id, stock_document_number,
                                               reclass_journal_id, reclass_status, created_by)
                    VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, 'RETURN', $7::numeric, $8::numeric,
                            $9::uuid, $10, $11::uuid, $12, $13::uuid)`,
              [
                company,
                cycle.id,
                line.id,
                itemId,
                line.item_code ?? '',
                line.item_name,
                fixed(quantity, 4),
                fixed(lineCost, 4),
                moved.documentId,
                moved.documentNumber,
                moved.reclassJournalId ?? null,
                moved.reclassStatus ?? 'none',
                user?.userId ?? null,
              ],
            );
            await db.run(
              `UPDATE cycles SET supplies_cost = GREATEST(supplies_cost - $3::numeric, 0)
                WHERE company_id = $1::uuid AND id = $2::uuid`,
              [company, cycle.id, fixed(lineCost, 4)],
            );
            await refreshCycleCost(db, company, cycle.id);
            const totals = await cycleCosts(db, company, cycle.id);

            logger.log(`supplies returned from cycle ${cycleNumber} in company ${company}`);
            return {
              item: {
                cycleNumber,
                itemName: line.item_name,
                quantity: fixed(quantity, 4),
                cost: fixed(lineCost, 4),
                stockDocument: moved.documentNumber,
                suppliesCost: totals.suppliesCost,
                totalCost: totals.totalCost,
                unitCostPerHarvested: totals.unitCost,
              },
            };
          },
        },
        // ----------------------------------------------------------------
        // What the land itself costs
        // ----------------------------------------------------------------
        {
          path: 'lands/rents',
          method: 'GET',
          permission: 'plugin.agriculture.cycles.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(RENT_LIST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          path: 'lands/rents',
          method: 'POST',
          permission: 'plugin.agriculture.expenses.manage',
          handler: async ({ db, core, body, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const landName = text(body && body.landName);
            const amount = positive(body && body.amount);
            const periodFrom = text(body && body.periodFrom);
            const periodTo = text(body && body.periodTo);
            const notes = text(body && body.notes);
            if (!landName) fail('اسم الأرض مطلوب.');
            if (amount === null) fail('قيمة الإيجار لازم تكون رقم أكبر من صفر.');
            if (!/^\d{4}-\d{2}-\d{2}$/.test(periodFrom) || !/^\d{4}-\d{2}-\d{2}$/.test(periodTo)) {
              fail('فترة الإيجار لازم تكون بتاريخين بالشكل سنة-شهر-يوم.');
            }
            if (periodTo < periodFrom) fail('نهاية فترة الإيجار قبل بدايتها.');

            const lands = await db.rows(
              `SELECT id, name_ar AS "nameAr" FROM lands
                WHERE company_id = $1::uuid AND lower(btrim(name_ar)) = lower(btrim($2))`,
              [company, landName],
            );
            if (lands.length === 0) {
              fail(
                `مفيش أرض بالاسم «${landName}». ` +
                  'الإصلاح: سجّل الأرض الأول من شاشة «أرض جديدة»، وبعدها سجّل الإيجار.',
              );
            }
            const rent = (
              await db.rows(
                `INSERT INTO land_rents (company_id, land_id, land_name, amount, period_from, period_to, notes,
                                         created_by)
                      VALUES ($1::uuid, $2::uuid, $3, $4::numeric, $5::date, $6::date, $7, $8::uuid)
                   RETURNING id, land_id, land_name, amount::text AS amount, period_from::text AS "period_from",
                             period_to::text AS "period_to", created_by`,
                [company, lands[0].id, lands[0].nameAr, fixed(amount, 4), periodFrom, periodTo, notes || null,
                 user?.userId ?? null],
              )
            )[0];

            const saved = (await db.rows(SETTINGS_SQL, [company]))[0] ?? null;
            // The rent is one payment for a whole period, so it posts once, on
            // the day the period starts. The per-cycle lines below are how that
            // same money is spread over the cycles, not a second payment.
            const rentAccount = accountFor(saved, 'otherAccount', 'مصروفات أخرى', fail);
            const rentPaidFrom = await payingAccountFor(core, saved, 'الدفع (النقدية أو البنك)', fail);
            const cycles = await distributeRent(db, company, rent, saved ? saved.rentMethod : 'AREA_DAYS');
            let entry;
            try {
              entry = await postBalanced(core, {
                entryDate: periodFrom,
                description: `إيجار أرض ${lands[0].nameAr} — من ${periodFrom} إلى ${periodTo}`,
                debit: rentAccount,
                credit: rentPaidFrom,
                amount,
              });
            } catch (error) {
              await db.run('DELETE FROM cycle_expenses WHERE company_id = $1::uuid AND rent_id = $2::uuid', [
                company,
                rent.id,
              ]);
              await db.run('DELETE FROM land_rents WHERE company_id = $1::uuid AND id = $2::uuid', [
                company,
                rent.id,
              ]);
              fail(
                `البرنامج رفض ترحيل قيد الإيجار: ${error.message} ` +
                  'الإصلاح: راجع حساب «مصروفات أخرى» وحساب الدفع في دليل الحسابات، وبعدها أعد تسجيل الإيجار.',
              );
            }
            return {
              item: {
                landName: lands[0].nameAr,
                amount: fixed(amount, 4),
                periodFrom,
                periodTo,
                cyclesCount: cycles,
                journalNumber: entry.number,
              },
            };
          },
        },
        {
          // Recalculating after another cycle was opened in the same period.
          path: 'lands/rents/recalc',
          method: 'POST',
          permission: 'plugin.agriculture.expenses.manage',
          handler: async ({ db, body, fail, companyId }) => {
            const company = companyOf(companyId);
            const landName = text(body && body.landName);
            if (!landName) fail('اسم الأرض مطلوب.');
            const rents = await db.rows(
              `SELECT id, land_id, land_name, amount::text AS amount, period_from::text AS "period_from",
                      period_to::text AS "period_to", created_by
                 FROM land_rents
                WHERE company_id = $1::uuid AND lower(btrim(land_name)) = lower(btrim($2))`,
              [company, landName],
            );
            if (rents.length === 0) fail(`مفيش إيجار مسجل للأرض «${landName}».`);
            const saved = (await db.rows(SETTINGS_SQL, [company]))[0];
            let cycles = 0;
            for (const rent of rents) {
              cycles += await distributeRent(db, company, rent, saved ? saved.rentMethod : 'AREA_DAYS');
            }
            return { item: { landName, rents: rents.length, cyclesCount: cycles } };
          },
        },
        {
          // Carries the farm's general expenses onto its cycles: a monthly amount
          // for the months a cycle ran, a share of what the cycle itself cost, or
          // both. Running it again replaces its own lines and nothing else.
          path: 'overhead/apply',
          method: 'POST',
          permission: 'plugin.agriculture.expenses.manage',
          handler: async ({ db, core, body, fail, companyId }) => {
            const company = companyOf(companyId);
            const saved = (await db.rows(SETTINGS_SQL, [company]))[0] ?? null;
            const monthly = saved ? Number(saved.overheadMonthly) : 0;
            const percent = saved ? Number(saved.overheadPercent) : 0;
            if (!(monthly > 0) && !(percent > 0)) {
              fail(
                'مفيش مصاريف عامة محددة في الإعدادات، فمفيش قيد. ' +
                  'الإصلاح: اكتب مبلغ شهري أو نسبة من تكلفة الدورة في «إعدادات الزراعة»، وبعدها أعد التطبيق.',
              );
            }

            // The month this entry belongs to, and its own last day: a month's
            // general expenses accrued over the month, so they are dated at its
            // end, and the run is recorded so the same month never posts twice.
            const month = monthOf(body && body.periodMonth, fail);
            const monthEnd = lastDayOf(month);
            const already = await db.rows(
              'SELECT period_month, journal_number FROM overhead_runs WHERE period_month = $1',
              [month],
            );
            if (already.length > 0) {
              fail(
                `مصاريف شهر ${month} اتعمل قيدها بالفعل` +
                  (already[0].journal_number ? ` (قيد ${already[0].journal_number})` : '') +
                  '. الإصلاح: القيد الشهري بيتعمل مرة واحدة في الشهر؛ لو محتاج تعديل ارجع القيد من شاشة القيود وبعدها أعد التطبيق.',
              );
            }
            // Both sides are named before a line is written: the expense the
            // month used up, and the liability it waits in until it is paid.
            const overheadAccount = accountFor(saved, KIND_ACCOUNT.OTHER.key, 'مصروفات أخرى', fail);
            const accrualAccount = accountFor(saved, 'accrualAccount', 'مصروفات مستحقة', fail);

            await db.run(
              'DELETE FROM cycle_expenses WHERE company_id = $1::uuid AND overhead AND overhead_month = $2',
              [company, month],
            );
            const cycles = await db.rows(
              `SELECT c.id, c.number, c.planted_on::text AS "plantedOn",
                      COALESCE(c.expected_harvest_on::text, c.planted_on::text) AS "endsOn",
                      c.supplies_cost::text AS "suppliesCost"
                 FROM cycles c
                WHERE c.company_id = $1::uuid`,
              [company],
            );

            let written = 0;
            let total = 0;
            for (const cycle of cycles) {
              if (monthly > 0 || percent > 0) {
                const own = await db.rows(
                  `SELECT COALESCE(SUM(amount), 0)::numeric(19, 4)::text AS base
                     FROM cycle_expenses
                    WHERE company_id = $1::uuid AND cycle_id = $2::uuid AND overhead = false`,
                  [company, cycle.id],
                );
                const months = Math.max(daysBetween(cycle.plantedOn, cycle.endsOn), 1) / 30;
                const share =
                  monthly * months + (percent / 100) * (Number(own[0].base) + Number(cycle.suppliesCost));
                if (share > 0) {
                  await db.run(
                    `INSERT INTO cycle_expenses (company_id, cycle_id, kind, description, amount, expense_date,
                                                 overhead, overhead_month)
                          VALUES ($1::uuid, $2::uuid, 'OTHER', $3, $4::numeric, $5::date, true, $6)`,
                    [
                      company,
                      cycle.id,
                      `مصاريف عامة - الدورة ${cycle.number} - شهر ${month}`,
                      fixed(share, 4),
                      monthEnd,
                      month,
                    ],
                  );
                  written += 1;
                  total += share;
                }
              }
              await refreshCycleCost(db, company, cycle.id);
            }
            if (!(total > 0)) {
              return { item: { month, cycles: written, total: fixed(0, 4), journalNumber: '' } };
            }

            // One balanced entry for the month: the expense it used up on the
            // debit side, and what it still owes on the credit side. Nothing
            // left the cash box, so nothing is credited to cash here.
            let entry;
            try {
              entry = await postBalanced(core, {
                entryDate: monthEnd,
                description: `مصاريف عامة شهر ${month}`,
                debit: overheadAccount,
                credit: accrualAccount,
                amount: total,
              });
            } catch (error) {
              // The month's lines go with the entry they could not post.
              await db.run(
                'DELETE FROM cycle_expenses WHERE company_id = $1::uuid AND overhead AND overhead_month = $2',
                [company, month],
              );
              fail(
                `البرنامج رفض ترحيل قيد المصاريف العامة: ${error.message} ` +
                  'الإصلاح: راجع حساب «مصروفات أخرى» وحساب «مصروفات مستحقة» في دليل الحسابات، وبعدها أعد التطبيق.',
              );
            }
            await db.run(
              `INSERT INTO overhead_runs (company_id, period_month, amount, journal_number)
                    VALUES ($1::uuid, $2, $3::numeric, $4)
               ON CONFLICT (company_id, period_month)
                    DO UPDATE SET amount = EXCLUDED.amount, journal_number = EXCLUDED.journal_number`,
              [company, month, fixed(total, 4), entry.number],
            );
            return { item: { month, cycles: written, total: fixed(total, 4), journalNumber: entry.number } };
          },
        },
        {
          path: 'alerts/harvest',
          method: 'GET',
          permission: 'plugin.agriculture.cycles.read',
          handler: async ({ db, companyId }) => {
            const company = companyOf(companyId);
            const saved = (await db.rows(SETTINGS_SQL, [company]))[0] ?? null;
            const days = saved ? Number(saved.harvestAlertDays) : 0;
            const rows = await db.rows(
              `SELECT c.number AS "cycleNumber",
                      c.land_name AS "landName",
                      c.crop_name AS "cropName",
                      c.expected_harvest_on::text AS "expectedHarvestOn",
                      c.status,
                      COALESCE(c.planted_area::text, '') AS "plantedArea",
                      COALESCE(c.planted_area_unit, '') AS "plantedAreaUnit"
                 FROM cycles c
                WHERE c.company_id = $1::uuid
                  AND c.status = 'PLANTED'
                  AND c.expected_harvest_on IS NOT NULL
                  AND c.expected_harvest_on <= (CURRENT_DATE + $2::int)
                ORDER BY c.expected_harvest_on, c.number`,
              [company, days],
            );
            const today = new Date().toISOString().slice(0, 10);
            return {
              items: rows.map((row) => ({
                ...row,
                daysLeft: Math.round((Date.parse(row.expectedHarvestOn) - Date.parse(today)) / 86_400_000),
                alertDays: days,
              })),
            };
          },
        },
        {
          // Every crop beside every other, season by season: what it took, what
          // it gave, and what it left.
          //
          // Revenue is the harvested quantity at the crop's own sale price on the
          // item card - the program's figure, not a guess the add-on invents - so
          // it is what the crop would bring at today's price, and the report says
          // so. A farm that wants the money it actually took needs the invoice
          // link, which this add-on does not have yet.
          path: 'reports/seasons',
          method: 'GET',
          permission: 'plugin.agriculture.reports.read',
          handler: async ({ db, core, companyId }) => {
            const rows = await db.rows(
              `SELECT c.crop_item_id AS "cropItemId",
                      c.crop_name AS "cropName",
                      c.planted_on::text AS "plantedOn",
                      COALESCE(c.planted_area::text, '') AS "plantedArea",
                      COALESCE(c.planted_area_unit, '') AS "plantedAreaUnit",
                      c.harvested_qty::text AS "harvestedQty",
                      c.total_cost::text AS "totalCost"
                 FROM cycles c
                WHERE c.company_id = $1::uuid`,
              [companyOf(companyId)],
            );

            const company = companyOf(companyId);
            const saved = (await db.rows(SETTINGS_SQL, [company]))[0] ?? null;
            const reportUnit = saved ? saved.areaUnit : 'فدان';
            const period = saved ? saved.reportPeriod : 'ALL';

            const prices = new Map();
            const seasons = new Map();
            for (const row of rows) {
              if (!inReportPeriod(row.plantedOn, period)) continue;
              const season = Number(row.plantedOn.slice(0, 4));
              const key = `${row.cropItemId}|${season}`;
              const feddans = inReportUnit(row.plantedArea, row.plantedAreaUnit, reportUnit);
              const entry =
                seasons.get(key) ??
                {
                  cropItemId: row.cropItemId,
                  cropName: row.cropName,
                  season,
                  cycles: 0,
                  feddans: 0,
                  harvestedQty: 0,
                  totalCost: 0,
                };
              entry.cycles += 1;
              entry.feddans += feddans ?? 0;
              entry.harvestedQty += Number(row.harvestedQty);
              entry.totalCost += Number(row.totalCost);
              seasons.set(key, entry);
            }

            const items = [];
            for (const entry of seasons.values()) {
              if (!prices.has(entry.cropItemId)) {
                const item = await core.findItem(entry.cropItemId);
                prices.set(entry.cropItemId, Number(item.salePrice ?? 0));
              }
              const price = prices.get(entry.cropItemId) ?? 0;
              const revenue = entry.harvestedQty * price;
              items.push({
                cropName: entry.cropName,
                season: entry.season,
                cycles: entry.cycles,
                area: fixed(entry.feddans, 4),
                areaUnitLabel: reportUnit,
                harvestedQty: fixed(entry.harvestedQty, 4),
                yieldPerUnit: entry.feddans > 0 ? fixed(entry.harvestedQty / entry.feddans, 4) : '',
                totalCost: fixed(entry.totalCost, 4),
                costPerUnit: entry.feddans > 0 ? fixed(entry.totalCost / entry.feddans, 4) : '',
                salePrice: fixed(price, 4),
                revenue: fixed(revenue, 4),
                profit: fixed(revenue - entry.totalCost, 4),
              });
            }
            // Newest season first, and inside it the crop that left the most.
            items.sort((a, b) => b.season - a.season || Number(b.profit) - Number(a.profit));
            return { items };
          },
        },
        {
          path: 'reports/labor',
          method: 'GET',
          permission: 'plugin.agriculture.reports.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(LABOR_REPORT_SQL, [companyOf(companyId)]),
          }),
        },
        {
          path: 'reports/cycles',
          method: 'GET',
          permission: 'plugin.agriculture.reports.read',
          handler: async ({ db, companyId }) => {
            const company = companyOf(companyId);
            const saved = (await db.rows(SETTINGS_SQL, [company]))[0] ?? null;
            const reportUnit = saved ? saved.areaUnit : 'فدان';
            const period = saved ? saved.reportPeriod : 'ALL';
            const items = await db.rows(CYCLE_REPORT_SQL, [company]);
            return {
              items: items
                .filter((row) => inReportPeriod(row.plantedOn, period))
                .map((row) => {
                  const area = inReportUnit(row.plantedArea, row.plantedAreaUnit, reportUnit);
                  return {
                    ...row,
                    areaUnitLabel: reportUnit,
                    // Blank, not zero, when the cycle has no area to divide by: a
                    // zero would read as "nothing grew" instead of "not known".
                    yieldPerUnit: area ? fixed(Number(row.harvestedQty) / area, 4) : '',
                    costPerUnit: area ? fixed(Number(row.totalCost) / area, 4) : '',
                  };
                }),
            };
          },
        },
      ],
    };
  },
};
