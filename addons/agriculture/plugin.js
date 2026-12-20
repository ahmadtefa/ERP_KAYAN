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

const HARVEST_LIST_SQL = `
  SELECT c.number AS "cycleNumber",
         h.harvest_date::text AS "harvestDate",
         h.item_name AS "cropName",
         h.quantity::text AS quantity,
         COALESCE(h.stock_document, '') AS "stockDocument"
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
         c.harvested_qty::text AS "harvestedQty",
         c.unit_cost::text AS "unitCost",
         COALESCE(c.planted_area::text, '') AS "plantedArea",
         COALESCE(c.planted_area_unit, '') AS "plantedAreaUnit"
    FROM cycles c
    LEFT JOIN cycle_expenses e
           ON e.cycle_id = c.id AND e.company_id = c.company_id
   WHERE c.company_id = $1::uuid
   -- Every selected column is grouped: the add-on reads a view, and PostgreSQL
   -- only infers "the other columns follow the primary key" for a real table.
   GROUP BY c.id, c.number, c.land_name, c.crop_name, c.status,
            c.total_cost, c.harvested_qty, c.unit_cost, c.planted_on,
            c.planted_area, c.planted_area_unit
   ORDER BY c.planted_on DESC, c.number DESC`;

const SETTINGS_SQL = `
  SELECT harvest_at_cost AS "harvestAtCost",
         CASE WHEN harvest_at_cost THEN 'مفعّل' ELSE 'مقفول' END AS "harvestAtCostLabel",
         COALESCE(labor_account, '') AS "laborAccount",
         COALESCE(water_account, '') AS "waterAccount",
         COALESCE(equipment_account, '') AS "equipmentAccount",
         COALESCE(seeds_account, '') AS "seedsAccount",
         COALESCE(other_account, '') AS "otherAccount"
    FROM settings
   WHERE company_id = $1::uuid`;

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
 * The labour types a company starts with, in the order a season runs them.
 *
 * Seeded the first time a company opens «أنواع العمالة», so the farm can record
 * a labour expense on day one and still add its own types - the list belongs to
 * the farm, not to this file.
 */
