'use strict';

/**
 * The dairy farm add-on («مزرعة الحلاب»).
 *
 * A working dairy, in the order the farm lives it: the herd and each animal's
 * card, the morning and evening milking with the milk's quality, the ration
 * that is issued off the shelf, the vaccination and the days the milk stays out
 * of the tank afterwards, the service and the calf it brings, the milk that
 * reaches the plant with what was lost on the way, what was made from it, and
 * what each outlet sold.
 *
 * Two rules shape every route below.
 *
 * The first: the add-on keeps the farm's record, and the program keeps the
 * books. Feed leaves the store through the program's own stock door, at the
 * program's own valuation; the milk that reaches the plant enters the plant's
 * store the same way, at the cost the farm's own figures give it; a product
 * enters at what it cost to make; an outlet sale is a real sales invoice with
 * the customer's balance, the tax and the printed paper. The add-on never
 * invents an entry.
 *
 * The second: the milk that must not be processed is refused before anything
 * moves, not remembered. An animal under treatment is out of the tank until its
 * withdrawal date passes, and a litre that was thrown away is recorded as
 * thrown away, so no report ever counts it as sold.
 *
 * Company separation is structural: every table carries the company and every
 * statement filters on it, so two companies on one installation never see each
 * other's animals, litres, costs or numbers.
 */

const ANIMAL_STATUS = {
  CALF: 'عجل',
  HEIFER: 'عشار لم تلد',
  PREGNANT: 'عشار',
  MILKING: 'حلّابة',
  DRY: 'جافة',
  BULL: 'فحل',
  SOLD: 'مبيع',
  DEAD: 'نافق',
};

const ACTIVE_STATUSES = ['CALF', 'HEIFER', 'PREGNANT', 'MILKING', 'DRY', 'BULL'];

const HEALTH_KINDS = {
  VACCINATION: 'تحصين',
  TREATMENT: 'علاج',
  CHECKUP: 'كشف',
  DEATH: 'نفوق',
};

const OVERHEAD_KINDS = {
  LABOR: 'عمالة',
  UTILITIES: 'كهرباء ومياه',
  VET: 'بيطري',
  TRANSPORT: 'نقل',
  OTHER: 'أخرى',
};

const DIFFERENCE_REASONS = {
  SPILL: 'انسكاب',
  FILTER: 'ترشيح',
  TEST: 'عينات واختبار',
  OTHER: 'أخرى',
};

const REJECT_REASONS = {
  MASTITIS: 'التهاب ضرع',
  ANTIBIOTIC: 'تحت مضاد حيوي',
  BLOOD: 'دم',
  OTHER: 'أخرى',
};

const SHIFTS = { AM: 'صباح', PM: 'مساء' };

const COST_BASIS = { STOCK: 'المحاسبية (حركات المخزن)', FULL: 'الكاملة (بالمصاريف العامة)' };

function text(value) {
  return value === null || value === undefined ? '' : String(value).trim();
}

function positive(value) {
  const raw = text(value);
  if (!raw) return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

function nonNegative(value) {
  const raw = text(value);
  if (!raw) return 0;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return parsed;
}

function integer(value, fallback) {
  const raw = text(value);
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) return null;
  return parsed;
}

function fixed(value, decimals) {
  return Number(value || 0).toFixed(decimals === undefined ? 4 : decimals);
}

function dateOrToday(value) {
  const raw = text(value);
  if (!raw) return new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const parsed = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return null;
  return raw;
}

function addDays(dateText, days) {
  const base = new Date(`${dateText}T00:00:00Z`);
  base.setUTCDate(base.getUTCDate() + Number(days || 0));
  return base.toISOString().slice(0, 10);
}

/** Whole days from one date to another; negative when the second is earlier. */
function daysBetween(fromText, toText) {
  const from = new Date(`${fromText}T00:00:00Z`);
  const to = new Date(`${toText}T00:00:00Z`);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return 0;
  return Math.round((to.getTime() - from.getTime()) / 86400000);
}

/** Today as YYYY-MM-DD, in the same shape the forms send. */
function todayText() {
  return new Date().toISOString().slice(0, 10);
}

function monthStart(dateText) {
  return `${dateText.slice(0, 7)}-01`;
}

function currentMonth() {
  return new Date().toISOString().slice(0, 7);
}

/** The posting accounts this add-on keeps, by the column they live in. */
const ACCOUNT_FIELDS = [
  { column: 'inventory_account', key: 'inventoryAccount', labelAr: 'حساب المخزون (اللبن الخام)' },
  { column: 'cogs_account', key: 'cogsAccount', labelAr: 'حساب تكلفة المبيعات' },
  { column: 'labor_account', key: 'laborAccount', labelAr: 'حساب العمالة' },
  { column: 'utilities_account', key: 'utilitiesAccount', labelAr: 'حساب المرافق (كهرباء ومياه)' },
  { column: 'feed_account', key: 'feedAccount', labelAr: 'حساب الأعلاف' },
  { column: 'health_account', key: 'healthAccount', labelAr: 'حساب الصحة والتحصينات' },
  { column: 'maintenance_account', key: 'maintenanceAccount', labelAr: 'حساب الصيانة' },
  { column: 'other_expense_account', key: 'otherExpenseAccount', labelAr: 'حساب مصروفات أخرى' },
  { column: 'revenue_account', key: 'revenueAccount', labelAr: 'حساب الإيراد (بيع المنافذ)' },
  { column: 'production_account', key: 'productionAccount', labelAr: 'حساب الإنتاج التام' },
  { column: 'cash_account', key: 'cashAccount', labelAr: 'حساب الدفع (النقدية أو البنك)' },
  { column: 'accrual_account', key: 'accrualAccount', labelAr: 'حساب المصروفات المستحقة' },
];

