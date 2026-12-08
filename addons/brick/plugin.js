'use strict';

/**
 * The brick factory activity pack.
 *
 * It sits on top of the manufacturing add-on (its manifest requires it) and
 * adds what a brick factory needs that a workshop does not: a recipe stated per
 * thousand bricks, two stages, and broken bricks.
 *
 * The stage rule, which is the whole reason this pack exists: bricks that are
 * mixed and pressed are not saleable stock. Their material leaves inventory
 * into work in progress when the order goes to curing, and only when curing
 * ends does it leave work in progress as finished goods. An order cannot be
 * completed straight from mixing, and the same order cannot post the same entry
 * twice.
 *
 * Waste is absorbed, the owner's rule from the manufacturing add-on: the
 * material of the whole planned quantity is spread over the good thousands
 * only, so broken bricks raise the cost of the thousand that are sold.
 *
 * Its data lives in its own schema. The books move only through the frame's
 * `core.postJournal`.
 */

const RECIPE_LIST_SQL = `
  SELECT r.id,
         r.code,
         r.name_ar AS "nameAr",
         COUNT(l.id)::int AS "lines",
         ROUND(COALESCE(SUM(l.qty_per_thousand * l.unit_cost), 0), 4)::text AS "costPerThousand"
    FROM recipes r
    LEFT JOIN recipe_lines l ON l.recipe_id = r.id
   GROUP BY r.id
   ORDER BY r.code`;

