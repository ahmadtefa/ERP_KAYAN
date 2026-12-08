'use strict';

/**
 * The feed mill activity pack.
 *
 * It sits on top of the manufacturing add-on (its manifest requires it) and
 * adds what a feed mill needs that a general workshop does not: a formula
 * written as a percentage of every ingredient in one ton, packing the good
 * tons into bags, and the cost of the ton.
 *
 * Two rules, both the owner's and neither invented here:
 *  - The percentages of a formula must add up to one ton (100%). An order
 *    cannot be opened on a formula that does not, because the cost and the
 *    consumption would both be wrong.
 *  - Waste is absorbed: the material of the whole planned quantity is
 *    consumed and spread over the good tons only, so waste raises the ton cost
 *    instead of hiding in a separate expense account.
 *
 * Its data lives in its own schema. The books move only through the frame's
 * `core.postJournal`, which applies every rule the ledger already has.
 */

const FORMULA_LIST_SQL = `
  SELECT f.id,
         f.code,
         f.name_ar AS "nameAr",
         COUNT(l.id)::int AS "lines",
         COALESCE(SUM(l.percent), 0)::text AS "percentTotal",
         ROUND(COALESCE(SUM(l.percent * l.cost_per_ton), 0) / 100, 4)::text AS "costPerTon"
    FROM formulas f
    LEFT JOIN formula_lines l ON l.formula_id = f.id
   GROUP BY f.id
   ORDER BY f.code`;

const ORDER_LIST_SQL = `
  SELECT o.id,
         o.number,
         f.code AS "formulaCode",
         o.planned_tons::text AS "plannedTons",
         o.produced_tons::text AS "producedTons",
         o.waste_tons::text AS "wasteTons",
         o.waste_percent::text AS "wastePercent",
         o.bags::text AS "bags",
         o.ton_cost::text AS "tonCost",
         o.material_cost::text AS "materialCost",
         o.status,
         o.journal_number AS "journalNumber",
         o.journal_status AS "journalStatus"
    FROM milling_orders o
    JOIN formulas f ON f.id = o.formula_id
   ORDER BY o.created_at DESC`;

function text(value) {
  return value === null || value === undefined ? '' : String(value).trim();
}

