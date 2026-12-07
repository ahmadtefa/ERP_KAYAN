'use strict';

/**
 * The manufacturing add-on.
 *
 * Its data - bills of material, production orders, what each order consumed -
 * lives in its own schema. The only thing it asks the program for is the
 * journal entry a completed order produces, through the frame's `core`
 * door, which applies every rule the ledger already has.
 *
 * Costing rule (decided by the owner, not invented here): the material of the
 * whole planned quantity is consumed, and the cost is spread over the good
 * units only. Waste therefore raises the unit cost of what was actually
 * produced instead of being hidden in a separate expense account.
 */

const BOM_LIST_SQL = `
  SELECT b.id,
         b.code,
         b.name_ar AS "nameAr",
         b.output_qty::text AS "outputQty",
         COUNT(c.id)::int AS "components",
         COALESCE(SUM(c.qty * c.unit_cost), 0)::text AS "materialCost",
         (COALESCE(SUM(c.qty * c.unit_cost), 0) / NULLIF(b.output_qty, 0))::text AS "unitCost"
    FROM boms b
    LEFT JOIN bom_components c ON c.bom_id = b.id
   GROUP BY b.id
   ORDER BY b.code`;

const ORDER_LIST_SQL = `
  SELECT o.id,
         o.number,
         b.code AS "bomCode",
         o.planned_qty::text AS "plannedQty",
         o.produced_qty::text AS "producedQty",
         o.waste_qty::text AS "wasteQty",
         o.waste_percent::text AS "wastePercent",
         o.unit_cost::text AS "unitCost",
         o.material_cost::text AS "materialCost",
         o.status,
         o.journal_number AS "journalNumber",
         o.journal_status AS "journalStatus"
    FROM production_orders o
    JOIN boms b ON b.id = o.bom_id
   ORDER BY o.created_at DESC`;

function text(value) {
  return value === null || value === undefined ? '' : String(value).trim();
}

function positive(value, labelAr) {
  const raw = text(value);
  const parsed = Number(raw);
  if (!raw || !Number.isFinite(parsed) || parsed <= 0) {
    return null;
  }
  return parsed;
}