/** A month the reports show, from the request, the settings, or this month. */
function periodOf(query, settings) {
  const month = text(query && query.month) || text(settings && settings.report_month) || currentMonth();
  if (!/^\d{4}-\d{2}$/.test(month)) {
    return { month: currentMonth(), from: `${currentMonth()}-01`, to: `${currentMonth()}-31`, label: currentMonth() };
  }
  const [year, monthNumber] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return { month, from: `${month}-01`, to: `${month}-${String(lastDay).padStart(2, '0')}`, label: month };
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

    async function nextNumber(db, companyId, series, prefix) {
      const rows = await db.rows(
        `INSERT INTO number_series (company_id, name, last_value)
              VALUES ($1::uuid, $2, 1)
         ON CONFLICT (company_id, name)
              DO UPDATE SET last_value = number_series.last_value + 1
          RETURNING last_value::int AS value`,
        [companyId, series],
      );
      return `${prefix}-${String(rows[0].value).padStart(6, '0')}`;
    }

    /**
     * The stores a screen may offer, by what the program says each store is for.
     *
     * The dairy keeps a store by its Arabic name, so the choice's value is the
     * name - the same thing every dairy table already stores. `purpose` is the
     * program's own column: RAW for what the farm consumes, FINISHED for what it
     * produces. A company that has not marked a single store gets its whole list
     * back instead of an empty one, so the filter never stops the work.
     */
    async function warehouseChoices(db, companyId, purpose) {
      const rows = await db.rows(
        `SELECT w."nameAr" AS id,
                w."nameAr" || ' (' || w.code || ')' AS "nameAr",
                w."nameAr" AS "nameOnly",
                w.code
           FROM public.warehouses w
          WHERE w."companyId" = $1::uuid AND w."isActive" = true AND w."deletedAt" IS NULL
          ORDER BY w.code`,
        [companyId],
      );
      if (!purpose) return rows;
      const marked = await db.rows(
        `SELECT w."nameAr" AS name
           FROM public.warehouses w
          WHERE w."companyId" = $1::uuid AND w."isActive" = true AND w."deletedAt" IS NULL
            AND w.purpose::text = $2`,
        [companyId, purpose],
      );
      if (marked.length === 0) return rows;
      const wanted = new Set(marked.map((row) => row.name));
      return rows.filter((row) => wanted.has(row.id));
    }

    /** The farm's settings, with the defaults the add-on works by until set. */
    async function settingsOf(db, companyId) {
      const accountColumns = ACCOUNT_FIELDS.map((field) => field.column).join(', ');
      const rows = await db.rows(
        `SELECT raw_milk_item_id, raw_milk_item_name, plant_warehouse, finished_warehouse, cost_basis,
                milk_price::text AS milk_price, gestation_days, report_month,
                ${accountColumns}
           FROM settings WHERE company_id = $1::uuid`,
        [companyId],
      );
      const row = rows[0] || {};
      const accounts = {};
      for (const field of ACCOUNT_FIELDS) accounts[field.column] = text(row[field.column]);
      return {
        raw_milk_item_id: row.raw_milk_item_id || null,
        raw_milk_item_name: text(row.raw_milk_item_name),
        plant_warehouse: text(row.plant_warehouse),
        finished_warehouse: text(row.finished_warehouse),
        cost_basis: text(row.cost_basis) || 'STOCK',
        milk_price: Number(row.milk_price || 0),
        gestation_days: Number(row.gestation_days || 283),
        report_month: text(row.report_month),
        ...accounts,
      };
    }

    /**
     * The account a posting needs, or a refusal that names it.
     *
     * A farm that never picked the account cannot post, and saying which box is
     * empty is the difference between a person fixing it in a minute and a
     * person giving up on the add-on.
     */
    function accountFor(settings, column, labelAr, fail) {
      const code = text(settings[column]);
      if (!code) {
        fail(
          `مفيش حساب «${labelAr}» في إعدادات المزرعة، فمفيش ترحيل. ` +
            `الإصلاح: افتح «إعدادات المزرعة» ← «حفظ إعدادات المزرعة» واختار حساب ${labelAr}، وبعدها أعد التسجيل.`,
        );
      }
      return code;
    }

    /**
     * The account the farm pays from, and the box that holds it.
     *
     * The program's balance guard reads a box's own balance, not an account's.
     * An account with no box bound to it is an account nothing guards, so a
     * payment needs both: the account in the settings, and a box on that
     * account.
     */
    async function payingAccountFor(core, settings, column, labelAr, fail) {
      const code = accountFor(settings, column, labelAr, fail);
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

    /** One balanced entry: what the farm spent, and where it came from. */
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

    async function animalByTag(db, companyId, tag, fail) {
      const wanted = text(tag);
      if (!wanted) fail('رقم الرأس مطلوب. الإصلاح: اختر الرأس من القائمة أو اكتب رقمه زي ما هو في القطيع.');
      const rows = await db.rows(
        `SELECT id, tag, name_ar, breed, sex, status, birth_date::text AS birth_date, dam_tag, weight_kg::text AS weight_kg
           FROM animals WHERE company_id = $1::uuid AND lower(btrim(tag)) = lower(btrim($2))`,
        [companyId, wanted],
      );
      if (rows.length === 0) {
        fail(
          `مفيش رأس بالرقم «${wanted}» في القطيع. الإصلاح: سجّل الرأس الأول من «القطيع» ← «رأس جديد»، أو راجع الرقم.`,
        );
      }
      return rows[0];
    }

    /**
     * How many litres of milk the farm produced in a period: what was milked,
     * less what was thrown away, less the milk of an animal under treatment.
     *
     * The antibiotic flag is set from the treatment's withdrawal date when the
     * milking is recorded, so this is a plain sum rather than a second guess.
     */
    async function litersProduced(db, companyId, from, to) {
      const rows = await db.rows(
        `SELECT COALESCE(SUM(quantity_l - rejected_l), 0)::numeric(19, 4)::text AS liters
           FROM milkings
          WHERE company_id = $1::uuid
            AND milk_date BETWEEN $2::date AND $3::date
            AND antibiotic = false`,
        [companyId, from, to],
      );
      return Number(rows[0].liters || 0);
    }

    /** Feed and medicine that moved through the store in a period, at the program's value. */
    async function stockCostOf(db, companyId, from, to) {
      const rows = await db.rows(
        `SELECT (SELECT COALESCE(SUM(l.total_cost), 0) FROM feed_issue_lines l
                  JOIN feed_issues i ON i.id = l.issue_id AND i.company_id = l.company_id
                 WHERE i.company_id = $1::uuid AND i.issue_date BETWEEN $2::date AND $3::date)::numeric(19, 4)::text AS feed,
                (SELECT COALESCE(SUM(h.stock_cost), 0) FROM health_events h
                 WHERE h.company_id = $1::uuid AND h.event_date BETWEEN $2::date AND $3::date)::numeric(19, 4)::text AS health`,
        [companyId, from, to],
      );
      const row = rows[0] || {};
      return { feed: Number(row.feed || 0), health: Number(row.health || 0) };
    }

    /** The vet's money on top of the medicine that came off the shelf. */
    async function otherHealthCostOf(db, companyId, from, to) {
      const rows = await db.rows(
        `SELECT COALESCE(SUM(other_cost), 0)::numeric(19, 4)::text AS total
           FROM health_events
          WHERE company_id = $1::uuid AND event_date BETWEEN $2::date AND $3::date`,
        [companyId, from, to],
      );
      return Number(rows[0].total || 0);
    }

    /** What the farm paid in money over a period: labour, utilities, the vet, transport. */
    async function overheadCostOf(db, companyId, from, to) {
      const rows = await db.rows(
        `SELECT COALESCE(SUM(amount), 0)::numeric(19, 4)::text AS total
           FROM overhead_costs
          WHERE company_id = $1::uuid AND period_from <= $3::date AND period_to >= $2::date`,
        [companyId, from, to],
      );
      return Number(rows[0].total || 0);
    }

    /**
     * The two costs of a litre over a period.
     *
     * `stock` is what the books already carry - feed and medicine that left the
     * store - and it is the figure the plant's store is loaded with by default,
     * so inventory ties to the ledger. `full` adds the farm's own overhead,
     * which is the figure the owner prices against. Keeping both is the only
     * honest way to answer "what does a litre cost" without either lying to the
     * books or hiding the labour.
     */
    async function costPerLiter(db, companyId, from, to) {
      const liters = await litersProduced(db, companyId, from, to);
      const stock = await stockCostOf(db, companyId, from, to);
      const other = await otherHealthCostOf(db, companyId, from, to);
      const overhead = await overheadCostOf(db, companyId, from, to);
      // What the books already carry: the feed and the medicine that left the
      // store. The vet's money and the farm's overhead are the farm's own
      // figures - real costs, but not costs this add-on can prove the ledger
      // has expensed - so they belong to the full figure only.
      const stockTotal = stock.feed + stock.health;
      const fullTotal = stockTotal + other + overhead;
      return {
        liters,
        feed: stock.feed,
        health: stock.health + other,
        healthStock: stock.health,
        healthOther: other,
        overhead,
        stockTotal,
        fullTotal,
        stockPerLiter: liters > 0 ? stockTotal / liters : 0,
        fullPerLiter: liters > 0 ? fullTotal / liters : 0,
      };
    }

    /** The label a stored code is shown by, falling back to the code itself. */
    function label(map, value) {
      const key = text(value);
      return map[key] || key;
    }

    function yesNo(value) {
      return value ? 'نعم' : 'لا';
    }

    /** An optional number: absent stays absent, and a value the farm cannot mean is refused, not read as zero. */
function optionalNumber(value, labelAr, fail) {
  const raw = text(value);
  if (!raw) return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    fail(`${labelAr} لازم يكون رقم صفر أو أكبر. راجع الرقم وأعد المحاولة.`);
  }
  return parsed;
}

/** A stock movement the program refused is the add-on's refusal too, in Arabic. */
    function stockRefusal(error, what) {
      return `${what}: ${error && error.message ? error.message : 'البرنامج رفض حركة المخزون.'}`;
    }

    /** An outlet by the name the farm knows it by, or a refusal that says what to do. */
    async function outletByName(db, companyId, name, fail) {
      const wanted = text(name);
      if (!wanted) fail('المنفذ مطلوب. الإصلاح: اختر المنفذ من القائمة.');
      const rows = await db.rows(
        `SELECT id, name_ar, customer_id, customer_name, warehouse FROM outlets
          WHERE company_id = $1::uuid AND lower(btrim(name_ar)) = lower(btrim($2)) AND is_active`,
        [companyId, wanted],
      );
      if (rows.length === 0) {
        fail(`مفيش منفذ مفعّل بالاسم «${wanted}». الإصلاح: سجّله من «منافذ البيع» ← «منفذ جديد».`);
      }
      return rows[0];
    }

    const ANIMAL_LIST_SQL = `
      SELECT a.tag,
             COALESCE(a.name_ar, '') AS "nameAr",
             COALESCE(a.breed, '') AS breed,
             a.status,
             CASE a.status
               WHEN 'CALF' THEN 'عجل'
               WHEN 'HEIFER' THEN 'عشار لم تلد'
               WHEN 'PREGNANT' THEN 'عشار'
               WHEN 'MILKING' THEN 'حلّابة'
               WHEN 'DRY' THEN 'جافة'
               WHEN 'BULL' THEN 'فحل'
               WHEN 'SOLD' THEN 'مبيع'
               ELSE 'نافق'
             END AS "statusLabel",
             COALESCE(a.birth_date::text, '') AS "birthDate",
             CASE WHEN a.birth_date IS NULL THEN 0
                  ELSE floor((CURRENT_DATE - a.birth_date) / 30.44)::int
             END AS "ageMonths",
             COALESCE(a.weight_kg::text, '') AS "weightKg",
             COALESCE(a.dam_tag, '') AS "damTag",
             COALESCE((SELECT max(m.milk_date)::text FROM milkings m WHERE m.animal_id = a.id), '') AS "lastMilkDate"
        FROM animals a
       WHERE a.company_id = $1::uuid
       ORDER BY a.tag`;

    const MILK_LIST_SQL = `
      SELECT m.milk_date::text AS "milkDate",
             m.shift,
             CASE m.shift WHEN 'AM' THEN 'صباح' ELSE 'مساء' END AS "shiftLabel",
             m.animal_tag AS "animalTag",
             m.quantity_l::text AS "quantityL",
             m.rejected_l::text AS "rejectedL",
             CASE m.reject_reason
               WHEN 'MASTITIS' THEN 'التهاب ضرع'
               WHEN 'ANTIBIOTIC' THEN 'تحت مضاد حيوي'
               WHEN 'BLOOD' THEN 'دم'
               WHEN 'OTHER' THEN 'أخرى'
               ELSE ''
             END AS "rejectLabel",
             COALESCE(m.fat_pct::text, '') AS "fatPct",
             COALESCE(m.protein_pct::text, '') AS "proteinPct",
             CASE WHEN m.antibiotic THEN 'نعم' ELSE 'لا' END AS "antibioticLabel",
             COALESCE(m.milked_by, '') AS "milkedBy"
        FROM milkings m
       WHERE m.company_id = $1::uuid
       ORDER BY m.milk_date DESC, m.shift DESC, m.animal_tag`;

    const RATION_LIST_SQL = `
      SELECT r.name_ar AS "nameAr",
             (SELECT COUNT(*)::int FROM ration_lines l WHERE l.ration_id = r.id) AS "linesCount",
             COALESCE((
               SELECT SUM(l.qty_per_head * COALESCE((
                        SELECT f.unit_cost FROM feed_issue_lines f
                         WHERE f.item_id = l.item_id
                         ORDER BY f.id DESC LIMIT 1), 0))
                 FROM ration_lines l WHERE l.ration_id = r.id), 0)::numeric(19, 4)::text AS "costPerHead",
             CASE WHEN r.is_active THEN 'مفعّلة' ELSE 'موقوفة' END AS "isActiveLabel",
             COALESCE(r.notes, '') AS notes
        FROM rations r
       WHERE r.company_id = $1::uuid
       ORDER BY r.name_ar`;

    const RATION_LINE_LIST_SQL = `
      SELECT r.name_ar AS "rationName",
             l.item_name AS "itemName",
             l.qty_per_head::text AS "qtyPerHead",
             COALESCE(l.unit, '') AS unit,
             COALESCE((SELECT f.unit_cost FROM feed_issue_lines f
                        WHERE f.item_id = l.item_id ORDER BY f.id DESC LIMIT 1), 0)::numeric(19, 4)::text AS "itemCost",
             (l.qty_per_head * COALESCE((SELECT f.unit_cost FROM feed_issue_lines f
                        WHERE f.item_id = l.item_id ORDER BY f.id DESC LIMIT 1), 0))::numeric(19, 4)::text AS "lineCost"
        FROM ration_lines l
        JOIN rations r ON r.id = l.ration_id AND r.company_id = l.company_id
       WHERE l.company_id = $1::uuid
       ORDER BY r.name_ar, l.item_name`;

    const FEED_ISSUE_LIST_SQL = `
      SELECT i.number,
             i.issue_date::text AS "issueDate",
             i.ration_name AS "rationName",
             COALESCE(i.animal_tag, 'القطيع') AS "animalTag",
             i.heads,
             i.total_cost::text AS "totalCost",
             COALESCE(i.stock_document, '') AS "stockDocument"
        FROM feed_issues i
       WHERE i.company_id = $1::uuid
       ORDER BY i.issue_date DESC, i.number DESC`;

    return {
      routes: [
        // ------------------------------------------------------------------
        // Choices the forms read their pickers from
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'choices/animals',
          permission: 'plugin.dairy.herd.read',
          handler: async ({ db, companyId }) => {
            const rows = await db.rows(
              `SELECT tag AS id,
                      CASE WHEN COALESCE(name_ar, '') = '' THEN tag ELSE tag || ' — ' || name_ar END AS "nameAr"
                 FROM animals
                WHERE company_id = $1::uuid AND status NOT IN ('SOLD', 'DEAD')
                ORDER BY tag`,
              [companyOf(companyId)],
            );
            return { items: rows };
          },
        },
        {
          method: 'GET',
          path: 'choices/rations',
          permission: 'plugin.dairy.feed.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(
              `SELECT name_ar AS id, name_ar AS "nameAr" FROM rations
                WHERE company_id = $1::uuid AND is_active ORDER BY name_ar`,
              [companyOf(companyId)],
            ),
          }),
        },
        {
          method: 'GET',
          path: 'choices/accounts',
          permission: 'plugin.dairy.settings.manage',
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
              [companyId],
            ),
          }),
        },
        {
          method: 'GET',
          path: 'choices/cash-accounts',
          permission: 'plugin.dairy.settings.manage',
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
              [companyId],
            ),
          }),
        },
        {
          method: 'GET',
          path: 'choices/warehouses',
          permission: 'plugin.dairy.settings.manage',
          handler: async ({ db, companyId }) => ({
            items: await warehouseChoices(db, companyOf(companyId), null),
          }),
        },
        {
          // The stores feed and supplies leave from: the raw-materials ones, so
          // whoever issues feed is never offered the store the milk waits in.
          method: 'GET',
          path: 'choices/raw-warehouses',
          permission: 'plugin.dairy.settings.manage',
          handler: async ({ db, companyId }) => ({
            items: await warehouseChoices(db, companyOf(companyId), 'RAW'),
          }),
        },
        {
          // The stores a production may land in: the finished-goods ones. A farm
          // that has not marked any gets its whole list, so the mandatory choice
          // can still be made.
          method: 'GET',
          path: 'choices/finished-warehouses',
          permission: 'plugin.dairy.settings.manage',
          handler: async ({ db, companyId }) => ({
            items: await warehouseChoices(db, companyOf(companyId), 'FINISHED'),
          }),
        },
        {
          method: 'GET',
          path: 'choices/outlets',
          permission: 'plugin.dairy.outlets.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(
              `SELECT name_ar AS id, name_ar AS "nameAr" FROM outlets
                WHERE company_id = $1::uuid AND is_active ORDER BY name_ar`,
              [companyOf(companyId)],
            ),
          }),
        },

        // ------------------------------------------------------------------
        // The herd
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'animals',
          permission: 'plugin.dairy.herd.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(ANIMAL_LIST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'POST',
          path: 'animals',
          permission: 'plugin.dairy.herd.manage',
          handler: async ({ db, body, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const tag = text(body && body.tag);
            const sex = text(body && body.sex) || 'F';
            const status = text(body && body.status) || 'CALF';
            const birthDate = body && body.birthDate ? dateOrToday(body.birthDate) : null;
            const entryDate = dateOrToday(body && body.entryDate);
            const weight = positive(body && body.weightKg);

            if (!tag) fail('رقم الرأس مطلوب — ده الرقم اللي بيتكتب على الودنة وكل الشاشات بتنادي الرأس بيه.');
            if (!Object.prototype.hasOwnProperty.call(ANIMAL_STATUS, status)) {
              fail(`الحالة «${status}» مش من حالات القطيع. الإصلاح: اختر حالة من القائمة.`);
            }
            if (!['F', 'M'].includes(sex)) fail('النوع لازم يكون أنثى أو ذكر.');
            if (body && body.birthDate && !birthDate) fail('تاريخ الميلاد لازم يكون بالشكل YYYY-MM-DD.');
            if (!entryDate) fail('تاريخ الدخول للقطيع لازم يكون بالشكل YYYY-MM-DD.');
            // A date after today makes the age negative and the reports wrong.
            if (birthDate && daysBetween(birthDate, todayText()) < 0) {
              fail(
                `تاريخ الميلاد (${birthDate}) بعد النهاردة. الإصلاح: صحّح التاريخ أو سيب الخانة فاضية.`,
              );
            }
            if (daysBetween(entryDate, todayText()) < 0) {
              fail(
                `تاريخ الدخول للقطيع (${entryDate}) بعد النهاردة. الإصلاح: صحّح التاريخ — تاريخ مستقبلي بيخلي عمر الرأس سالب.`,
              );
            }
            if (birthDate && daysBetween(birthDate, entryDate) < 0) {
              fail(
                `تاريخ الميلاد (${birthDate}) بعد تاريخ الدخول للقطيع (${entryDate}). الإصلاح: راجع التاريخين.`,
              );
            }

            const existing = await db.rows(
              'SELECT 1 FROM animals WHERE company_id = $1::uuid AND lower(btrim(tag)) = lower(btrim($2))',
              [company, tag],
            );
            if (existing.length > 0) {
              fail(`فيه رأس بالرقم «${tag}» مسجل بالفعل. الإصلاح: افتح كارت الرأس من القطيع، أو استخدم رقماً مختلفاً.`);
            }
            const rows = await db.rows(
              `INSERT INTO animals (company_id, tag, name_ar, breed, sex, birth_date, dam_tag, sire, status,
                                    weight_kg, entry_date, notes, created_by)
                    VALUES ($1::uuid, $2, $3, $4, $5, $6::date, $7, $8, $9, $10::numeric, $11::date, $12, $13::uuid)
                 RETURNING id, tag, status`,
              [
                company, tag, text(body && body.nameAr) || null, text(body && body.breed) || null, sex,
                birthDate, text(body && body.damTag) || null, text(body && body.sire) || null, status,
                weight === null ? null : fixed(weight, 2), entryDate, text(body && body.notes) || null,
                user?.userId ?? null,
              ],
            );
            await db.run(
              `INSERT INTO animal_events (company_id, animal_id, animal_tag, kind, to_status, weight_kg, event_date, notes, created_by)
                    VALUES ($1::uuid, $2::uuid, $3, 'STATUS', $4, $5::numeric, $6::date, $7, $8::uuid)`,
              [company, rows[0].id, tag, status, weight === null ? null : fixed(weight, 2), entryDate,
               'دخول القطيع', user?.userId ?? null],
            );
            logger.log(`animal ${tag} added in company ${company}`);
            return { item: { tag, status } };
          },
        },
        {
          method: 'POST',
          path: 'animals/status',
          permission: 'plugin.dairy.herd.manage',
          handler: async ({ db, body, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const animal = await animalByTag(db, company, body && body.animalTag, fail);
            const status = text(body && body.status);
            const eventDate = dateOrToday(body && body.eventDate);
            const weight = positive(body && body.weightKg);
            if (!Object.prototype.hasOwnProperty.call(ANIMAL_STATUS, status)) {
              fail('الحالة الجديدة لازم تكون من حالات القطيع (عجل، عشار، حلّابة، جافة، فحل، مبيع، نافق).');
            }
            if (!eventDate) fail('تاريخ النقل لازم يكون بالشكل YYYY-MM-DD.');
            if (status === animal.status) {
              fail(`الرأس «${animal.tag}» بالفعل في حالة «${label(ANIMAL_STATUS, status)}». مفيش حاجة تتغير.`);
            }
            const exitDate = status === 'SOLD' || status === 'DEAD' ? eventDate : null;
            await db.run(
              `UPDATE animals SET status = $3, weight_kg = COALESCE($4::numeric, weight_kg),
                                  exit_date = COALESCE($5::date, exit_date),
                                  exit_reason = CASE WHEN $5::date IS NULL THEN exit_reason ELSE $6 END
                WHERE company_id = $1::uuid AND id = $2::uuid`,
              [company, animal.id, status, weight === null ? null : fixed(weight, 2), exitDate,
               status === 'SOLD' ? 'بيع' : status === 'DEAD' ? 'نفوق' : null],
            );
            await db.run(
              `INSERT INTO animal_events (company_id, animal_id, animal_tag, kind, from_status, to_status, weight_kg, event_date, notes, created_by)
                    VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7::numeric, $8::date, $9, $10::uuid)`,
              [company, animal.id, animal.tag, status === 'DEAD' ? 'DEATH' : status === 'SOLD' ? 'SALE' : 'STATUS',
               animal.status, status, weight === null ? null : fixed(weight, 2), eventDate,
               text(body && body.notes) || null, user?.userId ?? null],
            );
            logger.log(`animal ${animal.tag} moved to ${status} in company ${company}`);
            return { item: { tag: animal.tag, status, statusLabel: label(ANIMAL_STATUS, status) } };
          },
        },

        // ------------------------------------------------------------------
        // Milking
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'milkings',
          permission: 'plugin.dairy.milk.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(MILK_LIST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'POST',
          path: 'milkings',
          permission: 'plugin.dairy.milk.manage',
          handler: async ({ db, body, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const animal = await animalByTag(db, company, body && body.animalTag, fail);
            const shift = text(body && body.shift);
            const milkDate = dateOrToday(body && body.milkDate);
            const quantity = positive(body && body.quantityL);
            const rejected = optionalNumber(body && body.rejectedL, 'الكمية المرفوضة', fail) ?? 0;
            const fatRaw = text(body && body.fatPct);
            const proteinRaw = text(body && body.proteinPct);
            const fat = fatRaw ? positive(fatRaw) : null;
            const protein = proteinRaw ? positive(proteinRaw) : null;
            const rejectReason = text(body && body.rejectReason);

            if (animal.status === 'DEAD' || animal.status === 'SOLD') {
              fail(`الرأس «${animal.tag}» ${animal.status === 'DEAD' ? 'نافق' : 'مبيع'}، فمش ممكن يتسجل له حلب.`);
            }
            if (!SHIFTS[shift]) fail('الوردية لازم تكون صباح (AM) أو مساء (PM).');
            if (!milkDate) fail('تاريخ الحلب لازم يكون بالشكل YYYY-MM-DD.');
            if (daysBetween(milkDate, todayText()) < 0) {
              fail(
                `تاريخ الحلب (${milkDate}) بعد النهاردة. الإصلاح: سجّل حلب النهاردة أو قبله — الحلب المستقبلي بيفتح تقارير غلط.`,
              );
            }
            if (quantity === null) fail('كمية الحلب لازم تكون رقم أكبر من صفر.');
            if (rejected === null) fail('الكمية المرفوضة لازم تكون رقم صفر أو أكبر.');
            if (rejected > quantity) fail('الكمية المرفوضة أكبر من الكمية المحلوبة. راجع الأرقام وأعد التسجيل.');
            if (rejectReason && !REJECT_REASONS[rejectReason]) {
              fail('سبب الرفض لازم يكون: التهاب ضرع، تحت مضاد حيوي، دم، أو أخرى.');
            }
            if (fatRaw && fat === null) fail('نسبة الدهن لازم تكون رقم أكبر من صفر (أو تسيبها فاضية).');
            if (proteinRaw && protein === null) fail('نسبة البروتين لازم تكون رقم أكبر من صفر (أو تسيبها فاضية).');

            // Milk of an animal under treatment never enters the tank, whether
            // or not the person remembered to tick the box.
            const withdrawal = await db.rows(
              `SELECT withdrawal_until::text AS "withdrawalUntil", product
                 FROM health_events
                WHERE company_id = $1::uuid AND animal_id = $2::uuid
                  AND withdrawal_until IS NOT NULL AND withdrawal_until >= $3::date
                ORDER BY withdrawal_until DESC LIMIT 1`,
              [company, animal.id, milkDate],
            );
            const underWithdrawal = withdrawal.length > 0;
            const antibiotic = Boolean(body && body.antibiotic) || rejectReason === 'ANTIBIOTIC' || underWithdrawal;

            const rows = await db.rows(
              `INSERT INTO milkings (company_id, animal_id, animal_tag, milk_date, shift, quantity_l, rejected_l,
                                     reject_reason, fat_pct, protein_pct, antibiotic, milked_by, notes, created_by)
                    VALUES ($1::uuid, $2::uuid, $3, $4::date, $5, $6::numeric, $7::numeric, $8,
                            $9::numeric, $10::numeric, $11, $12, $13, $14::uuid)
               ON CONFLICT (company_id, animal_id, milk_date, shift)
               DO UPDATE SET quantity_l = EXCLUDED.quantity_l,
                             rejected_l = EXCLUDED.rejected_l,
                             reject_reason = EXCLUDED.reject_reason,
                             fat_pct = EXCLUDED.fat_pct,
                             protein_pct = EXCLUDED.protein_pct,
                             antibiotic = EXCLUDED.antibiotic,
                             milked_by = EXCLUDED.milked_by,
                             notes = EXCLUDED.notes
                 RETURNING id, quantity_l::text AS "quantityL", rejected_l::text AS "rejectedL"`,
              [
                company, animal.id, animal.tag, milkDate, shift, fixed(quantity, 3), fixed(rejected, 3),
                rejectReason || null, fat === null ? null : fixed(fat, 2), protein === null ? null : fixed(protein, 2),
                antibiotic, text(body && body.milkedBy) || null, text(body && body.notes) || null,
                user?.userId ?? null,
              ],
            );
            if (antibiotic && animal.status === 'MILKING' && underWithdrawal) {
              logger.log(`milk of ${animal.tag} kept out of the tank: withdrawal until ${withdrawal[0].withdrawalUntil}`);
            }
            return {
              item: {
                animalTag: animal.tag,
                milkDate,
                shift,
                quantityL: rows[0].quantityL,
                rejectedL: rows[0].rejectedL,
                antibiotic: yesNo(antibiotic),
                withdrawalUntil: underWithdrawal ? withdrawal[0].withdrawalUntil : '',
              },
            };
          },
        },

        // ------------------------------------------------------------------
        // Feeding
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'rations',
          permission: 'plugin.dairy.feed.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(RATION_LIST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'POST',
          path: 'rations',
          permission: 'plugin.dairy.feed.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const nameAr = text(body && body.nameAr);
            if (!nameAr) fail('اسم العليقة مطلوب.');
            const existing = await db.rows(
              'SELECT 1 FROM rations WHERE company_id = $1::uuid AND lower(btrim(name_ar)) = lower(btrim($2))',
              [company, nameAr],
            );
            if (existing.length > 0) fail(`فيه عليقة بالاسم «${nameAr}» بالفعل. الإصلاح: افتحها من «مكونات العليقة» وأضف لها المكونات.`);
            // The components can come with the ration, from one screen and one
            // save: a ration entered without its feed is a name and nothing to
            // issue, and adding it later is a screen per component.
            const components = Array.isArray(body && body.components) ? body.components : [];
            const prepared = [];
            for (const line of components) {
              const itemId = text(line && line.itemId);
              const qty = positive(line && line.qtyPerHead);
              if (!itemId) fail('كل سطر في مكوّنات العليقة لازم يكون فيه صنف.');
              if (qty === null) fail('كمية كل مكوّن للرأس في اليوم لازم تكون رقم أكبر من صفر.');
              const item = await core.findItem(itemId);
              prepared.push({ item, qty, unit: text(line && line.unit) || item.unit || null });
            }
            const rows = await db.rows(
              `INSERT INTO rations (company_id, name_ar, notes, created_by)
                    VALUES ($1::uuid, $2, $3, $4::uuid) RETURNING id, name_ar AS "nameAr"`,
              [company, nameAr, text(body && body.notes) || null, user?.userId ?? null],
            );
            for (const line of prepared) {
              await db.run(
                `INSERT INTO ration_lines (company_id, ration_id, item_id, item_code, item_name, qty_per_head, unit, created_by)
                      VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::numeric, $7, $8::uuid)
                 ON CONFLICT (company_id, ration_id, item_id)
                 DO UPDATE SET qty_per_head = EXCLUDED.qty_per_head, unit = EXCLUDED.unit`,
                [company, rows[0].id, line.item.id, line.item.code, line.item.nameAr,
                 fixed(line.qty, 4), line.unit, user?.userId ?? null],
              );
            }
            return { item: { ...rows[0], components: prepared.length } };
          },
        },
        {
          method: 'GET',
          path: 'rations/lines',
          permission: 'plugin.dairy.feed.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(RATION_LINE_LIST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'POST',
          path: 'rations/lines',
          permission: 'plugin.dairy.feed.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const rationName = text(body && body.rationName);
            const qtyPerHead = positive(body && body.qtyPerHead);
            if (!rationName) fail('العليقة مطلوبة. الإصلاح: اختر العليقة من القائمة.');
            if (qtyPerHead === null) fail('كمية المكون للرأس في اليوم لازم تكون رقم أكبر من صفر.');

            const rations = await db.rows(
              'SELECT id, name_ar FROM rations WHERE company_id = $1::uuid AND lower(btrim(name_ar)) = lower(btrim($2))',
              [company, rationName],
            );
            if (rations.length === 0) {
              fail(`مفيش عليقة بالاسم «${rationName}». الإصلاح: اعمل العليقة الأول من «العليقة» ← «عليقة جديدة».`);
            }
            const item = await core.findItem(text(body && body.itemId));
            const rows = await db.rows(
              `INSERT INTO ration_lines (company_id, ration_id, item_id, item_code, item_name, qty_per_head, unit, created_by)
                    VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::numeric, $7, $8::uuid)
               ON CONFLICT (company_id, ration_id, item_id)
               DO UPDATE SET qty_per_head = EXCLUDED.qty_per_head, unit = EXCLUDED.unit
                 RETURNING qty_per_head::text AS "qtyPerHead"`,
              [company, rations[0].id, item.id, item.code, item.nameAr, fixed(qtyPerHead, 4),
               text(body && body.unit) || item.unit || null, user?.userId ?? null],
            );
            return { item: { rationName: rations[0].name_ar, itemName: item.nameAr, qtyPerHead: rows[0].qtyPerHead } };
          },
        },
        {
          method: 'GET',
          path: 'feed-issues',
          permission: 'plugin.dairy.feed.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(FEED_ISSUE_LIST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'POST',
          path: 'feed-issues',
          permission: 'plugin.dairy.feed.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const rationName = text(body && body.rationName);
            const issueDate = dateOrToday(body && body.issueDate);
            const headsRaw = integer(body && body.heads, 1);
            const animalTag = text(body && body.animalTag);
            if (!rationName) fail('العليقة مطلوبة.');
            if (!issueDate) fail('تاريخ الصرف لازم يكون بالشكل YYYY-MM-DD.');
            if (headsRaw === null || headsRaw <= 0) fail('عدد الرؤوس لازم يكون رقم صحيح أكبر من صفر.');

            const rations = await db.rows(
              'SELECT id, name_ar FROM rations WHERE company_id = $1::uuid AND lower(btrim(name_ar)) = lower(btrim($2))',
              [company, rationName],
            );
            if (rations.length === 0) fail(`مفيش عليقة بالاسم «${rationName}».`);
            const ration = rations[0];

            const lines = await db.rows(
              `SELECT item_id, item_code, item_name, qty_per_head::text AS "qtyPerHead"
                 FROM ration_lines WHERE company_id = $1::uuid AND ration_id = $2::uuid ORDER BY item_name`,
              [company, ration.id],
            );
            if (lines.length === 0) {
              fail(`العليقة «${rationName}» مفيهاش مكونات، فمفيش حاجة تتصرف من المخزن. الإصلاح: أضف مكوناتها من «مكونات العليقة».`);
            }

            let animal = null;
            let heads = headsRaw;
            if (animalTag) {
              animal = await animalByTag(db, company, animalTag, fail);
              heads = 1;
            }

            let warehouseId;
            if (text(body && body.warehouse)) {
              const warehouse = await core.findWarehouse(text(body && body.warehouse));
              warehouseId = warehouse.id;
            }

            // Both accounts are checked before anything leaves the shelf: a
            // farm that never picked one learns it now, with nothing half-done.
            const feedSettings = await settingsOf(db, company);
            const feedAccount = accountFor(feedSettings, 'feed_account', 'الأعلاف', fail);
            const feedInventory = accountFor(feedSettings, 'inventory_account', 'المخزون', fail);

            const number = await nextNumber(db, company, 'feed-issue', 'FD');
            const created = await db.rows(
              `INSERT INTO feed_issues (company_id, number, ration_id, ration_name, animal_id, animal_tag, heads,
                                        issue_date, warehouse, notes, created_by)
                    VALUES ($1::uuid, $2, $3::uuid, $4, $5::uuid, $6, $7, $8::date, $9, $10, $11::uuid)
                 RETURNING id`,
              [company, number, ration.id, ration.name_ar, animal ? animal.id : null, animal ? animal.tag : null,
               heads, issueDate, text(body && body.warehouse) || null, text(body && body.notes) || null,
               user?.userId ?? null],
            );
            const issueId = created[0].id;

            const wanted = lines.map((line) => ({
              itemId: line.item_id,
              code: line.item_code,
              name: line.item_name,
              qty: Number(line.qtyPerHead) * heads,
            }));

            let moved;
            try {
              moved = await core.adjustStock({
                documentDate: issueDate,
                reason: `صرف عليقة ${ration.name_ar}${animal ? ` — الرأس ${animal.tag}` : ` — ${heads} رأس`}`,
                reclass: 'none',
                idempotencyKey: `dairy:feed:${company}:${issueId}`,
                ...(warehouseId ? { warehouseId } : {}),
                lines: wanted.map((line) => ({ itemId: line.itemId, quantity: fixed(-line.qty, 4) })),
              });
            } catch (error) {
              await db.run('DELETE FROM feed_issues WHERE company_id = $1::uuid AND id = $2::uuid', [company, issueId]);
              fail(
                stockRefusal(
                  error,
                  `البرنامج رفض صرف العليقة «${ration.name_ar}» من المخزن، فمفيش حاجة اتسجلت`,
                ),
              );
            }

            const byItem = new Map((moved.lines || []).map((line) => [String(line.itemId), line]));
            let total = 0;
            for (const line of wanted) {
              const result = byItem.get(String(line.itemId));
              const unitCost = Number(result ? result.unitCost : 0);
              const totalCost = Math.abs(Number(result ? result.totalCost : 0));
              total += totalCost;
              await db.run(
                `INSERT INTO feed_issue_lines (company_id, issue_id, item_id, item_code, item_name, qty, unit_cost, total_cost)
                      VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::numeric, $7::numeric, $8::numeric)`,
                [company, issueId, line.itemId, line.code || null, line.name, fixed(line.qty, 4),
                 fixed(unitCost, 4), fixed(totalCost, 4)],
              );
            }
            await db.run(
              `UPDATE feed_issues SET total_cost = $3::numeric, stock_document_id = $4::uuid, stock_document = $5
                WHERE company_id = $1::uuid AND id = $2::uuid`,
              [company, issueId, fixed(total, 4), moved.documentId, moved.documentNumber],
            );
            // The ration left the shelf at the program's own valuation: that
            // cost is the farm's feed expense, and the store is where it came
            // from.
            if (total > 0) {
              await postBalanced(core, {
                entryDate: issueDate,
                description: `صرف عليقة ${ration.name_ar} — ${number}`,
                debit: feedAccount,
                credit: feedInventory,
                amount: total,
              });
            }
            logger.log(`feed ${ration.name_ar} issued (${number}) in company ${company}`);
            return {
              item: {
                number,
                rationName: ration.name_ar,
                issueDate,
                heads,
                animalTag: animal ? animal.tag : '',
                totalCost: fixed(total, 4),
                stockDocument: moved.documentNumber,
              },
            };
          },
        },

        // ------------------------------------------------------------------
        // Health
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'health',
          permission: 'plugin.dairy.health.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(
              `SELECT animal_tag AS "animalTag",
                      event_date::text AS "eventDate",
                      kind,
                      CASE kind
                        WHEN 'VACCINATION' THEN 'تحصين'
                        WHEN 'TREATMENT' THEN 'علاج'
                        WHEN 'CHECKUP' THEN 'كشف'
                        ELSE 'نفوق'
                      END AS "kindLabel",
                      COALESCE(product, '') AS product,
                      COALESCE(dose, '') AS dose,
                      COALESCE(withdrawal_until::text, '') AS "withdrawalUntil",
                      COALESCE(next_due_date::text, '') AS "nextDueDate",
                      (stock_cost + other_cost)::numeric(19, 4)::text AS "totalCost",
                      COALESCE(vet, '') AS vet
                 FROM health_events
                WHERE company_id = $1::uuid
                ORDER BY event_date DESC, animal_tag`,
              [companyOf(companyId)],
            ),
          }),
        },
        {
          method: 'POST',
          path: 'health',
          permission: 'plugin.dairy.health.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const animal = await animalByTag(db, company, body && body.animalTag, fail);
            const kind = text(body && body.kind);
            const eventDate = dateOrToday(body && body.eventDate);
            const withdrawalDays = integer(body && body.withdrawalDays, 0);
            const otherCost = optionalNumber(body && body.otherCost, 'التكلفة البيطرية', fail) ?? 0;
            const nextDueDate = body && body.nextDueDate ? dateOrToday(body.nextDueDate) : null;

            if (!HEALTH_KINDS[kind]) fail('نوع الحالة الصحية لازم يكون: تحصين، علاج، كشف، أو نفوق.');
            if (!eventDate) fail('تاريخ الحالة الصحية لازم يكون بالشكل YYYY-MM-DD.');
            if (withdrawalDays === null) fail('فترة سحب اللبن لازم تكون عدد أيام صفر أو أكبر.');
            if (body && body.nextDueDate && !nextDueDate) fail('الموعد القادم لازم يكون بالشكل YYYY-MM-DD.');

            const withdrawalUntil = withdrawalDays > 0 ? addDays(eventDate, withdrawalDays) : null;

            // The health record goes in first, so the medicine that leaves the
            // shelf afterwards names this record and a retry can never issue it
            // twice; if the store refuses, the record goes with it.
            let itemId = null;
            let itemName = null;
            if (text(body && body.itemId)) {
              const item = await core.findItem(text(body && body.itemId));
              itemId = item.id;
              itemName = item.nameAr;
            }
            const created = await db.rows(
              `INSERT INTO health_events (company_id, animal_id, animal_tag, kind, event_date, product, item_id, item_name,
                                          dose, withdrawal_days, withdrawal_until, next_due_date, vet, stock_cost,
                                          other_cost, stock_document_id, stock_document, notes, created_by)
                    VALUES ($1::uuid, $2::uuid, $3, $4, $5::date, $6, $7::uuid, $8, $9, $10, $11::date, $12::date, $13,
                            0, $14::numeric, NULL, NULL, $15, $16::uuid)
                 RETURNING id`,
              [
                company, animal.id, animal.tag, kind, eventDate, text(body && body.product) || null, itemId, itemName,
                text(body && body.dose) || null, withdrawalDays, withdrawalUntil, nextDueDate,
                text(body && body.vet) || null, fixed(otherCost, 4), text(body && body.notes) || null,
                user?.userId ?? null,
              ],
            );
            const healthId = created[0].id;

            let stockCost = 0;
            let stockDocument = null;
            if (itemId) {
              let moved;
              try {
                moved = await core.adjustStock({
                  documentDate: eventDate,
                  reason: `صرف دواء ${itemName} — الرأس ${animal.tag}`,
                  reclass: 'none',
                  idempotencyKey: `dairy:health:${company}:${healthId}`,
                  lines: [{ itemId, quantity: '-1' }],
                });
              } catch (error) {
                await db.run('DELETE FROM health_events WHERE company_id = $1::uuid AND id = $2::uuid', [company, healthId]);
                fail(stockRefusal(error, `البرنامج رفض صرف «${itemName}» من المخزن، فمفيش حاجة اتسجلت`));
              }
              stockCost = Math.abs(Number(moved.value || 0));
              stockDocument = moved.documentNumber;
              await db.run(
                `UPDATE health_events SET stock_cost = $3::numeric, stock_document_id = $4::uuid, stock_document = $5
                  WHERE company_id = $1::uuid AND id = $2::uuid`,
                [company, healthId, fixed(stockCost, 4), moved.documentId, moved.documentNumber],
              );
            }

            // The medicine left the shelf at the program's valuation, so the
            // health account carries it and the store gives it up.
            if (stockCost > 0) {
              const healthSettings = await settingsOf(db, company);
              await postBalanced(core, {
                entryDate: eventDate,
                description: `صرف دواء ${itemName || ''} — الرأس ${animal.tag}`.trim(),
                debit: accountFor(healthSettings, 'health_account', 'الصحة والتحصينات', fail),
                credit: accountFor(healthSettings, 'inventory_account', 'المخزون', fail),
                amount: stockCost,
              });
            }

            if (kind === 'DEATH') {
              await db.run(
                `UPDATE animals SET status = 'DEAD', exit_date = $3::date, exit_reason = 'نفوق'
                  WHERE company_id = $1::uuid AND id = $2::uuid`,
                [company, animal.id, eventDate],
              );
              await db.run(
                `INSERT INTO animal_events (company_id, animal_id, animal_tag, kind, from_status, to_status, event_date, notes, created_by)
                      VALUES ($1::uuid, $2::uuid, $3, 'DEATH', $4, 'DEAD', $5::date, $6, $7::uuid)`,
                [company, animal.id, animal.tag, animal.status, eventDate, text(body && body.notes) || null,
                 user?.userId ?? null],
              );
            }

            logger.log(`health ${kind} on ${animal.tag} in company ${company}`);
            return {
              item: {
                animalTag: animal.tag,
                kind: label(HEALTH_KINDS, kind),
                eventDate,
                withdrawalUntil: withdrawalUntil || '',
                stockCost: fixed(stockCost, 4),
                otherCost: fixed(otherCost, 4),
                stockDocument: stockDocument || '',
                nextDueDate: nextDueDate || '',
              },
            };
          },
        },

        // ------------------------------------------------------------------
        // Breeding
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'breedings',
          permission: 'plugin.dairy.breeding.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(
              `SELECT animal_tag AS "animalTag",
                      service_date::text AS "serviceDate",
                      method,
                      CASE method WHEN 'AI' THEN 'تلقيح صناعي' ELSE 'طبيعي' END AS "methodLabel",
                      COALESCE(bull, '') AS bull,
                      pregnancy_status,
                      CASE pregnancy_status
                        WHEN 'PENDING' THEN 'في انتظار التشخيص'
                        WHEN 'PREGNANT' THEN 'عشار'
                        ELSE 'فارغة'
                      END AS "pregnancyStatusLabel",
                      COALESCE(expected_calving::text, '') AS "expectedCalving",
                      COALESCE(calving_date::text, '') AS "calvingDate",
                      COALESCE(calf_tag, '') AS "calfTag"
                 FROM breedings
                WHERE company_id = $1::uuid
                ORDER BY service_date DESC, animal_tag`,
              [companyOf(companyId)],
            ),
          }),
        },
        {
          method: 'POST',
          path: 'breedings',
          permission: 'plugin.dairy.breeding.manage',
          handler: async ({ db, body, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const animal = await animalByTag(db, company, body && body.animalTag, fail);
            const settings = await settingsOf(db, company);
            const serviceDate = dateOrToday(body && body.serviceDate);
            const method = text(body && body.method) || 'AI';
            const expected = body && body.expectedCalving ? dateOrToday(body.expectedCalving) : null;

            if (animal.sex === 'M') fail(`الرأس «${animal.tag}» ذكر، فمش ممكن يتسجل له تلقيح.`);
            if (animal.status === 'DEAD' || animal.status === 'SOLD') fail(`الرأس «${animal.tag}» خارج القطيع.`);
            if (!serviceDate) fail('تاريخ التلقيح لازم يكون بالشكل YYYY-MM-DD.');
            if (!['AI', 'NATURAL'].includes(method)) fail('طريقة التلقيح لازم تكون صناعي أو طبيعي.');
            if (body && body.expectedCalving && !expected) fail('الولادة المتوقعة لازم تكون بالشكل YYYY-MM-DD.');

            // A calving follows its service date; it can never precede it. A
            // date typed into the box used to be taken as it came, so a slip
            // produced a cow due before she was served - and a report that
            // showed a negative countdown nobody could act on.
            const gestation = Number(settings.gestation_days) || 283;
            const window = { min: 200, max: 300 };
            let expectedCalving = expected || addDays(serviceDate, gestation);
            if (expected) {
              const days = daysBetween(serviceDate, expected);
              if (days <= 0) {
                fail(
                  `الولادة المتوقعة (${expected}) قبل تاريخ التلقيح (${serviceDate}). ` +
                    'الإصلاح: خلي تاريخ الولادة بعد التلقيح بمدة الحمل، أو سيب الخانة فاضية والبرنامج يحسبها.',
                );
              }
              if (days < window.min || days > window.max) {
                fail(
                  `المدة بين التلقيح (${serviceDate}) والولادة المتوقعة (${expected}) ${days} يوم، ` +
                    `وده خارج مدة الحمل المعقولة (${window.min}–${window.max} يوم، والافتراضي ${gestation}). ` +
                    'الإصلاح: صحّح التاريخ، أو سيب الخانة فاضية والبرنامج يحسبها بمدة الحمل.',
                );
              }
            }
            const rows = await db.rows(
              `INSERT INTO breedings (company_id, animal_id, animal_tag, method, service_date, bull, technician,
                                      expected_calving, notes, created_by)
                    VALUES ($1::uuid, $2::uuid, $3, $4, $5::date, $6, $7, $8::date, $9, $10::uuid)
                 RETURNING id`,
              [company, animal.id, animal.tag, method, serviceDate, text(body && body.bull) || null,
               text(body && body.technician) || null, expectedCalving, text(body && body.notes) || null,
               user?.userId ?? null],
            );
            return {
              item: { animalTag: animal.tag, serviceDate, expectedCalving, breedingId: rows[0].id },
            };
          },
        },
        {
          method: 'POST',
          path: 'breedings/check',
          permission: 'plugin.dairy.breeding.manage',
          handler: async ({ db, body, fail, companyId }) => {
            const company = companyOf(companyId);
            const animal = await animalByTag(db, company, body && body.animalTag, fail);
            const result = text(body && body.result);
            const checkDate = dateOrToday(body && body.checkDate);
            if (!['PREGNANT', 'EMPTY'].includes(result)) fail('نتيجة التشخيص لازم تكون عشار أو فارغة.');
            if (!checkDate) fail('تاريخ التشخيص لازم يكون بالشكل YYYY-MM-DD.');

            const open = await db.rows(
              `SELECT id, service_date::text AS "serviceDate", expected_calving::text AS "expectedCalving"
                 FROM breedings
                WHERE company_id = $1::uuid AND animal_id = $2::uuid AND calving_date IS NULL
                ORDER BY service_date DESC LIMIT 1`,
              [company, animal.id],
            );
            if (open.length === 0) {
              fail(`مفيش تلقيح مسجل للرأس «${animal.tag}» لسه ما ولدش. الإصلاح: سجّل التلقيح الأول من «تلقيح جديد».`);
            }
            await db.run(
              `UPDATE breedings SET pregnancy_status = $3, pregnancy_check_date = $4::date
                WHERE company_id = $1::uuid AND id = $2::uuid`,
              [company, open[0].id, result, checkDate],
            );
            if (result === 'PREGNANT' && ['HEIFER', 'CALF'].includes(animal.status)) {
              await db.run(
                `UPDATE animals SET status = 'PREGNANT' WHERE company_id = $1::uuid AND id = $2::uuid`,
                [company, animal.id],
              );
              await db.run(
                `INSERT INTO animal_events (company_id, animal_id, animal_tag, kind, from_status, to_status, event_date, notes, created_by)
                      VALUES ($1::uuid, $2::uuid, $3, 'STATUS', $4, 'PREGNANT', $5::date, 'تشخيص حمل', NULL)`,
                [company, animal.id, animal.tag, animal.status, checkDate],
              );
            }
            return {
              item: {
                animalTag: animal.tag,
                result: result === 'PREGNANT' ? 'عشار' : 'فارغة',
                checkDate,
                expectedCalving: open[0].expectedCalving || '',
              },
            };
          },
        },
        {
          method: 'POST',
          path: 'breedings/calving',
          permission: 'plugin.dairy.breeding.manage',
          handler: async ({ db, body, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const animal = await animalByTag(db, company, body && body.animalTag, fail);
            const calvingDate = dateOrToday(body && body.calvingDate);
            const calfTag = text(body && body.calfTag);
            const calfSex = text(body && body.calfSex) || 'F';
            const calfWeight = positive(body && body.calfWeight);
            if (!calvingDate) fail('تاريخ الولادة لازم يكون بالشكل YYYY-MM-DD.');
            if (!calfTag) fail('رقم العجل مطلوب، عشان العجل يتسجل في القطيع من نفس الشاشة.');
            if (!['F', 'M'].includes(calfSex)) fail('نوع العجل لازم يكون أنثى أو ذكر.');

            const existing = await db.rows(
              'SELECT 1 FROM animals WHERE company_id = $1::uuid AND lower(btrim(tag)) = lower(btrim($2))',
              [company, calfTag],
            );
            if (existing.length > 0) {
              fail(`فيه رأس بالرقم «${calfTag}» بالفعل. الإصلاح: استخدم رقم عجل مختلف، أو افتح كارت الرأس الموجود.`);
            }

            const open = await db.rows(
              `SELECT id FROM breedings
                WHERE company_id = $1::uuid AND animal_id = $2::uuid AND calving_date IS NULL
                ORDER BY service_date DESC LIMIT 1`,
              [company, animal.id],
            );

            const calf = await db.rows(
              `INSERT INTO animals (company_id, tag, breed, sex, birth_date, dam_tag, status, weight_kg, entry_date, notes, created_by)
                    VALUES ($1::uuid, $2, $3, $4, $5::date, $6, 'CALF', $7::numeric, $5::date, $8, $9::uuid)
                 RETURNING id`,
              [company, calfTag, animal.breed || null, calfSex, calvingDate, animal.tag,
               calfWeight === null ? null : fixed(calfWeight, 2), `مولود من الرأس ${animal.tag}`,
               user?.userId ?? null],
            );
            await db.run(
              `INSERT INTO animal_events (company_id, animal_id, animal_tag, kind, to_status, weight_kg, event_date, notes, created_by)
                    VALUES ($1::uuid, $2::uuid, $3, 'STATUS', 'CALF', $4::numeric, $5::date, $6, $7::uuid)`,
              [company, calf[0].id, calfTag, calfWeight === null ? null : fixed(calfWeight, 2), calvingDate,
               `مولود من ${animal.tag}`, user?.userId ?? null],
            );

            if (open.length > 0) {
              await db.run(
                `UPDATE breedings SET calving_date = $3::date, calf_tag = $4, calf_sex = $5, calf_id = $6::uuid,
                                      pregnancy_status = 'PREGNANT'
                  WHERE company_id = $1::uuid AND id = $2::uuid`,
                [company, open[0].id, calvingDate, calfTag, calfSex, calf[0].id],
              );
            }
            await db.run(
              `UPDATE animals SET status = 'MILKING', exit_date = NULL
                WHERE company_id = $1::uuid AND id = $2::uuid`,
              [company, animal.id],
            );
            await db.run(
              `INSERT INTO animal_events (company_id, animal_id, animal_tag, kind, from_status, to_status, event_date, notes, created_by)
                    VALUES ($1::uuid, $2::uuid, $3, 'STATUS', $4, 'MILKING', $5::date, $6, $7::uuid)`,
              [company, animal.id, animal.tag, animal.status, calvingDate, `ولادة العجل ${calfTag}`,
               user?.userId ?? null],
            );
            logger.log(`calving ${calfTag} from ${animal.tag} in company ${company}`);
            return { item: { animalTag: animal.tag, calvingDate, calfTag, calfSex } };
          },
        },

        // ------------------------------------------------------------------
        // What the farm spends in money
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'overheads',
          permission: 'plugin.dairy.reports.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(
              `SELECT kind,
                      CASE kind
                        WHEN 'LABOR' THEN 'عمالة'
                        WHEN 'UTILITIES' THEN 'كهرباء ومياه'
                        WHEN 'VET' THEN 'بيطري'
                        WHEN 'TRANSPORT' THEN 'نقل'
                        ELSE 'أخرى'
                      END AS "kindLabel",
                      COALESCE(description, '') AS description,
                      amount::text AS amount,
                      period_from::text AS "periodFrom",
                      period_to::text AS "periodTo"
                 FROM overhead_costs
                WHERE company_id = $1::uuid
                ORDER BY period_from DESC`,
              [companyOf(companyId)],
            ),
          }),
        },
        {
          method: 'POST',
          path: 'overheads',
          permission: 'plugin.dairy.settings.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const kind = text(body && body.kind);
            const amount = positive(body && body.amount);
            const periodFrom = dateOrToday(body && body.periodFrom);
            const periodTo = body && body.periodTo ? dateOrToday(body.periodTo) : periodFrom;
            if (!OVERHEAD_KINDS[kind]) fail('نوع المصروف لازم يكون: عمالة، كهرباء ومياه، بيطري، نقل، أو أخرى.');
            if (amount === null) fail('المبلغ لازم يكون رقم أكبر من صفر.');
            if (!periodFrom) fail('تاريخ البداية لازم يكون بالشكل YYYY-MM-DD.');
            if (!periodTo) fail('تاريخ النهاية لازم يكون بالشكل YYYY-MM-DD.');
            if (periodTo < periodFrom) fail('تاريخ النهاية قبل البداية. راجع الفترة وأعد التسجيل.');
            // Paid or accrued. Labour and electricity are costs of the month
            // they were used in whether or not the money has left the bank; an
            // accrued expense waits in a liability until the farm's own payment
            // voucher closes it.
            const settlement = (text(body && body.settlement) || 'PAID').toUpperCase();
            if (!['PAID', 'ACCRUED'].includes(settlement)) {
              fail('السداد لازم يكون «مدفوع» أو «مستحق».');
            }
            const month = settlement === 'ACCRUED' ? periodTo.slice(0, 7) : null;
            // What the money was spent on, and what paid it: a farm's labour
            // and electricity leave a cash box or a bank, and both sides are
            // named in the farm's own settings.
            const overheadSettings = await settingsOf(db, company);
            const expenseColumn = {
              LABOR: ['labor_account', 'العمالة'],
              UTILITIES: ['utilities_account', 'المرافق'],
              VET: ['health_account', 'الصحة والتحصينات'],
              TRANSPORT: ['other_expense_account', 'مصروفات أخرى'],
              OTHER: ['other_expense_account', 'مصروفات أخرى'],
            }[kind];
            const expenseAccount = accountFor(overheadSettings, expenseColumn[0], expenseColumn[1], fail);
            const paidFrom =
              settlement === 'ACCRUED'
                ? accountFor(overheadSettings, 'accrual_account', 'مصروفات مستحقة', fail)
                : await payingAccountFor(
                    core,
                    overheadSettings,
                    'cash_account',
                    'الدفع (النقدية أو البنك)',
                    fail,
                  );
            // One accrued entry per month and kind: a second one would double
            // the month's cost, so it is refused with the entry already there.
            if (settlement === 'ACCRUED') {
              const already = await db.rows(
                'SELECT journal_number FROM overhead_runs WHERE period_month = $1 AND kind = $2',
                [month, kind],
              );
              if (already.length > 0) {
                fail(
                  `مصروف ${OVERHEAD_KINDS[kind]} لشهر ${month} اتعمل قيده بالفعل` +
                    (already[0].journal_number ? ` (قيد ${already[0].journal_number})` : '') +
                    '. الإصلاح: القيد المستحق بيتعمل مرة واحدة في الشهر لكل نوع؛ لو محتاج تعديل ارجع القيد من شاشة القيود وبعدها أعد التسجيل.',
                );
              }
            }

            const created = await db.rows(
              `INSERT INTO overhead_costs (company_id, kind, description, amount, period_from, period_to, created_by,
                                           settlement, overhead_month)
                    VALUES ($1::uuid, $2, $3, $4::numeric, $5::date, $6::date, $7::uuid, $8, $9)
                 RETURNING id`,
              [company, kind, text(body && body.description) || null, fixed(amount, 4), periodFrom, periodTo,
               user?.userId ?? null, settlement, month],
            );
            let entry;
            try {
              entry = await postBalanced(core, {
                entryDate: periodTo,
                description:
                  settlement === 'ACCRUED'
                    ? `مصروف ${OVERHEAD_KINDS[kind]} مستحق — شهر ${month}`
                    : `مصروف ${OVERHEAD_KINDS[kind]} — ${periodFrom} إلى ${periodTo}`,
                debit: expenseAccount,
                credit: paidFrom,
                amount,
              });
            } catch (error) {
              await db.run('DELETE FROM overhead_costs WHERE company_id = $1::uuid AND id = $2::uuid', [
                company,
                created[0].id,
              ]);
              fail(
                `البرنامج رفض ترحيل قيد المصروف: ${error.message} ` +
                  'الإصلاح: راجع حساب المصروف وحساب الطرف الآخر في دليل الحسابات، وبعدها أعد التسجيل.',
              );
            }
            if (settlement === 'ACCRUED') {
              await db.run(
                `INSERT INTO overhead_runs (company_id, period_month, kind, amount, journal_number)
                      VALUES ($1::uuid, $2, $3, $4::numeric, $5)
                 ON CONFLICT (company_id, period_month, kind)
                      DO UPDATE SET amount = EXCLUDED.amount, journal_number = EXCLUDED.journal_number`,
                [company, month, kind, fixed(amount, 4), entry.number],
              );
            }
            return {
              item: {
                kind: label(OVERHEAD_KINDS, kind),
                amount: fixed(amount, 4),
                periodFrom,
                periodTo,
                settlement,
                month: month ?? '',
                journalNumber: entry.number,
              },
            };
          },
        },

        // ------------------------------------------------------------------
        // Milk from the farm to the plant
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'receptions',
          permission: 'plugin.dairy.plant.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(
              `SELECT number,
                      reception_date::text AS "receptionDate",
                      COALESCE(shift, '') AS shift,
                      CASE shift WHEN 'AM' THEN 'صباح' WHEN 'PM' THEN 'مساء' ELSE 'يوم كامل' END AS "shiftLabel",
                      quantity_sent_l::text AS "quantitySentL",
                      quantity_received_l::text AS "quantityReceivedL",
                      difference_l::text AS "differenceL",
                      unit_cost_stock::text AS "unitCostStock",
                      unit_cost_full::text AS "unitCostFull",
                      total_cost::text AS "totalCost",
                      COALESCE(stock_document, '') AS "stockDocument"
                 FROM receptions
                WHERE company_id = $1::uuid
                ORDER BY reception_date DESC, number DESC`,
              [companyOf(companyId)],
            ),
          }),
        },
        {
          method: 'POST',
          path: 'receptions',
          permission: 'plugin.dairy.plant.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const settings = await settingsOf(db, company);
            const receptionDate = dateOrToday(body && body.receptionDate);
            const shift = text(body && body.shift) || 'DAY';
            const sent = positive(body && body.quantitySentL);
            const received = optionalNumber(body && body.quantityReceivedL, 'الكمية المستلمة', fail);
            const differenceReason = text(body && body.differenceReason);

            if (!settings.raw_milk_item_id) {
              fail(
                'مفيش صنف متسجل للبن الخام، فمش ممكن اللبن يدخل مخزن المصنع. ' +
                  'الإصلاح: افتح «إعدادات المزرعة» ← «حفظ إعدادات المزرعة» واختار صنف اللبن الخام.',
              );
            }
            if (!receptionDate) fail('تاريخ الاستلام لازم يكون بالشكل YYYY-MM-DD.');
            if (sent === null) fail('الكمية المرسلة لازم تكون رقم أكبر من صفر.');
            if (received === null) fail('الكمية المستلمة لازم تكون رقم صفر أو أكبر.');
            if (received > sent) fail('الكمية المستلمة أكبر من المرسلة. راجع الأرقام: الفرق لازم يكون لصالح المستلم مش ضده.');
            if (differenceReason && !DIFFERENCE_REASONS[differenceReason]) {
              fail('سبب الفرق لازم يكون: انسكاب، ترشيح، عينات واختبار، أو أخرى.');
            }
            const difference = sent - received;
            if (difference > 0 && !differenceReason) {
              fail(
                `فيه فرق ${fixed(difference, 3)} لتر بين المرسل والمستلم من غير سبب. ` +
                  'الإصلاح: اختار سبب الفرق (انسكاب، ترشيح، عينات، أو أخرى) عشان الفرق يتحسب فقد معروف.',
              );
            }

            const produced = await db.rows(
              `SELECT COALESCE(SUM(quantity_l - rejected_l), 0)::numeric(19, 4)::text AS liters
                 FROM milkings WHERE company_id = $1::uuid AND antibiotic = false`,
              [company],
            );
            const already = await db.rows(
              'SELECT COALESCE(SUM(quantity_received_l), 0)::numeric(19, 4)::text AS liters FROM receptions WHERE company_id = $1::uuid',
              [company],
            );
            const available = Number(produced[0].liters || 0) - Number(already[0].liters || 0);
            if (received > available + 0.001) {
              fail(
                `الكمية المستلمة ${fixed(received, 3)} لتر أكبر من اللبن المتاح ${fixed(Math.max(available, 0), 3)} لتر ` +
                  `(المحلوب ${fixed(Number(produced[0].liters || 0), 3)} ناقص المستلم قبل كده ${fixed(Number(already[0].liters || 0), 3)}). ` +
                  'الإصلاح: راجع كميات الحلب أو الاستلامات السابقة.',
              );
            }

            const costs = await costPerLiter(db, company, monthStart(receptionDate), receptionDate);
            const stockUnit = positive(body && body.unitCostStock) ?? costs.stockPerLiter;
            const fullUnit = positive(body && body.unitCostFull) ?? costs.fullPerLiter;
            const capitalizedUnit = settings.cost_basis === 'FULL' ? fullUnit : stockUnit;
            if (!(capitalizedUnit > 0)) {
              fail(
                'تكلفة اللتر طلعت صفر، فمفيش قيمة تتحمل على مخزون المصنع. ' +
                  'الإصلاح: اكتب تكلفة اللتر في نموذج الاستلام، أو سجّل صرف العليقة الأول عشان التكلفة تتحسب.',
              );
            }

            let warehouseId;
            if (settings.plant_warehouse) {
              const warehouse = await core.findWarehouse(settings.plant_warehouse);
              warehouseId = warehouse.id;
            }

            // Checked before the milk moves: the entry needs both sides.
            const milkInventory = accountFor(settings, 'inventory_account', 'المخزون (اللبن الخام)', fail);
            const milkProduction = accountFor(settings, 'production_account', 'الإنتاج التام', fail);

            const number = await nextNumber(db, company, 'reception', 'MR');
            let moved;
            try {
              moved = await core.adjustStock({
                documentDate: receptionDate,
                reason: `استلام لبن ${number} — المصنع`,
                reclass: 'none',
                idempotencyKey: `dairy:reception:${company}:${number}`,
                ...(warehouseId ? { warehouseId } : {}),
                lines: [
                  {
                    itemId: settings.raw_milk_item_id,
                    quantity: fixed(received, 4),
                    unitCost: fixed(capitalizedUnit, 4),
                  },
                ],
              });
            } catch (error) {
              fail(stockRefusal(error, 'البرنامج رفض استلام اللبن في مخزن المصنع، فمفيش حاجة اتسجلت'));
            }

            const total = Number(moved.value || 0) || received * capitalizedUnit;
            await db.run(
              `INSERT INTO receptions (company_id, number, reception_date, shift, quantity_sent_l, quantity_received_l,
                                       difference_l, difference_reason, unit_cost_stock, unit_cost_full, total_cost,
                                       item_id, item_code, item_name, warehouse, stock_document_id, stock_document,
                                       notes, created_by)
                    VALUES ($1::uuid, $2, $3::date, $4, $5::numeric, $6::numeric, $7::numeric, $8, $9::numeric,
                            $10::numeric, $11::numeric, $12::uuid, $13, $14, $15, $16::uuid, $17, $18, $19::uuid)`,
              [
                company, number, receptionDate, shift, fixed(sent, 3), fixed(received, 3), fixed(difference, 3),
                differenceReason || null, fixed(stockUnit, 4), fixed(fullUnit, 4), fixed(total, 4),
                settings.raw_milk_item_id, null, settings.raw_milk_item_name || 'لبن خام',
                settings.plant_warehouse || null, moved.documentId, moved.documentNumber,
                text(body && body.notes) || null, user?.userId ?? null,
              ],
            );
            // The milk is the herd's own production arriving in the plant, at
            // what a litre cost the farm.
            if (total > 0) {
              await postBalanced(core, {
                entryDate: receptionDate,
                description: `استلام لبن ${number} — ${fixed(received, 3)} لتر`,
                debit: milkInventory,
                credit: milkProduction,
                amount: total,
              });
            }
            logger.log(`milk reception ${number} of ${received} L in company ${company}`);
            return {
              item: {
                number,
                receptionDate,
                quantitySentL: fixed(sent, 3),
                quantityReceivedL: fixed(received, 3),
                differenceL: fixed(difference, 3),
                unitCostStock: fixed(stockUnit, 4),
                unitCostFull: fixed(fullUnit, 4),
                totalCost: fixed(total, 4),
                stockDocument: moved.documentNumber,
              },
            };
          },
        },

        // ------------------------------------------------------------------
        // Manufacturing
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'productions',
          permission: 'plugin.dairy.plant.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(
              `SELECT number,
                      production_date::text AS "productionDate",
                      product_name AS "productName",
                      quantity::text AS quantity,
                      waste_qty::text AS "wasteQty",
                      milk_l::text AS "milkL",
                      material_cost::text AS "materialCost",
                      total_cost::text AS "totalCost",
                      unit_cost::text AS "unitCost",
                      COALESCE(in_document, '') AS "inDocument",
                      COALESCE(out_document, '') AS "outDocument",
                      COALESCE(waste_document, '') AS "wasteDocument"
                 FROM productions
                WHERE company_id = $1::uuid
                ORDER BY production_date DESC, number DESC`,
              [companyOf(companyId)],
            ),
          }),
        },
        {
          method: 'GET',
          path: 'productions/inputs',
          permission: 'plugin.dairy.plant.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(
              `SELECT p.number AS "productionNumber",
                      i.source,
                      CASE i.source WHEN 'MILK' THEN 'لبن' ELSE 'مخزن' END AS "sourceLabel",
                      i.item_name AS "itemName",
                      i.qty::text AS qty,
                      i.unit_cost::text AS "unitCost",
                      i.total_cost::text AS "totalCost"
                 FROM production_inputs i
                 JOIN productions p ON p.id = i.production_id AND p.company_id = i.company_id
                WHERE i.company_id = $1::uuid
                ORDER BY p.production_date DESC, p.number DESC, i.item_name`,
              [companyOf(companyId)],
            ),
          }),
        },
        {
          method: 'POST',
          path: 'productions',
          permission: 'plugin.dairy.plant.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const settings = await settingsOf(db, company);
            const productionDate = dateOrToday(body && body.productionDate);
            const quantity = positive(body && body.quantity);
            const waste = optionalNumber(body && body.wasteQty, 'الهالك', fail) ?? 0;
            const milkL = optionalNumber(body && body.milkL, 'اللبن المستخدم', fail) ?? 0;
            const otherCost = optionalNumber(body && body.otherCost, 'تكلفة التشغيل المباشرة', fail) ?? 0;

            if (!productionDate) fail('تاريخ التشغيلة لازم يكون بالشكل YYYY-MM-DD.');
            if (quantity === null) fail('الكمية السليمة المنتجة لازم تكون رقم أكبر من صفر.');
            const product = await core.findItem(text(body && body.productItemId));
            if (!product.isStockTracked) {
              fail(
                `الصنف «${product.nameAr}» مش متابع في المخزن، فمش ممكن ينتج في المخزن. ` +
                  'الإصلاح: من كارت الصنف فعّل «متابعة المخزون»، أو اختار منتج نهائي متابع.',
              );
            }
            if (product.requiresBatch) {
              fail(
                `الصنف «${product.nameAr}» متابع بتشغيلة، والإضافة مش بتعمل تشغيلات. ` +
                  'الإصلاح: استخدم صنف مش متابع بتشغيلة، أو سجّل التشغيلة من شاشة المخزون بعد الإنتاج.',
              );
            }

            const inputs = [];
            if (milkL > 0) {
              if (!settings.raw_milk_item_id) {
                fail(
                  'فيه لبن في التشغيلة ومفيش صنف متسجل للبن الخام. ' +
                    'الإصلاح: افتح «إعدادات المزرعة» واختار صنف اللبن الخام.',
                );
              }
              inputs.push({ source: 'MILK', itemId: settings.raw_milk_item_id, qty: milkL });
            }
            for (const index of [1, 2, 3]) {
              const itemId = text(body && body[`ingredient${index}ItemId`]);
              const qty = optionalNumber(body && body[`ingredient${index}Qty`], `كمية المكوّن الإضافي ${index}`, fail) ?? 0;
              if (!itemId && qty === 0) continue;
              if (!itemId || qty <= 0) {
                fail(`المكوّن الإضافي ${index}: لازم تختار الصنف وتكتب كمية أكبر من صفر، أو تسيب الاتنين فاضيين.`);
              }
              inputs.push({ source: 'STORE', itemId, qty });
            }
            if (inputs.length === 0) {
              fail('التشغيلة مفيهاش أي مدخلات. الإصلاح: اكتب كمية اللبن أو أضف مكوّناً واحداً على الأقل.');
            }

            // The shelf is asked first, so a shortage is named before anything moves.
            const detailed = [];
            for (const input of inputs) {
              const item = await core.findItem(input.itemId);
              const available = await core.itemAvailability(item.id);
              const have = Number(available.quantity || 0);
              if (have + 0.0001 < input.qty) {
                fail(
                  `رصيد «${item.nameAr}» ${fixed(have, 3)} والكمية المطلوبة ${fixed(input.qty, 3)}. ` +
                    'الإصلاح: راجع رصيد المخزن أو قلّل الكمية، وبعدها أعد التشغيلة.',
                );
              }
              detailed.push({ ...input, item });
            }

            // Where the run's output lands: the farm names its finished-goods
            // store once, in its settings, so a production never picks a store
            // by hand and never lands in the one the raw milk waits in.
            const finishedWarehouseCode = text(settings.finished_warehouse);
            if (!finishedWarehouseCode) {
              fail(
                'مفيش «مخزن المنتج النهائي» متحدد في إعدادات المزرعة، فالتشغيلة مش هتدخل أي مخزن. ' +
                  'الإصلاح: افتح «إعدادات المزرعة» واختار مخزن المنتج النهائي، وبعدها أعد التشغيلة.',
              );
            }
            const finishedWarehouse = await core.findWarehouse(finishedWarehouseCode).catch(() => null);
            if (!finishedWarehouse) {
              fail(
                `مخزن المنتج النهائي «${finishedWarehouseCode}» مش موجود في البرنامج. ` +
                  'الإصلاح: افتح «إعدادات المزرعة» واختار مخزن موجود.',
              );
            }
            // The inputs leave the store the milk was received into: that is
            // where the raw milk actually is, so a plant store other than the
            // branch default no longer makes a run look short of milk.
            const plantWarehouse = settings.plant_warehouse
              ? await core.findWarehouse(settings.plant_warehouse).catch(() => null)
              : null;

            const number = await nextNumber(db, company, 'production', 'DP');
            let issued;
            try {
              issued = await core.adjustStock({
                documentDate: productionDate,
                reason: `صرف مدخلات التشغيلة ${number} — ${product.nameAr}`,
                reclass: 'none',
                idempotencyKey: `dairy:production-out:${company}:${number}`,
                ...(plantWarehouse ? { warehouseId: plantWarehouse.id } : {}),
                lines: detailed.map((input) => ({ itemId: input.item.id, quantity: fixed(-input.qty, 4) })),
              });
            } catch (error) {
              fail(stockRefusal(error, 'البرنامج رفض صرف مدخلات التشغيلة، فمفيش حاجة اتسجلت'));
            }

            const byItem = new Map((issued.lines || []).map((line) => [String(line.itemId), line]));
            let materialCost = 0;
            for (const input of detailed) {
              const result = byItem.get(String(input.item.id));
              input.unitCost = Math.abs(Number(result ? result.unitCost : 0));
              input.totalCost = Math.abs(Number(result ? result.totalCost : 0));
              materialCost += input.totalCost;
            }
            const totalCost = materialCost + otherCost;
            const unitCost = totalCost / quantity;

            let produced;
            try {
              produced = await core.adjustStock({
                documentDate: productionDate,
                reason: `إنتاج ${number} — ${product.nameAr}`,
                reclass: 'none',
                idempotencyKey: `dairy:production-in:${company}:${number}`,
                warehouseId: finishedWarehouse.id,
                lines: [
                  {
                    itemId: product.id,
                    quantity: fixed(quantity + waste, 4),
                    unitCost: fixed(unitCost, 4),
                  },
                ],
              });
            } catch (error) {
              fail(
                stockRefusal(
                  error,
                  `البرنامج رفض إضافة الإنتاج بعد ما صرف المدخلات (مستند الصرف ${issued.documentNumber}). ` +
                    'المطلوب: رجّع مستند الصرف من شاشة المخزون ثم أعد التشغيلة',
                ),
              );
            }

            let wasteDocument = null;
            let wasteDocumentId = null;
            if (waste > 0) {
              try {
                const wasteMove = await core.adjustStock({
                  documentDate: productionDate,
                  reason: `هالك التشغيلة ${number} — ${product.nameAr}`,
                  reclass: 'none',
                  idempotencyKey: `dairy:production-waste:${company}:${number}`,
                  warehouseId: finishedWarehouse.id,
                  lines: [{ itemId: product.id, quantity: fixed(-waste, 4), unitCost: fixed(unitCost, 4) }],
                });
                wasteDocument = wasteMove.documentNumber;
                wasteDocumentId = wasteMove.documentId;
              } catch (error) {
                fail(
                  stockRefusal(
                    error,
                    `الإنتاج اتسجل بمستند ${produced.documentNumber} لكن الهالك ما اتسجلش. ` +
                      'المطلوب: سجّل صرف الهالك من شاشة المخزون بنفس الكمية',
                  ),
                );
              }
            }

            const created = await db.rows(
              `INSERT INTO productions (company_id, number, production_date, product_item_id, product_code, product_name,
                                        quantity, waste_qty, milk_l, other_cost, material_cost, total_cost, unit_cost,
                                        out_document_id, out_document, in_document_id, in_document,
                                        waste_document_id, waste_document, notes, created_by)
                    VALUES ($1::uuid, $2, $3::date, $4::uuid, $5, $6, $7::numeric, $8::numeric, $9::numeric,
                            $10::numeric, $11::numeric, $12::numeric, $13::numeric, $14::uuid, $15, $16::uuid, $17,
                            $18::uuid, $19, $20, $21::uuid)
                 RETURNING id`,
              [
                company, number, productionDate, product.id, product.code || null, product.nameAr,
                fixed(quantity, 4), fixed(waste, 4), fixed(milkL, 4), fixed(otherCost, 4), fixed(materialCost, 4),
                fixed(totalCost, 4), fixed(unitCost, 4), issued.documentId, issued.documentNumber,
                produced.documentId, produced.documentNumber, wasteDocumentId, wasteDocument,
                text(body && body.notes) || null, user?.userId ?? null,
              ],
            );
            for (const input of detailed) {
              await db.run(
                `INSERT INTO production_inputs (company_id, production_id, source, item_id, item_code, item_name,
                                                qty, unit_cost, total_cost)
                      VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6, $7::numeric, $8::numeric, $9::numeric)`,
                [company, created[0].id, input.source, input.item.id, input.item.code || null, input.item.nameAr,
                 fixed(input.qty, 4), fixed(input.unitCost, 4), fixed(input.totalCost, 4)],
              );
            }
            logger.log(`production ${number} of ${product.nameAr} in company ${company}`);
            return {
              item: {
                number,
                productName: product.nameAr,
                quantity: fixed(quantity, 4),
                wasteQty: fixed(waste, 4),
                materialCost: fixed(materialCost, 4),
                otherCost: fixed(otherCost, 4),
                totalCost: fixed(totalCost, 4),
                unitCost: fixed(unitCost, 4),
                outDocument: issued.documentNumber,
                inDocument: produced.documentNumber,
                wasteDocument: wasteDocument || '',
              },
            };
          },
        },

        // ------------------------------------------------------------------
        // Outlets
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'outlets',
          permission: 'plugin.dairy.outlets.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(
              `SELECT name_ar AS "nameAr",
                      customer_name AS "customerName",
                      warehouse,
                      CASE WHEN is_active THEN 'مفعّل' ELSE 'موقوف' END AS "isActiveLabel",
                      COALESCE(notes, '') AS notes
                 FROM outlets
                WHERE company_id = $1::uuid
                ORDER BY name_ar`,
              [companyOf(companyId)],
            ),
          }),
        },
        {
          method: 'POST',
          path: 'outlets',
          permission: 'plugin.dairy.outlets.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const nameAr = text(body && body.nameAr);
            const warehouseName = text(body && body.warehouse);
            if (!nameAr) fail('اسم المنفذ مطلوب.');
            if (!warehouseName) fail('مخزن المنفذ مطلوب — عشان مبيعات المنفذ تخصم من مخزنه هو مش من مخزن المصنع.');
            const customer = await core.findCustomer(text(body && body.customerId));
            const warehouse = await core.findWarehouse(warehouseName);
            const existing = await db.rows(
              'SELECT 1 FROM outlets WHERE company_id = $1::uuid AND lower(btrim(name_ar)) = lower(btrim($2))',
              [company, nameAr],
            );
            if (existing.length > 0) fail(`فيه منفذ بالاسم «${nameAr}» بالفعل.`);
            await db.run(
              `INSERT INTO outlets (company_id, name_ar, customer_id, customer_name, warehouse, notes, created_by)
                    VALUES ($1::uuid, $2, $3::uuid, $4, $5, $6, $7::uuid)`,
              [company, nameAr, customer.id, customer.nameAr, warehouse.nameAr,
               text(body && body.notes) || null, user?.userId ?? null],
            );
            return { item: { nameAr, customerName: customer.nameAr, warehouse: warehouse.nameAr } };
          },
        },
        {
          method: 'GET',
          path: 'outlet-transfers',
          permission: 'plugin.dairy.outlets.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(
              `SELECT number,
                      transfer_date::text AS "transferDate",
                      outlet_name AS "outletName",
                      item_name AS "itemName",
                      quantity::text AS quantity,
                      unit_cost::text AS "unitCost",
                      total_cost::text AS "totalCost",
                      COALESCE(in_document, '') AS "inDocument"
                 FROM outlet_transfers
                WHERE company_id = $1::uuid
                ORDER BY transfer_date DESC, number DESC`,
              [companyOf(companyId)],
            ),
          }),
        },
        {
          method: 'POST',
          path: 'outlet-transfers',
          permission: 'plugin.dairy.outlets.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const settings = await settingsOf(db, company);
            const outlet = await outletByName(db, company, body && body.outletName, fail);
            const item = await core.findItem(text(body && body.itemId));
            const quantity = positive(body && body.quantity);
            const transferDate = dateOrToday(body && body.transferDate);
            if (quantity === null) fail('الكمية المحولة لازم تكون رقم أكبر من صفر.');
            if (!transferDate) fail('تاريخ التحويل لازم يكون بالشكل YYYY-MM-DD.');

            let unitCost = positive(body && body.unitCost);
            if (unitCost === null) {
              const last = await db.rows(
                `SELECT unit_cost::text AS "unitCost" FROM productions
                  WHERE company_id = $1::uuid AND product_item_id = $2::uuid
                  ORDER BY production_date DESC, created_at DESC LIMIT 1`,
                [company, item.id],
              );
              unitCost = last.length > 0 ? Number(last[0].unitCost) : 0;
            }
            if (!(unitCost > 0)) {
              fail(
                `مفيش تكلفة معروفة للصنف «${item.nameAr}»، فمش ممكن التحويل يتسجل بتكلفة حقيقية. ` +
                  'الإصلاح: اكتب تكلفة الوحدة في التحويل، أو سجّل تشغيلة إنتاج للصنف الأول.',
              );
            }

            const plant = settings.plant_warehouse ? await core.findWarehouse(settings.plant_warehouse) : null;
            const outletWarehouse = await core.findWarehouse(outlet.warehouse);
            const number = await nextNumber(db, company, 'outlet-transfer', 'OT');

            let out;
            try {
              out = await core.adjustStock({
                documentDate: transferDate,
                reason: `تحويل ${number} إلى منفذ ${outlet.name_ar}`,
                reclass: 'none',
                idempotencyKey: `dairy:transfer-out:${company}:${number}`,
                ...(plant ? { warehouseId: plant.id } : {}),
                lines: [{ itemId: item.id, quantity: fixed(-quantity, 4), unitCost: fixed(unitCost, 4) }],
              });
            } catch (error) {
              fail(stockRefusal(error, 'البرنامج رفض صرف المنتج من مخزن المصنع، فمفيش حاجة اتسجلت'));
            }
            let into;
            try {
              into = await core.adjustStock({
                documentDate: transferDate,
                reason: `استلام ${number} في منفذ ${outlet.name_ar}`,
                reclass: 'none',
                idempotencyKey: `dairy:transfer-in:${company}:${number}`,
                warehouseId: outletWarehouse.id,
                lines: [{ itemId: item.id, quantity: fixed(quantity, 4), unitCost: fixed(unitCost, 4) }],
              });
            } catch (error) {
              fail(
                stockRefusal(
                  error,
                  `المنتج خرج من مخزن المصنع بمستند ${out.documentNumber} وما دخلش مخزن المنفذ. ` +
                    'المطلوب: رجّع مستند الصرف من شاشة المخزون ثم أعد التحويل',
                ),
              );
            }

            const total = quantity * unitCost;
            await db.run(
              `INSERT INTO outlet_transfers (company_id, number, transfer_date, outlet_id, outlet_name, item_id,
                                             item_code, item_name, quantity, unit_cost, total_cost,
                                             out_document_id, out_document, in_document_id, in_document, notes, created_by)
                    VALUES ($1::uuid, $2, $3::date, $4::uuid, $5, $6::uuid, $7, $8, $9::numeric, $10::numeric,
                            $11::numeric, $12::uuid, $13, $14::uuid, $15, $16, $17::uuid)`,
              [
                company, number, transferDate, outlet.id, outlet.name_ar, item.id, item.code || null, item.nameAr,
                fixed(quantity, 4), fixed(unitCost, 4), fixed(total, 4), out.documentId, out.documentNumber,
                into.documentId, into.documentNumber, text(body && body.notes) || null, user?.userId ?? null,
              ],
            );
            return {
              item: {
                number,
                outletName: outlet.name_ar,
                itemName: item.nameAr,
                quantity: fixed(quantity, 4),
                unitCost: fixed(unitCost, 4),
                totalCost: fixed(total, 4),
                outDocument: out.documentNumber,
                inDocument: into.documentNumber,
              },
            };
          },
        },
        {
          method: 'GET',
          path: 'outlet-sales',
          permission: 'plugin.dairy.outlets.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(
              `SELECT number,
                      sale_date::text AS "saleDate",
                      outlet_name AS "outletName",
                      item_name AS "itemName",
                      quantity::text AS quantity,
                      unit_price::text AS "unitPrice",
                      total_amount::text AS "totalAmount",
                      cost_amount::text AS "costAmount",
                      (total_amount - cost_amount)::numeric(19, 4)::text AS profit,
                      COALESCE(invoice_number, '') AS "invoiceNumber",
                      CASE invoice_status WHEN 'posted' THEN 'مرحّلة' WHEN 'draft' THEN 'مسودة' ELSE '' END AS "invoiceStatusLabel"
                 FROM outlet_sales
                WHERE company_id = $1::uuid
                ORDER BY sale_date DESC, number DESC`,
              [companyOf(companyId)],
            ),
          }),
        },
        {
          method: 'POST',
          path: 'outlet-sales',
          permission: 'plugin.dairy.outlets.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const outlet = await outletByName(db, company, body && body.outletName, fail);
            const item = await core.findItem(text(body && body.itemId));
            const quantity = positive(body && body.quantity);
            const unitPrice = nonNegative(body && body.unitPrice);
            const saleDate = dateOrToday(body && body.saleDate);
            if (quantity === null) fail('الكمية المبيعة لازم تكون رقم أكبر من صفر.');
            if (unitPrice === null || unitPrice <= 0) fail('سعر البيع لازم يكون رقم أكبر من صفر.');
            if (!saleDate) fail('تاريخ البيع لازم يكون بالشكل YYYY-MM-DD.');

            const moved = await db.rows(
              `SELECT COALESCE((SELECT SUM(t.quantity) FROM outlet_transfers t
                                 WHERE t.company_id = $1::uuid AND t.outlet_id = $2::uuid AND t.item_id = $3::uuid), 0)
                    - COALESCE((SELECT SUM(s.quantity) FROM outlet_sales s
                                 WHERE s.company_id = $1::uuid AND s.outlet_id = $2::uuid AND s.item_id = $3::uuid), 0)
                    AS "balance",
                    COALESCE((SELECT t.unit_cost FROM outlet_transfers t
                               WHERE t.company_id = $1::uuid AND t.outlet_id = $2::uuid AND t.item_id = $3::uuid
                               ORDER BY t.transfer_date DESC, t.created_at DESC LIMIT 1), 0) AS "unitCost"`,
              [company, outlet.id, item.id],
            );
            const balance = Number(moved[0].balance || 0);
            if (balance + 0.0001 < quantity) {
              fail(
                `رصيد «${item.nameAr}» في منفذ ${outlet.name_ar} ${fixed(Math.max(balance, 0), 3)} والكمية المطلوبة ${fixed(quantity, 3)}. ` +
                  'الإصلاح: حوّل الكمية للمنفذ الأول من «تحويل منتج لمنفذ».',
              );
            }
            const unitCost = Number(moved[0].unitCost || 0);
            const outletWarehouse = await core.findWarehouse(outlet.warehouse);
            const number = await nextNumber(db, company, 'outlet-sale', 'OS');

            let stock;
            try {
              stock = await core.adjustStock({
                documentDate: saleDate,
                reason: `بيع منفذ ${outlet.name_ar} — ${item.nameAr}`,
                // The goods leave the outlet's shelf and their value goes to work
                // in progress; the invoice raised below then takes that value from
                // work in progress to cost of goods sold, which is the pair the
                // program's own books expect. Left un-reclassed, the shelf's value
                // would land in the stock-difference account instead, and the sale
                // would show no cost at all in the profit and loss account while
                // the outlet report showed one - two reports telling two stories.
                idempotencyKey: `dairy:outlet-sale:${company}:${number}`,
                warehouseId: outletWarehouse.id,
                lines: [{ itemId: item.id, quantity: fixed(-quantity, 4), unitCost: fixed(unitCost, 4) }],
              });
            } catch (error) {
              fail(stockRefusal(error, 'البرنامج رفض خصم الكمية من مخزن المنفذ، فمفيش حاجة اتسجلت'));
            }
            const costAmount = Math.abs(Number(stock.value || 0)) || quantity * unitCost;

            const total = quantity * unitPrice;
            let invoice;
            try {
              invoice = await core.createInvoice({
                invoiceDate: saleDate,
                customerId: outlet.customer_id,
                notes: `بيع منفذ ${outlet.name_ar} — ${item.nameAr} ${fixed(quantity, 3)}`,
                partsCost: fixed(costAmount, 4),
                lines: [
                  {
                    description: `${item.nameAr} — ${fixed(quantity, 3)} × ${fixed(unitPrice, 4)} (منفذ ${outlet.name_ar})`,
                    amount: fixed(total, 4),
                  },
                ],
              });
            } catch (error) {
              fail(
                stockRefusal(
                  error,
                  `الكمية خرجت من مخزن المنفذ بمستند ${stock.documentNumber} لكن فاتورة البيع ما اتسجلتش. ` +
                    'المطلوب: سجّل الفاتورة من شاشة البيع أو رجّع مستند الصرف',
                ),
              );
            }

            await db.run(
              `INSERT INTO outlet_sales (company_id, number, sale_date, outlet_id, outlet_name, item_id, item_code,
                                         item_name, quantity, unit_price, total_amount, cost_amount, invoice_id,
                                         invoice_number, invoice_status, notes, created_by)
                    VALUES ($1::uuid, $2, $3::date, $4::uuid, $5, $6::uuid, $7, $8, $9::numeric, $10::numeric,
                            $11::numeric, $12::numeric, $13::uuid, $14, $15, $16, $17::uuid)`,
              [
                company, number, saleDate, outlet.id, outlet.name_ar, item.id, item.code || null, item.nameAr,
                fixed(quantity, 4), fixed(unitPrice, 4), fixed(total, 4), fixed(costAmount, 4),
                invoice.id, invoice.invoiceNumber, invoice.status, text(body && body.notes) || null,
                user?.userId ?? null,
              ],
            );
            logger.log(`outlet sale ${number} in company ${company}`);
            return {
              item: {
                number,
                outletName: outlet.name_ar,
                itemName: item.nameAr,
                quantity: fixed(quantity, 4),
                totalAmount: fixed(total, 4),
                costAmount: fixed(costAmount, 4),
                profit: fixed(total - costAmount, 4),
                invoiceNumber: invoice.invoiceNumber,
                invoiceStatus: invoice.status,
              },
            };
          },
        },

        // ------------------------------------------------------------------
        // Settings
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'settings',
          permission: 'plugin.dairy.reports.read',
          handler: async ({ db, companyId }) => {
            const company = companyOf(companyId);
            const settings = await settingsOf(db, company);
            const period = periodOf({}, settings);
            const codes = ACCOUNT_FIELDS
              .map((field) => settings[field.column])
              .filter((code) => Boolean(code));
            const named = codes.length === 0
              ? []
              : await db.rows(
                  `SELECT code, "nameAr" FROM public.accounts
                    WHERE "companyId" = $1::uuid AND code = ANY($2::text[])`,
                  [company, codes],
                );
            const label = new Map(named.map((row) => [row.code, `${row.nameAr} (${row.code})`]));
            const accountValues = {};
            const accountLabels = {};
            for (const field of ACCOUNT_FIELDS) {
              const code = settings[field.column] || '';
              accountValues[field.column] = code;
              accountLabels[`${field.column}Label`] = code ? label.get(code) || code : 'غير محدد';
            }
            return {
              items: [
                {
                  // The same row also carries the editable values, under the
                  // names the form posts back. Without them the settings screen
                  // could show what is stored but not let anyone edit it.
                  rawMilkItemId: settings.raw_milk_item_id || '',
                  plantWarehouse: settings.plant_warehouse || '',
                  finishedWarehouse: settings.finished_warehouse || '',
                  costBasis: settings.cost_basis || '',
                  milkPrice: settings.milk_price ? fixed(settings.milk_price, 4) : '',
                  gestationDays: String(settings.gestation_days ?? ''),
                  reportMonth: period.month || '',
                  inventoryAccount: settings.inventory_account || '',
                  cogsAccount: settings.cogs_account || '',
                  laborAccount: settings.labor_account || '',
                  utilitiesAccount: settings.utilities_account || '',
                  feedAccount: settings.feed_account || '',
                  healthAccount: settings.health_account || '',
                  maintenanceAccount: settings.maintenance_account || '',
                  otherExpenseAccount: settings.other_expense_account || '',
                  revenueAccount: settings.revenue_account || '',
                  cashAccount: settings.cash_account || '',
                  accrualAccount: settings.accrual_account || '',
                  productionAccount: settings.production_account || '',
                  rawMilkItemName: settings.raw_milk_item_name || 'مش متسجل',
                  plantWarehouseLabel: settings.plant_warehouse || 'مخزن الفرع الافتراضي',
                  finishedWarehouseLabel: settings.finished_warehouse || 'مش متحدد',
                  ...accountValues,
                  ...accountLabels,
                  costBasisLabel: COST_BASIS[settings.cost_basis] || settings.cost_basis,
                  milkPriceLabel: settings.milk_price > 0 ? fixed(settings.milk_price, 4) : 'التكلفة الكاملة',
                  gestationDays: settings.gestation_days,
                  reportMonthLabel: period.month,
                },
              ],
            };
          },
        },
        {
          method: 'POST',
          path: 'settings',
          permission: 'plugin.dairy.settings.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const current = await settingsOf(db, company);
            const costBasis = text(body && body.costBasis) || current.cost_basis;
            const gestationDays = integer(body && body.gestationDays, current.gestation_days);
            const milkPrice = optionalNumber(body && body.milkPrice, 'سعر تقييم اللتر', fail);
            const reportMonth = text(body && body.reportMonth);

            if (!COST_BASIS[costBasis]) fail('أساس تكلفة اللتر لازم يكون المحاسبية أو الكاملة.');
            if (gestationDays === null || gestationDays < 250 || gestationDays > 320) {
              fail('مدة الحمل لازم تكون بين ٢٥٠ و٣٢٠ يوماً.');
            }
            if (reportMonth && !/^\d{4}-\d{2}$/.test(reportMonth)) {
              fail('شهر التقارير لازم يكون بالشكل YYYY-MM، مثال 2026-12.');
            }

            let rawMilkItemId = current.raw_milk_item_id;
            let rawMilkItemName = current.raw_milk_item_name || null;
            if (text(body && body.rawMilkItemId)) {
              const item = await core.findItem(text(body && body.rawMilkItemId));
              if (!item.isStockTracked) {
                fail(`الصنف «${item.nameAr}» مش متابع في المخزن، واللبن لازم يدخل مخزن. الإصلاح: اختار صنفاً متابعاً للمخزون.`);
              }
              rawMilkItemId = item.id;
              rawMilkItemName = item.nameAr;
            }
            let plantWarehouse = text(body && body.plantWarehouse) || current.plant_warehouse || null;
            if (text(body && body.plantWarehouse)) {
              const warehouse = await core.findWarehouse(text(body && body.plantWarehouse));
              plantWarehouse = warehouse.nameAr;
            }
            // The finished-goods store: the farm names it once, and every
            // production lands in it. An empty box keeps the store it already
            // had, so saving this screen never wipes the one a production needs.
            let finishedWarehouse = current.finished_warehouse || null;
            if (text(body && body.finishedWarehouse)) {
              const warehouse = await core.findWarehouse(text(body && body.finishedWarehouse)).catch(() => null);
              if (!warehouse) {
                fail(
                  `مفيش مخزن بالاسم «${text(body && body.finishedWarehouse)}» في فرعك. ` +
                    'الإصلاح: اختار مخزن المنتج النهائي من القائمة اللي بتعرض مخازن فرعك.',
                );
              }
              finishedWarehouse = warehouse.nameAr;
            }

            // Posting accounts: every code typed or picked must be an account
            // of this company that accepts postings. An empty box keeps what is
            // there; a wrong code is refused with the code in the message.
            const accounts = {};
            for (const field of ACCOUNT_FIELDS) {
              const given = text(body && body[field.key]);
              if (!given) {
                accounts[field.column] = current[field.column] || null;
                continue;
              }
              const found = await db.rows(
                `SELECT code, "nameAr" FROM public.accounts
                  WHERE "companyId" = $1::uuid AND code = $2 AND "isActive" = true
                    AND "deletedAt" IS NULL AND "isPostable" = true`,
                [company, given],
              );
              if (found.length === 0) {
                fail(
                  `حساب ${field.labelAr}: الكود «${given}» مش حساب قابل للترحيل في دليل حسابات الشركة. ` +
                    'الإصلاح: اختار الحساب من القائمة (بتعرض الاسم والكود).',
                );
              }
              accounts[field.column] = found[0].code;
            }

            await db.run(
              // The account columns come from one list, so a new account the
              // add-on posts through cannot be saved by a statement that does
              // not know it.
              (() => {
                const accountColumns = ACCOUNT_FIELDS.map((field) => field.column);
                const accountValues = accountColumns
                  .map((_, index) => `$${index + 11}`)
                  .join(', ');
                const accountUpdates = accountColumns
                  .map((column) => `${column} = EXCLUDED.${column}`)
                  .join(',\n                      ');
                return `INSERT INTO settings (company_id, raw_milk_item_id, raw_milk_item_name, plant_warehouse, cost_basis,
                                     milk_price, gestation_days, report_month, updated_at, updated_by,
                                     finished_warehouse,
                                     ${accountColumns.join(', ')})
                    VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::numeric, $7, $8, now(), $9::uuid,
                            $10, ${accountValues})
               ON CONFLICT (company_id) DO UPDATE
                  SET raw_milk_item_id = EXCLUDED.raw_milk_item_id,
                      raw_milk_item_name = EXCLUDED.raw_milk_item_name,
                      plant_warehouse = EXCLUDED.plant_warehouse,
                      finished_warehouse = EXCLUDED.finished_warehouse,
                      cost_basis = EXCLUDED.cost_basis,
                      milk_price = EXCLUDED.milk_price,
                      gestation_days = EXCLUDED.gestation_days,
                      report_month = EXCLUDED.report_month,
                      ${accountUpdates},
                      updated_at = now(),
                      updated_by = EXCLUDED.updated_by`;
              })(),
              [
                company, rawMilkItemId, rawMilkItemName, plantWarehouse, costBasis,
                fixed(milkPrice === null ? current.milk_price : milkPrice, 4), gestationDays,
                reportMonth || null, user?.userId ?? null,
                finishedWarehouse,
                ...ACCOUNT_FIELDS.map((field) => accounts[field.column]),
              ],
            );
            return {
              item: {
                rawMilkItemName: rawMilkItemName || '',
                plantWarehouse: plantWarehouse || '',
                finishedWarehouse: finishedWarehouse || '',
                costBasis: label(COST_BASIS, costBasis),
                reportMonth: reportMonth || 'الشهر الحالي',
              },
            };
          },
        },

        // ------------------------------------------------------------------
        // Reports
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'reports/milk',
          permission: 'plugin.dairy.reports.read',
          handler: async ({ db, query, companyId }) => {
            const company = companyOf(companyId);
            const settings = await settingsOf(db, company);
            const period = periodOf(query, settings);
            return {
              items: await db.rows(
                `SELECT m.milk_date::text AS day,
                        SUM(CASE WHEN m.antibiotic THEN 0 ELSE m.quantity_l - m.rejected_l END)::numeric(19, 4)::text AS liters,
                        SUM(m.rejected_l)::numeric(19, 4)::text AS "rejectedL",
                        SUM(CASE WHEN m.antibiotic THEN m.quantity_l ELSE 0 END)::numeric(19, 4)::text AS "antibioticL",
                        COUNT(DISTINCT m.animal_id)::int AS heads,
                        (SUM(CASE WHEN m.antibiotic THEN 0 ELSE m.quantity_l - m.rejected_l END)
                          / NULLIF(COUNT(DISTINCT m.animal_id), 0))::numeric(19, 4)::text AS "avgPerHead",
                        ROUND(AVG(m.fat_pct), 2)::text AS "fatAvg",
                        ROUND(AVG(m.protein_pct), 2)::text AS "proteinAvg"
                   FROM milkings m
                  WHERE m.company_id = $1::uuid AND m.milk_date BETWEEN $2::date AND $3::date
                  GROUP BY m.milk_date
                  ORDER BY m.milk_date`,
                [company, period.from, period.to],
              ),
            };
          },
        },
        {
          method: 'GET',
          path: 'reports/cost',
          permission: 'plugin.dairy.reports.read',
          handler: async ({ db, query, companyId }) => {
            const company = companyOf(companyId);
            const settings = await settingsOf(db, company);
            const period = periodOf(query, settings);
            const costs = await costPerLiter(db, company, period.from, period.to);
            const received = await db.rows(
              `SELECT COALESCE(SUM(quantity_received_l), 0)::numeric(19, 4)::text AS liters,
                      COALESCE(SUM(total_cost), 0)::numeric(19, 4)::text AS value
                 FROM receptions
                WHERE company_id = $1::uuid AND reception_date BETWEEN $2::date AND $3::date`,
              [company, period.from, period.to],
            );
            const value = Number(received[0].value || 0);
            return {
              items: [
                {
                  period: period.month,
                  liters: fixed(costs.liters, 4),
                  feedCost: fixed(costs.feed, 4),
                  healthCost: fixed(costs.health, 4),
                  overheadCost: fixed(costs.overhead, 4),
                  totalCost: fixed(costs.fullTotal, 4),
                  costPerLiterStock: fixed(costs.stockPerLiter, 4),
                  costPerLiterFull: fixed(costs.fullPerLiter, 4),
                  milkValue: fixed(value, 4),
                  margin: fixed(value - costs.fullTotal, 4),
                },
              ],
            };
          },
        },
        {
          method: 'GET',
          path: 'reports/animals',
          permission: 'plugin.dairy.reports.read',
          handler: async ({ db, query, companyId }) => {
            const company = companyOf(companyId);
            const settings = await settingsOf(db, company);
            const period = periodOf(query, settings);
            const costs = await costPerLiter(db, company, period.from, period.to);
            const price = settings.milk_price > 0 ? settings.milk_price : costs.fullPerLiter;
            return {
              items: await db.rows(
                `WITH herd_issues AS (
                   SELECT i.id, i.issue_date, i.total_cost::numeric AS total_cost, COUNT(a.id)::numeric AS heads
                     FROM feed_issues i
                     JOIN animals a ON a.company_id = i.company_id
                      AND a.entry_date <= i.issue_date
                      AND (a.exit_date IS NULL OR a.exit_date >= i.issue_date)
                    WHERE i.company_id = $1::uuid AND i.animal_id IS NULL
                      AND i.issue_date BETWEEN $2::date AND $3::date
                    GROUP BY i.id, i.issue_date, i.total_cost
                 ),
                 herd_feed AS (
                   SELECT a.id AS animal_id, SUM(herd_issues.total_cost / NULLIF(herd_issues.heads, 0)) AS cost
                     FROM herd_issues
                     JOIN animals a ON a.company_id = $1::uuid
                      AND a.entry_date <= herd_issues.issue_date
                      AND (a.exit_date IS NULL OR a.exit_date >= herd_issues.issue_date)
                    GROUP BY a.id
                 ),
                 own_feed AS (
                   SELECT animal_id, SUM(total_cost) AS cost FROM feed_issues
                    WHERE company_id = $1::uuid AND animal_id IS NOT NULL
                      AND issue_date BETWEEN $2::date AND $3::date
                    GROUP BY animal_id
                 ),
                 health AS (
                   SELECT animal_id, SUM(stock_cost + other_cost) AS cost FROM health_events
                    WHERE company_id = $1::uuid AND event_date BETWEEN $2::date AND $3::date
                    GROUP BY animal_id
                 ),
                 milk AS (
                   SELECT animal_id, SUM(quantity_l - rejected_l) AS liters FROM milkings
                    WHERE company_id = $1::uuid AND antibiotic = false
                      AND milk_date BETWEEN $2::date AND $3::date
                    GROUP BY animal_id
                 ),
                 days AS (
                   SELECT a.id AS animal_id,
                          GREATEST(1, LEAST(COALESCE(a.exit_date, $3::date), $3::date)
                                    - GREATEST(a.entry_date, $2::date) + 1)::numeric AS days
                     FROM animals a
                    WHERE a.company_id = $1::uuid
                      AND a.entry_date <= $3::date
                      AND (a.exit_date IS NULL OR a.exit_date >= $2::date)
                 ),
                 total_days AS (SELECT NULLIF(SUM(days), 0) AS days FROM days)
                 SELECT a.tag,
                        CASE a.status
                          WHEN 'CALF' THEN 'عجل'
                          WHEN 'HEIFER' THEN 'عشار لم تلد'
                          WHEN 'PREGNANT' THEN 'عشار'
                          WHEN 'MILKING' THEN 'حلّابة'
                          WHEN 'DRY' THEN 'جافة'
                          WHEN 'BULL' THEN 'فحل'
                          WHEN 'SOLD' THEN 'مبيع'
                          ELSE 'نافق'
                        END AS "statusLabel",
                        COALESCE(milk.liters, 0)::numeric(19, 4)::text AS liters,
                        (COALESCE(milk.liters, 0) * $4::numeric)::numeric(19, 4)::text AS "milkValue",
                        (COALESCE(own_feed.cost, 0) + COALESCE(herd_feed.cost, 0))::numeric(19, 4)::text AS "feedCost",
                        COALESCE(health.cost, 0)::numeric(19, 4)::text AS "healthCost",
                        (COALESCE(days.days, 0) / COALESCE((SELECT days FROM total_days), 1) * $5::numeric)::numeric(19, 4)::text AS "overheadShare",
                        (COALESCE(own_feed.cost, 0) + COALESCE(herd_feed.cost, 0) + COALESCE(health.cost, 0)
                         + COALESCE(days.days, 0) / COALESCE((SELECT days FROM total_days), 1) * $5::numeric)::numeric(19, 4)::text AS "totalCost",
                        (COALESCE(milk.liters, 0) * $4::numeric
                         - COALESCE(own_feed.cost, 0) - COALESCE(herd_feed.cost, 0) - COALESCE(health.cost, 0)
                         - COALESCE(days.days, 0) / COALESCE((SELECT days FROM total_days), 1) * $5::numeric)::numeric(19, 4)::text AS net,
                        ((COALESCE(milk.liters, 0) * $4::numeric
                         - COALESCE(own_feed.cost, 0) - COALESCE(herd_feed.cost, 0) - COALESCE(health.cost, 0)
                         - COALESCE(days.days, 0) / COALESCE((SELECT days FROM total_days), 1) * $5::numeric)
                         / NULLIF(COALESCE(days.days, 1), 0))::numeric(19, 4)::text AS "perDay"
                   FROM animals a
                   LEFT JOIN milk ON milk.animal_id = a.id
                   LEFT JOIN own_feed ON own_feed.animal_id = a.id
                   LEFT JOIN herd_feed ON herd_feed.animal_id = a.id
                   LEFT JOIN health ON health.animal_id = a.id
                   LEFT JOIN days ON days.animal_id = a.id
                  WHERE a.company_id = $1::uuid
                    AND a.entry_date <= $3::date
                    AND (a.exit_date IS NULL OR a.exit_date >= $2::date)
                  ORDER BY net DESC, a.tag`,
                [company, period.from, period.to, fixed(price, 4), fixed(costs.overhead, 4)],
              ),
            };
          },
        },
        {
          method: 'GET',
          path: 'reports/feed',
          permission: 'plugin.dairy.reports.read',
          handler: async ({ db, query, companyId }) => {
            const company = companyOf(companyId);
            const settings = await settingsOf(db, company);
            const period = periodOf(query, settings);
            const liters = await litersProduced(db, company, period.from, period.to);
            return {
              items: await db.rows(
                `SELECT i.ration_name AS "rationName",
                        l.item_name AS "itemName",
                        SUM(l.qty)::numeric(18, 4)::text AS qty,
                        COALESCE(MAX(l.unit_cost::text), '') AS unit,
                        SUM(l.total_cost)::numeric(19, 4)::text AS "totalCost",
                        (SUM(l.total_cost) / NULLIF($4::numeric, 0))::numeric(19, 4)::text AS "costPerLiter"
                   FROM feed_issue_lines l
                   JOIN feed_issues i ON i.id = l.issue_id AND i.company_id = l.company_id
                  WHERE i.company_id = $1::uuid AND i.issue_date BETWEEN $2::date AND $3::date
                  GROUP BY i.ration_name, l.item_name
                  ORDER BY "totalCost" DESC`,
                [company, period.from, period.to, fixed(liters, 4)],
              ),
            };
          },
        },
        {
          method: 'GET',
          path: 'reports/outlets',
          permission: 'plugin.dairy.outlets.read',
          handler: async ({ db, query, companyId }) => {
            const company = companyOf(companyId);
            const settings = await settingsOf(db, company);
            const period = periodOf(query, settings);
            return {
              items: await db.rows(
                `SELECT o.name_ar AS "outletName",
                        COALESCE(s.quantity, 0)::numeric(19, 4)::text AS quantity,
                        COALESCE(s.revenue, 0)::numeric(19, 4)::text AS revenue,
                        COALESCE(s.cost, 0)::numeric(19, 4)::text AS cost,
                        (COALESCE(s.revenue, 0) - COALESCE(s.cost, 0))::numeric(19, 4)::text AS profit,
                        CASE WHEN COALESCE(s.revenue, 0) = 0 THEN 0
                             ELSE ROUND((COALESCE(s.revenue, 0) - COALESCE(s.cost, 0)) / s.revenue * 100, 2)
                        END::text AS "marginPct",
                        COALESCE(t.quantity, 0)::numeric(19, 4)::text AS "transferredQty",
                        (COALESCE(t.quantity, 0) - COALESCE(s.quantity, 0))::numeric(19, 4)::text AS "stockLeft"
                   FROM outlets o
                   LEFT JOIN (
                     SELECT outlet_id, SUM(quantity) AS quantity, SUM(total_amount) AS revenue, SUM(cost_amount) AS cost
                       FROM outlet_sales
                      WHERE company_id = $1::uuid AND sale_date BETWEEN $2::date AND $3::date
                      GROUP BY outlet_id
                   ) s ON s.outlet_id = o.id
                   LEFT JOIN (
                     SELECT outlet_id, SUM(quantity) AS quantity
                       FROM outlet_transfers
                      WHERE company_id = $1::uuid AND transfer_date BETWEEN $2::date AND $3::date
                      GROUP BY outlet_id
                   ) t ON t.outlet_id = o.id
                  WHERE o.company_id = $1::uuid
                  ORDER BY profit DESC, o.name_ar`,
                [company, period.from, period.to],
              ),
            };
          },
        },
        {
          method: 'GET',
          path: 'reports/herd',
          permission: 'plugin.dairy.herd.read',
          handler: async ({ db, query, companyId }) => {
            const company = companyOf(companyId);
            const settings = await settingsOf(db, company);
            const period = periodOf(query, settings);
            return {
              items: await db.rows(
                `SELECT CASE a.status
                          WHEN 'CALF' THEN 'عجل'
                          WHEN 'HEIFER' THEN 'عشار لم تلد'
                          WHEN 'PREGNANT' THEN 'عشار'
                          WHEN 'MILKING' THEN 'حلّابة'
                          WHEN 'DRY' THEN 'جافة'
                          WHEN 'BULL' THEN 'فحل'
                          WHEN 'SOLD' THEN 'مبيع'
                          ELSE 'نافق'
                        END AS "statusLabel",
                        COUNT(*)::int AS count,
                        COALESCE(ROUND(AVG(CASE WHEN a.birth_date IS NULL THEN NULL
                                ELSE (CURRENT_DATE - a.birth_date) / 30.44 END), 1), 0)::text AS "avgAgeMonths",
                        COALESCE(ROUND(AVG(a.weight_kg), 1), 0)::text AS "avgWeight",
                        COALESCE(SUM((SELECT COALESCE(SUM(m.quantity_l - m.rejected_l), 0) FROM milkings m
                                       WHERE m.animal_id = a.id AND m.antibiotic = false
                                         AND m.milk_date BETWEEN $2::date AND $3::date)), 0)::numeric(19, 4)::text AS liters
                   FROM animals a
                  WHERE a.company_id = $1::uuid
                  GROUP BY a.status
                  ORDER BY count DESC`,
                [company, period.from, period.to],
              ),
            };
          },
        },
        {
          method: 'GET',
          path: 'reports/calvings',
          permission: 'plugin.dairy.breeding.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(
              `SELECT animal_tag AS "animalTag",
                      service_date::text AS "serviceDate",
                      expected_calving::text AS "expectedCalving",
                      (expected_calving - CURRENT_DATE)::int AS "daysLeft",
                      -- A date that has passed reads as late, not as a negative
                      -- number of days still to go.
                      CASE
                        WHEN (expected_calving - CURRENT_DATE) < 0
                          THEN 'متأخرة ' || abs(expected_calving - CURRENT_DATE) || ' يوم'
                        WHEN (expected_calving - CURRENT_DATE) = 0 THEN 'اليوم'
                        ELSE 'فاضل ' || (expected_calving - CURRENT_DATE) || ' يوم'
                      END AS "daysLabel",
                      ((expected_calving - CURRENT_DATE) < 0) AS "late",
                      CASE pregnancy_status
                        WHEN 'PENDING' THEN 'في انتظار التشخيص'
                        WHEN 'PREGNANT' THEN 'عشار'
                        ELSE 'فارغة'
                      END AS "pregnancyStatusLabel"
                 FROM breedings
                WHERE company_id = $1::uuid
                  AND calving_date IS NULL
                  AND expected_calving IS NOT NULL
                  -- An animal that is not in calf has no calving to wait for; a
                  -- row for her would put a date on a cow that is not pregnant.
                  AND pregnancy_status = 'PREGNANT'
                ORDER BY expected_calving`,
              [companyOf(companyId)],
            ),
          }),
        },
        {
          method: 'GET',
          path: 'reports/withdrawal',
          permission: 'plugin.dairy.health.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(
              `SELECT animal_tag AS "animalTag",
                      COALESCE(product, '') AS product,
                      event_date::text AS "eventDate",
                      withdrawal_until::text AS "withdrawalUntil",
                      (withdrawal_until - CURRENT_DATE)::int AS "daysLeft"
                 FROM health_events
                WHERE company_id = $1::uuid AND withdrawal_until IS NOT NULL AND withdrawal_until >= CURRENT_DATE
                ORDER BY withdrawal_until`,
              [companyOf(companyId)],
            ),
          }),
        },
      ],
    };
  },
};