function positive(value) {
  const raw = text(value);
  const parsed = Number(raw);
  if (!raw || !Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

function money(value) {
  const raw = text(value);
  const parsed = Number(raw);
  if (!raw || !Number.isFinite(parsed) || parsed < 0) return null;
  return parsed;
}

function fixed(value, decimals) {
  return Number(value).toFixed(decimals);
}

/** The one-ton rule: percentages are of a single ton, so they must total 100. */
const PERCENT_TOTAL = 100;
const PERCENT_TOLERANCE = 0.01;

module.exports = {
  activate(context) {
    const logger = context.logger;

    async function formulaByCode(db, code, fail) {
      const rows = await db.rows('SELECT * FROM formulas WHERE code = $1', [code]);
      if (rows.length === 0) {
        fail(`مفيش خلطة بالكود «${code}». الإصلاح: راجع كود الخلطة أو اعملها الأول من شاشة خلطات العلف.`);
      }
      return rows[0];
    }

    return {
      routes: [
        // ------------------------------------------------------------------
        // Formulas
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'formulas',
          permission: 'plugin.feed-mill.formulas.read',
          handler: async ({ db }) => ({ items: await db.rows(FORMULA_LIST_SQL) }),
        },
        {
          method: 'POST',
          path: 'formulas',
          permission: 'plugin.feed-mill.formulas.manage',
          handler: async ({ db, body, fail }) => {
            const code = text(body && body.code);
            const nameAr = text(body && body.nameAr);
            const itemId = text(body && body.itemId);
            if (!code) fail('كود الخلطة مطلوب.');
            if (!nameAr) fail('اسم الخلطة مطلوب.');
            if (!itemId) fail('اختر الصنف الناتج من قائمة الأصناف.');

            const existing = await db.rows('SELECT id FROM formulas WHERE code = $1', [code]);
            if (existing.length > 0) {
              fail(`فيه خلطة بالكود «${code}» بالفعل. الإصلاح: استخدم كوداً آخر أو ضيف الخامات للخلطة الموجودة.`);
            }
            const rows = await db.rows(
              `INSERT INTO formulas (code, name_ar, item_id)
               VALUES ($1, $2, $3)
               RETURNING id, code, name_ar AS "nameAr"`,
              [code, nameAr, itemId],
            );
            logger.log(`Feed formula ${code} created`);
            return { item: rows[0] };
          },
        },
        {
          method: 'POST',
          path: 'formula-lines',
          permission: 'plugin.feed-mill.formulas.manage',
          handler: async ({ db, body, fail }) => {
            const formulaCode = text(body && body.formulaCode);
            const ingredientItemId = text(body && body.ingredientItemId);
            const percent = positive(body && body.percent);
            const costPerTon = money(body && body.costPerTon);
            if (!formulaCode) fail('كود الخلطة مطلوب.');
            if (!ingredientItemId) fail('اختر الخامة من قائمة الأصناف.');
            if (percent === null) fail('النسبة لكل طن لازم تكون رقم أكبر من صفر.');
            if (percent > PERCENT_TOTAL) fail('النسبة لكل طن ما تقدرش تزيد عن 100%. الإصلاح: اكتب نسبة الخامة من الطن الواحد.');
            if (costPerTon === null) fail('سعر طن الخامة مطلوب ولو صفر.');

            const formula = await formulaByCode(db, formulaCode, fail);
            const used = await db.rows(
              'SELECT COALESCE(SUM(percent), 0)::text AS total FROM formula_lines WHERE formula_id = $1',
              [formula.id],
            );
            const already = Number(used[0] ? used[0].total : 0);
            if (already + percent > PERCENT_TOTAL + PERCENT_TOLERANCE) {
              fail(
                `مجموع نسب خلطة «${formulaCode}» هيبقى ${fixed(already + percent, 2)}% وده أكبر من الطن الواحد. ` +
                  `الإصلاح: قلّل النسبة، أو عدّل خامة موجودة في الخلطة بدل ما تضيف واحدة جديدة.`,
              );
            }

            const duplicate = await db.rows(
              'SELECT id FROM formula_lines WHERE formula_id = $1 AND ingredient_item_id = $2',
              [formula.id, ingredientItemId],
            );
            if (duplicate.length > 0) {
              fail(
                `الخامة دي موجودة في خلطة «${formulaCode}» بالفعل. ` +
                  `الإصلاح: اعمل خامة جديدة بنسبتها الصح، أو شيل القديمة الأول.`,
              );
            }

            const rows = await db.rows(
              `INSERT INTO formula_lines (formula_id, ingredient_item_id, percent, cost_per_ton)
               VALUES ($1, $2, $3, $4)
               RETURNING id`,
              [formula.id, ingredientItemId, fixed(percent, 4), fixed(costPerTon, 4)],
            );
            return { item: { id: rows[0].id, formulaCode } };
          },
        },

        // ------------------------------------------------------------------
        // Milling orders
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'orders',
          permission: 'plugin.feed-mill.orders.read',
          handler: async ({ db }) => ({ items: await db.rows(ORDER_LIST_SQL) }),
        },
        {
          method: 'POST',
          path: 'orders',
          permission: 'plugin.feed-mill.orders.manage',
          handler: async ({ db, body, fail }) => {
            const formulaCode = text(body && body.formulaCode);
            const tons = positive(body && body.tons);
            if (!formulaCode) fail('كود الخلطة مطلوب.');
            if (tons === null) fail('الكمية المطلوبة لازم تكون رقم أكبر من صفر.');

            const formula = await formulaByCode(db, formulaCode, fail);
            const lines = await db.rows(
              'SELECT COALESCE(SUM(percent), 0)::text AS total, COUNT(*)::int AS count FROM formula_lines WHERE formula_id = $1',
              [formula.id],
            );
            const lineCount = Number(lines[0] ? lines[0].count : 0);
            const percentTotal = Number(lines[0] ? lines[0].total : 0);
            if (lineCount === 0) {
              fail(
                `خلطة «${formulaCode}» لسه من غير خامات، فمش ممكن يطلع منها أمر طحن. ` +
                  `الإصلاح: ضيف خاماتها بنسبها الأول.`,
              );
            }
            if (Math.abs(percentTotal - PERCENT_TOTAL) > PERCENT_TOLERANCE) {
              fail(
                `مجموع نسب خلطة «${formulaCode}» ${fixed(percentTotal, 2)}% مش 100%، يعني الطن مش كامل. ` +
                  `الإصلاح: عدّل النسب لحد ما تبقى 100% وبعدها اعمل أمر الطحن.`,
              );
            }

            const seq = await db.rows("SELECT nextval('milling_order_number_seq') AS n");
            const number = `MO-${String(seq[0].n).padStart(6, '0')}`;
            const rows = await db.rows(
              `INSERT INTO milling_orders (number, formula_id, planned_tons)
               VALUES ($1, $2, $3)
               RETURNING id, number, planned_tons::text AS "plannedTons", status`,
              [number, formula.id, fixed(tons, 4)],
            );
            return { item: rows[0] };
          },
        },
        {
          method: 'POST',
          path: 'orders/complete',
          permission: 'plugin.feed-mill.orders.manage',
          handler: async ({ db, body, core, fail }) => {
            const number = text(body && body.number);
            const producedTons = positive(body && body.producedTons);
            const wasteRaw = text(body && body.wasteTons);
            const wasteTons = wasteRaw === '' ? 0 : Number(wasteRaw);
            const bagSizeKg = Number(text(body && body.bagSizeKg));
            if (!number) fail('رقم أمر الطحن مطلوب.');
            if (producedTons === null) fail('الكمية السليمة (بالطن) لازم تكون رقم أكبر من صفر.');
            if (!Number.isFinite(wasteTons) || wasteTons < 0) fail('الكمية الهالكة (بالطن) لازم تكون صفر أو رقم أكبر.');
            if (!Number.isFinite(bagSizeKg) || bagSizeKg <= 0) {
              fail('وزن الشيكارة مطلوب. الإصلاح: اختار 25 أو 50 كجم من القائمة.');
            }

            const orders = await db.rows(
              `SELECT o.*, f.code AS formula_code
                 FROM milling_orders o
                 JOIN formulas f ON f.id = o.formula_id
                WHERE o.number = $1`,
              [number],
            );
            if (orders.length === 0) {
              fail(`مفيش أمر طحن بالرقم «${number}». الإصلاح: راجع الرقم من شاشة أوامر الطحن.`);
            }
            const order = orders[0];
            if (order.status === 'COMPLETED') {
              fail(`أمر الطحن «${number}» متقفل بالفعل، ومش ممكن يتقفل مرتين عشان القيد ما يتكررش.`);
            }

            const lines = await db.rows(
              `SELECT ingredient_item_id, percent::text AS percent, cost_per_ton::text AS cost_per_ton
                 FROM formula_lines WHERE formula_id = $1 ORDER BY percent DESC`,
              [order.formula_id],
            );
            const plannedTons = Number(order.planned_tons);
            // The cost of one ton of this formula, then the cost of the whole
            // planned quantity: percentages are per ton, so the material of a
            // ten-ton order is ten times the ton cost.
            const costPerTon = lines.reduce(
              (sum, row) => sum + (Number(row.percent) * Number(row.cost_per_ton)) / 100,
              0,
            );
            const materialCost = costPerTon * plannedTons;
            const tonCost = materialCost / producedTons;
            const wastePercent = (wasteTons / (producedTons + wasteTons)) * 100;
            const bags = Math.floor((producedTons * 1000) / bagSizeKg);
            const today = new Date().toISOString().slice(0, 10);

            const consumption = await core.postJournal({
              entryDate: today,
              description: `صرف خامات لأمر الطحن ${number}`,
              lines: [
                {
                  accountRole: 'workInProgress',
                  debit: fixed(materialCost, 2),
                  description: `خامات أمر الطحن ${number}`,
                },
                {
                  accountRole: 'inventory',
                  credit: fixed(materialCost, 2),
                  description: `صرف خامات لأمر الطحن ${number}`,
                },
              ],
            });
            const receipt = await core.postJournal({
              entryDate: today,
              description: `إنتاج تام لأمر الطحن ${number}`,
              lines: [
                {
                  accountRole: 'finishedGoods',
                  debit: fixed(materialCost, 2),
                  description: `إنتاج تام ${number}`,
                },
                {
                  accountRole: 'workInProgress',
                  credit: fixed(materialCost, 2),
                  description: `إقفال خامات تحت التشغيل ${number}`,
                },
              ],
            });

            const journalStatus =
              consumption.status === 'posted' && receipt.status === 'posted' ? 'POSTED' : 'DRAFT';

            await db.run(
              `UPDATE milling_orders
                  SET produced_tons = $2,
                      waste_tons = $3,
                      waste_percent = $4,
                      bag_size_kg = $5,
                      bags = $6,
                      material_cost = $7,
                      ton_cost = $8,
                      status = 'COMPLETED',
                      journal_entry_id = $9,
                      journal_number = $10,
                      journal_status = $11,
                      completed_at = now()
                WHERE id = $1`,
              [
                order.id,
                fixed(producedTons, 4),
                fixed(wasteTons, 4),
                fixed(wastePercent, 4),
                bagSizeKg,
                bags,
                fixed(materialCost, 4),
                fixed(tonCost, 4),
                receipt.id,
                `${consumption.number} / ${receipt.number}`,
                journalStatus,
              ],
            );
            for (const line of lines) {
              await db.run(
                `INSERT INTO milling_order_consumptions (order_id, ingredient_item_id, percent, tons, cost_per_ton)
                 VALUES ($1, $2, $3, $4, $5)`,
                [
                  order.id,
                  line.ingredient_item_id,
                  line.percent,
                  fixed((Number(line.percent) / 100) * plannedTons, 4),
                  line.cost_per_ton,
                ],
              );
            }

            return {
              item: {
                number,
                producedTons: fixed(producedTons, 4),
                wasteTons: fixed(wasteTons, 4),
                wastePercent: fixed(wastePercent, 4),
                bags,
                bagSizeKg,
                costPerTon: fixed(costPerTon, 4),
                materialCost: fixed(materialCost, 4),
                tonCost: fixed(tonCost, 4),
                journalStatus,
                journals: [consumption.number, receipt.number],
                needsApproval: consumption.needsApproval || receipt.needsApproval,
              },
            };
          },
        },
      ],
    };
  },
};