const DEFAULT_LABOR_KINDS = ['زراعة', 'حصاد', 'ري', 'نقل', 'أخرى'];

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
      const existing = await db.rows(
        'SELECT count(*)::int AS n FROM labor_kinds WHERE company_id = $1::uuid',
        [companyId],
      );
      if (Number(existing[0].n) > 0) return;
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
                                        WHERE e.cycle_id = c.id AND e.company_id = c.company_id), 0),
                unit_cost = CASE
                              WHEN c.harvested_qty > 0 THEN
                                COALESCE((SELECT SUM(e.amount) FROM cycle_expenses e
                                           WHERE e.cycle_id = c.id AND e.company_id = c.company_id), 0) / c.harvested_qty
                              ELSE 0
                            END
          WHERE c.company_id = $1::uuid AND c.id = $2::uuid
      RETURNING c.number, c.total_cost::text AS "totalCost",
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
          handler: async ({ db, body, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const cycleNumber = text(body && body.cycleNumber);
            const kind = text(body && body.kind).toUpperCase();
            const description = text(body && body.description);
            const amount = positive(body && body.amount);
            const expenseDate = dateOrToday(body && body.expenseDate);
            if (!cycleNumber) fail('رقم الدورة مطلوب.');
            if (!KINDS.has(kind)) fail('اختر نوع المصروف (عمالة، معدات، مياه، تقاوي، أسمدة، أو أخرى).');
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
              if (!names.includes(chosen)) {
                fail(
                  `مفيش نوع عمالة اسمه «${chosen}» في الشركة دي. ` +
                    'الإصلاح: اكتب النوع زي ما هو في شاشة «أنواع العمالة»، أو ضيفه من هناك الأول.' +
                    (names.length > 0 ? ` الأنواع المتاحة: ${names.join('، ')}.` : ''),
                );
              }
              laborKind = chosen;
            }

            await db.run(
              `INSERT INTO cycle_expenses (company_id, cycle_id, kind, labor_kind, description, amount, expense_date,
                                           created_by)
                    VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::numeric, $7::date, $8::uuid)`,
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
            const totals = await refreshCycleCost(db, company, cycle.id);
            return {
              item: {
                cycleNumber,
                kind,
                laborKind: laborKind ?? '',
                amount: fixed(amount, 4),
                totalCost: totals.totalCost,
                unitCost: totals.unitCost,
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

            // The same harvest saved again - the button pressed twice, or the
            // person came back and saved the same quantities - is the same
            // harvest, not a second one. Its own cost lines are removed and
            // written again in this same step, so nothing is counted twice.
            const prior = await db.rows(
              `SELECT id FROM cycle_harvests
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

            // What this harvest is worth. Off by default: the program values the
            // crop item itself and the add-on writes no entry at all. When the
            // farm turned it on, the cost of the cycle that has not gone into
            // stock yet is carried in - debited to the stock difference the
            // program's own document credits, and credited to the expense
            // accounts the farm said it pays from.
            const settingsRows = await db.rows(SETTINGS_SQL, [company]);
            const settings = settingsRows[0] ?? null;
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
            let moved;
            try {
              moved = await core.adjustStock({
                documentDate: harvestDate,
                reason: `حصاد ${cycle.crop_name} - الدورة ${cycleNumber}`,
                reclass: 'none',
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
              // its own cost lines go, and the harvest row itself goes unless it
              // was already there from an earlier save.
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
            const settings = rows[0] ?? {
              harvestAtCost: false,
              harvestAtCostLabel: 'مقفول',
              laborAccount: '',
              waterAccount: '',
              equipmentAccount: '',
              seedsAccount: '',
              otherAccount: '',
            };
            return { items: [settings] };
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
            };
            const labels = {
              laborAccount: 'العمالة',
              waterAccount: 'المياه',
              equipmentAccount: 'المعدات',
              seedsAccount: 'التقاوي والأسمدة',
              otherAccount: 'مصروفات أخرى',
            };
            for (const [key, code] of Object.entries(codes)) {
              if (code && !ACCOUNT_CODE.test(code)) {
                fail(
                  `كود حساب ${labels[key]} لازم يكون أرقام دليل الحسابات (من ٢ إلى ٨ أرقام). ` +
                    'الإصلاح: افتح دليل الحسابات وانسخ كود الحساب كما هو، ثم أعد الحفظ.',
                );
              }
            }
            await db.run(
              `INSERT INTO settings (company_id, harvest_at_cost, labor_account, water_account,
                                     equipment_account, seeds_account, other_account, updated_at)
                    VALUES ($1::uuid, $2::boolean, $3, $4, $5, $6, $7, now())
               ON CONFLICT (company_id)
                    DO UPDATE SET harvest_at_cost = EXCLUDED.harvest_at_cost,
                                  labor_account = EXCLUDED.labor_account,
                                  water_account = EXCLUDED.water_account,
                                  equipment_account = EXCLUDED.equipment_account,
                                  seeds_account = EXCLUDED.seeds_account,
                                  other_account = EXCLUDED.other_account,
                                  updated_at = now()`,
              [
                company,
                harvestAtCost,
                codes.laborAccount || null,
                codes.waterAccount || null,
                codes.equipmentAccount || null,
                codes.seedsAccount || null,
                codes.otherAccount || null,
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
            const items = await db.rows(CYCLE_REPORT_SQL, [companyOf(companyId)]);
            return {
              items: items.map((row) => {
                const feddans = inFeddans(row.plantedArea, row.plantedAreaUnit);
                return {
                  ...row,
                  // Blank, not zero, when the cycle has no area to divide by: a
                  // zero would read as "nothing grew" instead of "not known".
                  yieldPerFeddan: feddans ? fixed(Number(row.harvestedQty) / feddans, 4) : '',
                  costPerFeddan: feddans ? fixed(Number(row.totalCost) / feddans, 4) : '',
                };
              }),
            };
          },
        },
      ],
    };
  },
};