const ORDER_LIST_SQL = `
  SELECT o.id,
         o.number,
         r.code AS "recipeCode",
         o.planned_thousands::text AS "plannedThousands",
         o.produced_thousands::text AS "producedThousands",
         o.broken_thousands::text AS "brokenThousands",
         o.waste_percent::text AS "wastePercent",
         o.cost_per_thousand::text AS "costPerThousand",
         o.material_cost::text AS "materialCost",
         o.stage,
         o.journal_number AS "journalNumber",
         o.journal_status AS "journalStatus"
    FROM brick_orders o
    JOIN recipes r ON r.id = o.recipe_id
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

module.exports = {
  activate(context) {
    const logger = context.logger;

    async function recipeByCode(db, code, fail) {
      const rows = await db.rows('SELECT * FROM recipes WHERE code = $1', [code]);
      if (rows.length === 0) {
        fail(`مفيش تركيبة بالكود «${code}». الإصلاح: راجع كود التركيبة أو اعملها الأول من شاشة تركيبات الطوب.`);
      }
      return rows[0];
    }

    async function orderByNumber(db, number, fail) {
      const rows = await db.rows(
        `SELECT o.*, r.code AS recipe_code
           FROM brick_orders o
           JOIN recipes r ON r.id = o.recipe_id
          WHERE o.number = $1`,
        [number],
      );
      if (rows.length === 0) {
        fail(`مفيش أمر طوب بالرقم «${number}». الإصلاح: راجع الرقم من شاشة أوامر الطوب.`);
      }
      return rows[0];
    }

    async function materialCostOf(db, recipeId, plannedThousands) {
      const lines = await db.rows(
        'SELECT material_item_id, qty_per_thousand::text AS qty_per_thousand, unit_cost::text AS unit_cost FROM recipe_lines WHERE recipe_id = $1',
        [recipeId],
      );
      const perThousand = lines.reduce(
        (sum, row) => sum + Number(row.qty_per_thousand) * Number(row.unit_cost),
        0,
      );
      return { lines, perThousand, total: perThousand * plannedThousands };
    }

    return {
      routes: [
        // ------------------------------------------------------------------
        // Recipes
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'recipes',
          permission: 'plugin.brick.recipes.read',
          handler: async ({ db }) => ({ items: await db.rows(RECIPE_LIST_SQL) }),
        },
        {
          method: 'POST',
          path: 'recipes',
          permission: 'plugin.brick.recipes.manage',
          handler: async ({ db, body, fail }) => {
            const code = text(body && body.code);
            const nameAr = text(body && body.nameAr);
            const itemId = text(body && body.itemId);
            if (!code) fail('كود التركيبة مطلوب.');
            if (!nameAr) fail('اسم التركيبة مطلوب.');
            if (!itemId) fail('اختر الصنف الناتج من قائمة الأصناف.');

            const existing = await db.rows('SELECT id FROM recipes WHERE code = $1', [code]);
            if (existing.length > 0) {
              fail(`فيه تركيبة بالكود «${code}» بالفعل. الإصلاح: استخدم كوداً آخر أو ضيف الخامات للتركيبة الموجودة.`);
            }
            const rows = await db.rows(
              `INSERT INTO recipes (code, name_ar, item_id)
               VALUES ($1, $2, $3)
               RETURNING id, code, name_ar AS "nameAr"`,
              [code, nameAr, itemId],
            );
            logger.log(`Brick recipe ${code} created`);
            return { item: rows[0] };
          },
        },
        {
          method: 'POST',
          path: 'recipe-lines',
          permission: 'plugin.brick.recipes.manage',
          handler: async ({ db, body, fail }) => {
            const recipeCode = text(body && body.recipeCode);
            const materialItemId = text(body && body.materialItemId);
            const qtyPerThousand = positive(body && body.qtyPerThousand);
            const unitCost = money(body && body.unitCost);
            if (!recipeCode) fail('كود التركيبة مطلوب.');
            if (!materialItemId) fail('اختر الخامة من قائمة الأصناف.');
            if (qtyPerThousand === null) fail('الكمية لكل ألف طوبة لازم تكون رقم أكبر من صفر.');
            if (unitCost === null) fail('تكلفة وحدة الخامة مطلوبة ولو صفر.');

            const recipe = await recipeByCode(db, recipeCode, fail);
            const duplicate = await db.rows(
              'SELECT id FROM recipe_lines WHERE recipe_id = $1 AND material_item_id = $2',
              [recipe.id, materialItemId],
            );
            if (duplicate.length > 0) {
              fail(
                `الخامة دي موجودة في تركيبة «${recipeCode}» بالفعل. ` +
                  `الإصلاح: عدّل كميتها بدل ما تضيفها تاني.`,
              );
            }
            const rows = await db.rows(
              `INSERT INTO recipe_lines (recipe_id, material_item_id, qty_per_thousand, unit_cost)
               VALUES ($1, $2, $3, $4)
               RETURNING id`,
              [recipe.id, materialItemId, fixed(qtyPerThousand, 4), fixed(unitCost, 4)],
            );
            return { item: { id: rows[0].id, recipeCode } };
          },
        },

        // ------------------------------------------------------------------
        // Brick orders
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'orders',
          permission: 'plugin.brick.orders.read',
          handler: async ({ db }) => ({ items: await db.rows(ORDER_LIST_SQL) }),
        },
        {
          method: 'POST',
          path: 'orders',
          permission: 'plugin.brick.orders.manage',
          handler: async ({ db, body, fail }) => {
            const recipeCode = text(body && body.recipeCode);
            const thousands = positive(body && body.thousands);
            if (!recipeCode) fail('كود التركيبة مطلوب.');
            if (thousands === null) fail('الكمية المطلوبة لازم تكون رقم أكبر من صفر.');

            const recipe = await recipeByCode(db, recipeCode, fail);
            const lines = await db.rows('SELECT id FROM recipe_lines WHERE recipe_id = $1', [recipe.id]);
            if (lines.length === 0) {
              fail(
                `تركيبة «${recipeCode}» لسه من غير خامات، فمش ممكن يطلع منها أمر طوب. ` +
                  `الإصلاح: ضيف خاماتها الأول.`,
              );
            }
            const seq = await db.rows("SELECT nextval('brick_order_number_seq') AS n");
            const number = `BO-${String(seq[0].n).padStart(6, '0')}`;
            const rows = await db.rows(
              `INSERT INTO brick_orders (number, recipe_id, planned_thousands)
               VALUES ($1, $2, $3)
               RETURNING id, number, planned_thousands::text AS "plannedThousands", stage`,
              [number, recipe.id, fixed(thousands, 4)],
            );
            return { item: rows[0] };
          },
        },
        {
          // Mixing and pressing are done: the material leaves inventory into
          // work in progress, and the bricks wait out curing there. This is the
          // step that keeps green bricks out of saleable stock.
          method: 'POST',
          path: 'orders/to-curing',
          permission: 'plugin.brick.orders.manage',
          handler: async ({ db, body, core, fail }) => {
            const number = text(body && body.number);
            if (!number) fail('رقم أمر الطوب مطلوب.');

            const order = await orderByNumber(db, number, fail);
            if (order.stage === 'COMPLETED') {
              fail(`أمر الطوب «${number}» مكتمل بالفعل، ومش ممكن يرجع للتجفيف.`);
            }
            if (order.stage === 'CURING') {
              fail(`أمر الطوب «${number}» في التجفيف والمعالجة بالفعل. الإصلاح: أتمّ الأمر من شاشة إتمام أمر الطوب.`);
            }

            const { lines, total } = await materialCostOf(db, order.recipe_id, Number(order.planned_thousands));
            if (lines.length === 0) {
              fail(`تركيبة أمر الطوب «${number}» من غير خامات، فمش ممكن يتحوّل للتجفيف. الإصلاح: ضيف خامات التركيبة الأول.`);
            }
            const today = new Date().toISOString().slice(0, 10);

            const consumption = await core.postJournal({
              entryDate: today,
              description: `صرف خامات لأمر الطوب ${number}`,
              lines: [
                {
                  accountRole: 'workInProgress',
                  debit: fixed(total, 2),
                  description: `خامات أمر الطوب ${number}`,
                },
                {
                  accountRole: 'inventory',
                  credit: fixed(total, 2),
                  description: `صرف خامات لأمر الطوب ${number}`,
                },
              ],
            });

            await db.run(
              `UPDATE brick_orders
                  SET stage = 'CURING',
                      material_cost = $2,
                      consumption_journal_id = $3,
                      consumption_journal_number = $4,
                      curing_at = now()
                WHERE id = $1`,
              [order.id, fixed(total, 4), consumption.id, consumption.number],
            );
            for (const line of lines) {
              await db.run(
                `INSERT INTO brick_order_consumptions (order_id, material_item_id, qty, unit_cost)
                 VALUES ($1, $2, $3, $4)`,
                [
                  order.id,
                  line.material_item_id,
                  fixed(Number(line.qty_per_thousand) * Number(order.planned_thousands), 4),
                  line.unit_cost,
                ],
              );
            }

            return {
              item: {
                number,
                stage: 'CURING',
                materialCost: fixed(total, 4),
                journal: consumption.number,
                journalStatus: consumption.status,
                needsApproval: consumption.needsApproval,
              },
            };
          },
        },
        {
          // Curing is over: the bricks leave work in progress as finished
          // goods, and the cost of the thousand is settled on the good ones.
          method: 'POST',
          path: 'orders/complete',
          permission: 'plugin.brick.orders.manage',
          handler: async ({ db, body, core, fail }) => {
            const number = text(body && body.number);
            const producedThousands = positive(body && body.producedThousands);
            const brokenRaw = text(body && body.brokenThousands);
            const brokenThousands = brokenRaw === '' ? 0 : Number(brokenRaw);
            if (!number) fail('رقم أمر الطوب مطلوب.');
            if (producedThousands === null) fail('الكمية السليمة (بالألف) لازم تكون رقم أكبر من صفر.');
            if (!Number.isFinite(brokenThousands) || brokenThousands < 0) {
              fail('الكمية المكسورة (بالألف) لازم تكون صفر أو رقم أكبر.');
            }

            const order = await orderByNumber(db, number, fail);
            if (order.stage === 'COMPLETED') {
              fail(`أمر الطوب «${number}» مكتمل بالفعل، ومش ممكن يتقفل مرتين عشان القيد ما يتكررش.`);
            }
            if (order.stage !== 'CURING') {
              fail(
                `أمر الطوب «${number}» لسه في الخلط والكبس. ` +
                  `الإصلاح: حوّله للتجفيف والمعالجة الأول من شاشة التحويل، وبعد ما التجفيف يخلص أتمّه.`,
              );
            }

            const { total } = await materialCostOf(db, order.recipe_id, Number(order.planned_thousands));
            const costPerThousand = total / producedThousands;
            const wastePercent = (brokenThousands / (producedThousands + brokenThousands)) * 100;
            const today = new Date().toISOString().slice(0, 10);

            const receipt = await core.postJournal({
              entryDate: today,
              description: `إنتاج تام لأمر الطوب ${number}`,
              lines: [
                {
                  accountRole: 'finishedGoods',
                  debit: fixed(total, 2),
                  description: `إنتاج تام ${number}`,
                },
                {
                  accountRole: 'workInProgress',
                  credit: fixed(total, 2),
                  description: `إقفال خامات تحت التشغيل ${number}`,
                },
              ],
            });

            await db.run(
              `UPDATE brick_orders
                  SET produced_thousands = $2,
                      broken_thousands = $3,
                      waste_percent = $4,
                      cost_per_thousand = $5,
                      stage = 'COMPLETED',
                      journal_entry_id = $6,
                      journal_number = $7,
                      journal_status = $8,
                      completed_at = now()
                WHERE id = $1`,
              [
                order.id,
                fixed(producedThousands, 4),
                fixed(brokenThousands, 4),
                fixed(wastePercent, 4),
                fixed(costPerThousand, 4),
                receipt.id,
                `${order.consumption_journal_number} / ${receipt.number}`,
                receipt.status === 'posted' ? 'POSTED' : 'DRAFT',
              ],
            );

            return {
              item: {
                number,
                producedThousands: fixed(producedThousands, 4),
                brokenThousands: fixed(brokenThousands, 4),
                wastePercent: fixed(wastePercent, 4),
                materialCost: fixed(total, 4),
                costPerThousand: fixed(costPerThousand, 4),
                stage: 'COMPLETED',
                journalStatus: receipt.status === 'posted' ? 'POSTED' : 'DRAFT',
                journals: [order.consumption_journal_number, receipt.number],
                needsApproval: receipt.needsApproval,
              },
            };
          },
        },
      ],
    };
  },
};