function money(value, labelAr) {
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

    async function bomByCode(db, code, fail) {
      const rows = await db.rows('SELECT * FROM boms WHERE code = $1', [code]);
      if (rows.length === 0) {
        fail(`مفيش قائمة مواد بالكود «${code}». الإصلاح: راجع كود قائمة المواد أو اعملها الأول.`);
      }
      return rows[0];
    }

    return {
      routes: [
        // ------------------------------------------------------------------
        // Bills of material
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'boms',
          permission: 'plugin.manufacturing.boms.read',
          handler: async ({ db }) => ({ items: await db.rows(BOM_LIST_SQL) }),
        },
        {
          method: 'POST',
          path: 'boms',
          permission: 'plugin.manufacturing.boms.manage',
          handler: async ({ db, body, fail }) => {
            const code = text(body && body.code);
            const nameAr = text(body && body.nameAr);
            const itemId = text(body && body.itemId);
            const outputQty = positive(body && body.outputQty, 'الكمية الناتجة');
            if (!code) fail('كود قائمة المواد مطلوب.');
            if (!nameAr) fail('اسم قائمة المواد مطلوب.');
            if (!itemId) fail('اختر الصنف الناتج من قائمة الأصناف.');
            if (outputQty === null) fail('الكمية الناتجة لازم تكون رقم أكبر من صفر.');

            const existing = await db.rows('SELECT id FROM boms WHERE code = $1', [code]);
            if (existing.length > 0) {
              fail(`فيه قائمة مواد بالكود «${code}» بالفعل. الإصلاح: استخدم كوداً آخر أو أضف المكونات للقائمة الموجودة.`);
            }
            const rows = await db.rows(
              `INSERT INTO boms (code, name_ar, item_id, output_qty)
               VALUES ($1, $2, $3, $4)
               RETURNING id, code, name_ar AS "nameAr", output_qty::text AS "outputQty"`,
              [code, nameAr, itemId, fixed(outputQty, 4)],
            );
            logger.log(`BOM ${code} created`);
            return { item: rows[0] };
          },
        },
        {
          method: 'POST',
          path: 'components',
          permission: 'plugin.manufacturing.boms.manage',
          handler: async ({ db, body, fail }) => {
            const bomCode = text(body && body.bomCode);
            const componentItemId = text(body && body.componentItemId);
            const qty = positive(body && body.qty, 'الكمية');
            const unitCost = money(body && body.unitCost, 'تكلفة الوحدة');
            if (!bomCode) fail('كود قائمة المواد مطلوب.');
            if (!componentItemId) fail('اختر الصنف المكوّن من قائمة الأصناف.');
            if (qty === null) fail('كمية المكوّن لازم تكون رقم أكبر من صفر.');
            if (unitCost === null) fail('تكلفة وحدة المكوّن مطلوبة ولو صفر.');

            const bom = await bomByCode(db, bomCode, fail);
            const rows = await db.rows(
              `INSERT INTO bom_components (bom_id, component_item_id, qty, unit_cost)
               VALUES ($1, $2, $3, $4)
               RETURNING id`,
              [bom.id, componentItemId, fixed(qty, 4), fixed(unitCost, 4)],
            );
            return { item: { id: rows[0].id, bomCode } };
          },
        },

        // ------------------------------------------------------------------
        // Production orders
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'orders',
          permission: 'plugin.manufacturing.orders.read',
          handler: async ({ db }) => ({ items: await db.rows(ORDER_LIST_SQL) }),
        },
        {
          method: 'POST',
          path: 'orders',
          permission: 'plugin.manufacturing.orders.manage',
          handler: async ({ db, body, fail }) => {
            const bomCode = text(body && body.bomCode);
            const qty = positive(body && body.qty, 'الكمية المطلوبة');
            if (!bomCode) fail('كود قائمة المواد مطلوب.');
            if (qty === null) fail('الكمية المطلوبة لازم تكون رقم أكبر من صفر.');

            const bom = await bomByCode(db, bomCode, fail);
            const components = await db.rows('SELECT id FROM bom_components WHERE bom_id = $1', [bom.id]);
            if (components.length === 0) {
              fail(`قائمة المواد «${bomCode}» لسه من غير مكونات، فمش ممكن يطلع منها أمر إنتاج. الإصلاح: أضف مكوناتها الأول.`);
            }
            const seq = await db.rows("SELECT nextval('production_order_number_seq') AS n");
            const number = `PO-${String(seq[0].n).padStart(6, '0')}`;
            const rows = await db.rows(
              `INSERT INTO production_orders (number, bom_id, planned_qty)
               VALUES ($1, $2, $3)
               RETURNING id, number, planned_qty::text AS "plannedQty", status`,
              [number, bom.id, fixed(qty, 4)],
            );
            return { item: rows[0] };
          },
        },
        {
          method: 'POST',
          path: 'orders/complete',
          permission: 'plugin.manufacturing.orders.manage',
          handler: async ({ db, body, core, fail }) => {
            const number = text(body && body.number);
            const producedQty = positive(body && body.producedQty, 'الكمية المنتجة');
            const wasteRaw = text(body && body.wasteQty);
            const wasteQty = wasteRaw === '' ? 0 : Number(wasteRaw);
            if (!number) fail('رقم أمر الإنتاج مطلوب.');
            if (producedQty === null) fail('الكمية السليمة المنتجة لازم تكون رقم أكبر من صفر.');
            if (!Number.isFinite(wasteQty) || wasteQty < 0) fail('الكمية الهالكة لازم تكون صفر أو رقم أكبر.');

            const orders = await db.rows(
              `SELECT o.*, b.code AS bom_code, b.output_qty::text AS bom_output_qty
                 FROM production_orders o
                 JOIN boms b ON b.id = o.bom_id
                WHERE o.number = $1`,
              [number],
            );
            if (orders.length === 0) {
              fail(`مفيش أمر إنتاج بالرقم «${number}». الإصلاح: راجع الرقم من شاشة أوامر الإنتاج.`);
            }
            const order = orders[0];
            if (order.status === 'COMPLETED') {
              fail(`أمر الإنتاج «${number}» متقفل بالفعل، ومش ممكن يتقفل مرتين عشان القيد ما يتكررش.`);
            }

            const components = await db.rows(
              'SELECT component_item_id, qty::text AS qty, unit_cost::text AS unit_cost FROM bom_components WHERE bom_id = $1',
              [order.bom_id],
            );
            const bomOutput = Number(order.bom_output_qty);
            const planned = Number(order.planned_qty);
            const perUnitMaterial = components.reduce(
              (sum, row) => sum + (Number(row.qty) * Number(row.unit_cost)) / bomOutput,
              0,
            );
            const materialCost = perUnitMaterial * planned;
            const goodUnits = producedQty;
            const unitCost = materialCost / goodUnits;
            const wastePercent = (wasteQty / (producedQty + wasteQty)) * 100;
            const today = new Date().toISOString().slice(0, 10);

            // Two balanced entries, the way a factory actually moves cost:
            // material leaves inventory into work in progress, then the
            // completed order leaves work in progress as finished goods. Waste
            // is absorbed here, in the unit cost of the good units.
            const consumption = await core.postJournal({
              entryDate: today,
              description: `صرف مواد لأمر الإنتاج ${number}`,
              lines: [
                {
                  accountRole: 'workInProgress',
                  debit: fixed(materialCost, 2),
                  description: `مواد أمر الإنتاج ${number}`,
                },
                {
                  accountRole: 'inventory',
                  credit: fixed(materialCost, 2),
                  description: `صرف مواد لأمر الإنتاج ${number}`,
                },
              ],
            });
            const receipt = await core.postJournal({
              entryDate: today,
              description: `إنتاج تام لأمر الإنتاج ${number}`,
              lines: [
                {
                  accountRole: 'finishedGoods',
                  debit: fixed(materialCost, 2),
                  description: `إنتاج تام ${number}`,
                },
                {
                  accountRole: 'workInProgress',
                  credit: fixed(materialCost, 2),
                  description: `إقفال مواد تحت التشغيل ${number}`,
                },
              ],
            });

            const journalStatus =
              consumption.status === 'posted' && receipt.status === 'posted' ? 'POSTED' : 'DRAFT';

            await db.run(
              `UPDATE production_orders
                  SET produced_qty = $2,
                      waste_qty = $3,
                      status = 'COMPLETED',
                      material_cost = $4,
                      unit_cost = $5,
                      waste_percent = $6,
                      journal_entry_id = $7,
                      journal_number = $8,
                      journal_status = $9,
                      completed_at = now()
                WHERE id = $1`,
              [
                order.id,
                fixed(producedQty, 4),
                fixed(wasteQty, 4),
                fixed(materialCost, 4),
                fixed(unitCost, 4),
                fixed(wastePercent, 4),
                receipt.id,
                `${consumption.number} / ${receipt.number}`,
                journalStatus,
              ],
            );
            for (const component of components) {
              await db.run(
                `INSERT INTO order_consumptions (order_id, component_item_id, qty, unit_cost)
                 VALUES ($1, $2, $3, $4)`,
                [
                  order.id,
                  component.component_item_id,
                  fixed((Number(component.qty) / bomOutput) * planned, 4),
                  component.unit_cost,
                ],
              );
            }

            return {
              item: {
                number,
                producedQty: fixed(producedQty, 4),
                wasteQty: fixed(wasteQty, 4),
                wastePercent: fixed(wastePercent, 4),
                materialCost: fixed(materialCost, 4),
                unitCost: fixed(unitCost, 4),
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
