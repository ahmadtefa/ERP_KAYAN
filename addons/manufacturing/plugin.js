'use strict';

/**
 * The manufacturing add-on — the simple shape the owner asked for.
 *
 * A recipe lives on the finished item (what one unit is made of), and one
 * screen produces: choose the item, say how much came out good and how much was
 * scrapped, and the add-on does three things through the program's own stock
 * door:
 *
 *   1. issues the materials the whole batch needs,
 *   2. receives the finished item at the cost those materials actually cost,
 *   3. moves the scrap out as a movement of its own.
 *
 * The program values the materials, applies its own stock rules, and posts its
 * own documents; the add-on never writes a number into the books itself. The
 * owner's costing rule is applied where it belongs - the material cost of the
 * whole batch is divided over the good units only, so scrap raises the unit cost
 * of what was actually produced instead of hiding in an expense account.
 *
 * Every table this file touches carries the company it belongs to, and every
 * statement filters on it: two companies on one installation share the add-on's
 * schema, and must never see each other's recipes, runs or numbers.
 */

const { randomUUID } = require('node:crypto');

const RECIPE_LIST_SQL = `
  SELECT r.item_id AS "itemId",
         COALESCE(r.item_code, '') AS "itemCode",
         r.item_name AS "itemName",
         COUNT(l.id)::int AS "components",
         COALESCE(r.notes, '') AS notes
    FROM recipes r
    LEFT JOIN recipe_lines l
           ON l.recipe_id = r.id AND l.company_id = r.company_id
   WHERE r.company_id = $1::uuid
   -- Every selected column is grouped: the add-on reads a view, and PostgreSQL
   -- only infers "the other columns follow the primary key" for a real table.
   GROUP BY r.id, r.item_id, r.item_code, r.item_name, r.notes
   ORDER BY r.item_code, r.item_name`;

const RECIPE_LINE_LIST_SQL = `
  SELECT r.item_name AS "itemName",
         l.component_name AS "componentName",
         l.qty_per_unit::text AS "qtyPerUnit"
    FROM recipe_lines l
    JOIN recipes r ON r.id = l.recipe_id AND r.company_id = l.company_id
   WHERE l.company_id = $1::uuid
   ORDER BY r.item_code, r.item_name, l.component_name`;

const PRODUCTION_LIST_SQL = `
  SELECT p.number,
         p.production_date::text AS "productionDate",
         p.item_name AS "itemName",
         p.good_qty::text AS "goodQty",
         p.waste_qty::text AS "wasteQty",
         p.material_cost::text AS "materialCost",
         p.unit_cost::text AS "unitCost",
         COALESCE(p.issue_document, '') AS "issueDocument",
         COALESCE(p.receipt_document, '') AS "receiptDocument",
         COALESCE(p.waste_document, '') AS "wasteDocument"
    FROM productions p
   WHERE p.company_id = $1::uuid
   ORDER BY p.created_at DESC`;

const SETTINGS_SQL = `
  SELECT COALESCE(finished_warehouse, '') AS "finishedWarehouse",
         COALESCE(default_warehouse, '') AS "defaultWarehouse"
    FROM settings
   WHERE company_id = $1::uuid`;

/**
 * The stores a screen may offer, by what the program says each store is for.
 *
 * `purpose` is the program's own column on its warehouses: RAW for what
 * production eats, FINISHED for what it makes. A list that offers both is how a
 * storekeeper ends up issuing materials out of the store the finished goods are
 * waiting in.
 *
 * A company that has not marked a single store yet gets its whole list back
 * instead of an empty one: the filter must never be the reason the work stops,
 * and the settings screen warns that the separation is not set up.
 */
async function warehouseChoices(db, companyId, purpose) {
  const rows = await db.rows(
    `SELECT code AS id,
            COALESCE(NULLIF("nameAr", ''), code) || ' (' || code || ')' AS "nameAr"
       FROM public.warehouses
      WHERE "companyId" = $1::uuid AND "isActive" = true AND "deletedAt" IS NULL
      ORDER BY code`,
    [companyId],
  );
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

function nonNegative(value) {
  const raw = text(value);
  if (!raw) return 0;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return parsed;
}

function fixed(value, decimals) {
  return Number(value).toFixed(decimals);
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

    /**
     * The company every row of this request belongs to. The frame takes it from
     * the signed-in session, so it can never be chosen by the request body.
     */
    function companyOf(companyId) {
      const id = text(companyId);
      if (!id) {
        throw new Error('الإضافة استُدعيت من غير شركة في الجلسة، فمش ممكن تحدد بيانات مين تقرا أو تكتب.');
      }
      return id;
    }

    /** One counter per company, so a company's runs are numbered from one. */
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

    async function recipeOf(db, companyId, itemId) {
      const rows = await db.rows(
        'SELECT * FROM recipes WHERE company_id = $1::uuid AND item_id = $2::uuid',
        [companyId, itemId],
      );
      return rows[0] ?? null;
    }

    return {
      routes: [
        // ------------------------------------------------------------------
        // Recipes: one per finished item, lines per component
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'recipes',
          permission: 'plugin.manufacturing.recipes.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(RECIPE_LIST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'POST',
          path: 'recipes',
          permission: 'plugin.manufacturing.recipes.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const itemId = text(body && body.itemId);
            const notes = text(body && body.notes);
            if (!itemId) fail('اختر الصنف النهائي اللي هتتسجل وصفته.');

            // The program is the authority on what an item is: it answers only
            // for the company in this session, so a foreign id is refused here.
            const item = await core.findItem(itemId);

            const existing = await recipeOf(db, company, itemId);
            if (existing) {
              fail(
                `الصنف «${item.nameAr}» له وصفة مسجلة بالفعل (${existing.item_code || item.code}). ` +
                  'الإصلاح: ضيف المكونات على الوصفة الموجودة من شاشة «مكوّن في الوصفة» بدل عمل وصفة تانية.',
              );
            }

            const rows = await db.rows(
              `INSERT INTO recipes (company_id, item_id, item_code, item_name, notes, created_by)
                    VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::uuid)
                 RETURNING item_id AS "itemId", item_name AS "itemName"`,
              [company, itemId, item.code ?? '', item.nameAr || item.nameEn, notes || null, user?.userId ?? null],
            );
            logger.log(`recipe created for item ${item.code} in company ${company}`);
            return { item: rows[0] };
          },
        },
        {
          method: 'POST',
          path: 'recipes/lines',
          permission: 'plugin.manufacturing.recipes.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const itemId = text(body && body.itemId);
            const componentItemId = text(body && body.componentItemId);
            const qtyPerUnit = positive(body && body.qtyPerUnit);
            if (!itemId) fail('اختر الصنف النهائي اللي بتضيف لمكونات وصفته.');
            if (!componentItemId) fail('اختر المكوّن من قائمة الأصناف.');
            if (qtyPerUnit === null) fail('الكمية لكل وحدة لازم تكون رقم أكبر من صفر.');

            const recipe = await recipeOf(db, company, itemId);
            if (!recipe) {
              const finished = await core.findItem(itemId).catch(() => null);
              fail(
                `الصنف «${finished ? finished.nameAr : itemId}» لسه من غير وصفة. ` +
                  'الإصلاح: اعمل الوصفة الأول من شاشة «وصفة صنف»، وبعدها ضيف المكونات.',
              );
            }
            if (componentItemId === itemId) {
              fail('الصنف ما ينفعش يكون مكوّن من نفسه. الإصلاح: اختر مكوّناً مختلفاً عن الصنف النهائي.');
            }

            const component = await core.findItem(componentItemId);
            const rows = await db.rows(
              `INSERT INTO recipe_lines (company_id, recipe_id, component_item_id, component_code, component_name, qty_per_unit, created_by)
                    VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::numeric, $7::uuid)
               ON CONFLICT (recipe_id, component_item_id)
                    DO UPDATE SET qty_per_unit = EXCLUDED.qty_per_unit
                 RETURNING id, qty_per_unit::text AS "qtyPerUnit"`,
              [
                company,
                recipe.id,
                componentItemId,
                component.code ?? '',
                component.nameAr || component.nameEn,
                fixed(qtyPerUnit, 6),
                user?.userId ?? null,
              ],
            );
            return {
              item: {
                itemId,
                itemName: recipe.item_name,
                componentName: component.nameAr || component.nameEn,
                qtyPerUnit: rows[0].qtyPerUnit,
              },
            };
          },
        },
        {
          method: 'GET',
          path: 'recipes/lines',
          permission: 'plugin.manufacturing.recipes.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(RECIPE_LINE_LIST_SQL, [companyOf(companyId)]),
          }),
        },

        // ------------------------------------------------------------------
        // Production: materials out, finished goods in, scrap out
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'productions',
          permission: 'plugin.manufacturing.productions.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(PRODUCTION_LIST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'POST',
          path: 'productions',
          permission: 'plugin.manufacturing.productions.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const itemId = text(body && body.itemId);
            const goodQty = positive(body && body.goodQty);
            const wasteQty = nonNegative(body && body.wasteQty);
            const productionDate = dateOrToday(body && body.productionDate);
            if (!itemId) fail('اختر الصنف المطلوب إنتاجه.');
            if (goodQty === null) fail('الكمية السليمة لازم تكون رقم أكبر من صفر.');
            if (wasteQty === null) fail('الكمية الهالكة لازم تكون صفر أو رقم أكبر.');
            if (productionDate === null) fail('التاريخ لازم يكون بالشكل سنة-شهر-يوم، مثال 2026-12-13.');

            // Everything that can refuse this run is checked before a single
            // gram moves: a run that fails halfway leaves materials issued and
            // nothing produced.
            const finished = await core.findItem(itemId);
            if (!finished.isStockTracked) {
              fail(
                `الصنف «${finished.nameAr}» مش صنف مخزون، فمش ممكن الإنتاج يضيفه للمخزن. ` +
                  'الإصلاح: علّم الصنف كصنف مخزون من شاشة الأصناف، أو اختر صنفاً تانياً.',
              );
            }
            if (finished.requiresBatch) {
              fail(
                `الصنف «${finished.nameAr}» متابَع بتشغيلة، والإنتاج بيضيفه بدون تشغيلة. ` +
                  'الإصلاح: شيل متابعة التشغيلة من كارت الصنف، أو سجّل الكمية من شاشة المخزون بتشغيلتها.',
              );
            }

            const recipe = await recipeOf(db, company, itemId);
            if (!recipe) {
              fail(
                `الصنف «${finished.nameAr}» لسه من غير وصفة. ` +
                  'الإصلاح: اعمل وصفته من شاشة «وصفة صنف» وضيف مكوناته، وبعدها نفّذ الإنتاج.',
              );
            }
            const components = await db.rows(
              `SELECT component_item_id AS "componentItemId",
                      COALESCE(component_code, '') AS "componentCode",
                      component_name AS "componentName",
                      qty_per_unit::text AS "qtyPerUnit"
                 FROM recipe_lines
                WHERE company_id = $1::uuid AND recipe_id = $2::uuid
                ORDER BY component_name`,
              [company, recipe.id],
            );
            if (components.length === 0) {
              fail(
                `وصفة الصنف «${finished.nameAr}» لسه من غير مكونات، فمفيش حاجة تتصرف للمخزن. ` +
                  'الإصلاح: ضيف مكونات الوصفة الأول من شاشة «مكوّن في الوصفة».',
              );
            }

            // The workshop names its finished-goods store once, in its
            // settings, instead of choosing one at every run: a run that picked
            // a store by hand was a run that could put the product on the wrong
            // shelf while the sales screens sold from another.
            const settings = (await db.rows(SETTINGS_SQL, [company]))[0] ?? {};
            const finishedWarehouseCode = text(settings.finishedWarehouse);
            if (!finishedWarehouseCode) {
              fail(
                'مفيش «مخزن المنتج النهائي» متحدد في إعدادات التصنيع، فالإنتاج مش هيدخل أي مخزن. ' +
                  'الإصلاح: افتح «إعدادات التصنيع» واختار مخزن المنتج النهائي، وبعدها أعد تنفيذ الإنتاج.',
              );
            }
            const finishedWarehouse = await core.findWarehouse(finishedWarehouseCode).catch(() => null);
            if (!finishedWarehouse) {
              fail(
                `مخزن المنتج النهائي «${finishedWarehouseCode}» مش موجود في البرنامج. ` +
                  'الإصلاح: افتح «إعدادات التصنيع» واختار مخزن موجود.',
              );
            }
            // Materials leave the store the workshop named for them, and keep
            // the branch default when it named none.
            const materialsWarehouseCode = text(settings.defaultWarehouse);
            const materialsWarehouse = materialsWarehouseCode
              ? await core.findWarehouse(materialsWarehouseCode).catch(() => null)
              : null;
            if (materialsWarehouseCode && !materialsWarehouse) {
              fail(
                `مخزن صرف المواد الخام «${materialsWarehouseCode}» مش موجود في البرنامج. ` +
                  'الإصلاح: افتح «إعدادات التصنيع» واختار مخزن موجود.',
              );
            }

            const started = goodQty + wasteQty;
            const runId = randomUUID();
            const seq = await nextNumber(db, company, 'production');
            const number = `IN-${String(seq).padStart(6, '0')}`;

            // 1. The materials the whole batch needs leave the store, at the
            // program's own valuation.
            let issue;
            try {
              issue = await core.adjustStock({
                documentDate: productionDate,
                reason: `صرف مواد لإنتاج ${finished.nameAr} - ${number}`,
                idempotencyKey: `mfg:${company}:${runId}:issue`,
                ...(materialsWarehouse ? { warehouseId: materialsWarehouse.id } : {}),
                lines: components.map((component) => ({
                  itemId: component.componentItemId,
                  quantity: fixed(-(Number(component.qtyPerUnit) * started), 4),
                })),
              });
            } catch (error) {
              // Nothing has moved yet, so the program's own sentence is the
              // whole story.
              fail(`البرنامج رفض صرف مواد الإنتاج: ${error.message}`);
            }

            const materialCost = Number(issue.value);
            const unitCost = materialCost / goodQty;

            // 2. What came out, good and scrap together, enters at the cost the
            // materials actually cost. The unit cost is per good unit, which is
            // the owner's rule: scrap is carried by what was produced well.
            let receipt;
            try {
              receipt = await core.adjustStock({
                documentDate: productionDate,
                reason: `إنتاج ${finished.nameAr} - ${number}`,
                idempotencyKey: `mfg:${company}:${runId}:receipt`,
                warehouseId: finishedWarehouse.id,
                lines: [
                  {
                    itemId,
                    quantity: fixed(started, 4),
                    unitCost: fixed(unitCost, 4),
                  },
                ],
              });
            } catch (error) {
              fail(
                `اتصرف المخزون في مستند «${issue.documentNumber}» بقيمة ${issue.value}، وبعدها البرنامج رفض إضافة الإنتاج: ${error.message}. ` +
                  `الإصلاح: ارجع مستند الصرف «${issue.documentNumber}» من شاشة المخزون، وبعدها أعد تنفيذ الإنتاج.`,
              );
            }

            // 3. The scrap leaves as a movement of its own, so the shelf holds
            // the good units and the loss is a document somebody can point at.
            let waste = null;
            if (wasteQty > 0) {
              try {
                waste = await core.adjustStock({
                  documentDate: productionDate,
                  reason: `هالك إنتاج ${finished.nameAr} - ${number}`,
                  idempotencyKey: `mfg:${company}:${runId}:waste`,
                  warehouseId: finishedWarehouse.id,
                  lines: [{ itemId, quantity: fixed(-wasteQty, 4) }],
                });
              } catch (error) {
                fail(
                  `تم صرف المواد في «${issue.documentNumber}» وإضافة الإنتاج في «${receipt.documentNumber}»، وبعدها البرنامج رفض تسجيل الهالك: ${error.message}. ` +
                    'الإصلاح: سجّل الهالك من شاشة المخزون على نفس الصنف بنفس الكمية، وبعدها راجع العملية.',
                );
              }
            }

            const costsByItem = new Map(issue.lines.map((line) => [line.itemId, line]));
            await db.run(
              `INSERT INTO productions (company_id, number, production_date, item_id, item_code, item_name,
                                        good_qty, waste_qty, material_cost, unit_cost,
                                        issue_document_id, issue_document,
                                        receipt_document_id, receipt_document,
                                        waste_document_id, waste_document, reclass_status, created_by)
                    VALUES ($1::uuid, $2, $3::date, $4::uuid, $5, $6,
                            $7::numeric, $8::numeric, $9::numeric, $10::numeric,
                            $11::uuid, $12, $13::uuid, $14, $15::uuid, $16, $17, $18::uuid)`,
              [
                company,
                number,
                productionDate,
                itemId,
                finished.code ?? '',
                finished.nameAr || finished.nameEn,
                fixed(goodQty, 4),
                fixed(wasteQty, 4),
                fixed(materialCost, 4),
                fixed(unitCost, 4),
                issue.documentId,
                issue.documentNumber,
                receipt.documentId,
                receipt.documentNumber,
                waste ? waste.documentId : null,
                waste ? waste.documentNumber : null,
                receipt.reclassStatus,
                user?.userId ?? null,
              ],
            );

            for (const component of components) {
              const moved = costsByItem.get(component.componentItemId);
              const qty = Number(component.qtyPerUnit) * started;
              await db.run(
                `INSERT INTO production_lines (company_id, production_id, component_item_id, component_code,
                                               component_name, qty, unit_cost, total_cost)
                      SELECT $1::uuid, p.id, $3::uuid, $4, $5, $6::numeric, $7::numeric, $8::numeric
                        FROM productions p
                       WHERE p.company_id = $1::uuid AND p.number = $2`,
                [
                  company,
                  number,
                  component.componentItemId,
                  component.componentCode,
                  component.componentName,
                  fixed(qty, 4),
                  fixed(Number(moved ? moved.unitCost : 0), 4),
                  fixed(Number(moved ? moved.totalCost : 0), 4),
                ],
              );
            }

            logger.log(`production ${number} posted for company ${company}: ${goodQty} good, ${wasteQty} scrap`);
            return {
              item: {
                number,
                itemName: finished.nameAr || finished.nameEn,
                goodQty: fixed(goodQty, 4),
                wasteQty: fixed(wasteQty, 4),
                materialCost: fixed(materialCost, 4),
                unitCost: fixed(unitCost, 4),
                issueDocument: issue.documentNumber,
                receiptDocument: receipt.documentNumber,
                wasteDocument: waste ? waste.documentNumber : null,
                needsApproval: receipt.reclassStatus === 'draft',
              },
            };
          },
        },
        // ------------------------------------------------------------------
        // The workshop's own choices: the store it makes into, the store its
        // materials leave from
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'settings',
          permission: 'plugin.manufacturing.recipes.read',
          handler: async ({ db, companyId }) => {
            const rows = await db.rows(SETTINGS_SQL, [companyOf(companyId)]);
            return { items: [rows[0] ?? { finishedWarehouse: '', defaultWarehouse: '' }] };
          },
        },
        {
          method: 'POST',
          path: 'settings',
          permission: 'plugin.manufacturing.settings.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const existing = (await db.rows(SETTINGS_SQL, [company]))[0] ?? {};
            // A box the person did not touch arrives empty, and an empty box
            // keeps the store it already had: saving this screen must not wipe
            // the choice a run depends on.
            let finishedWarehouse = existing.finishedWarehouse || null;
            const finishedGiven = text(body && body.finishedWarehouse);
            if (finishedGiven) {
              const warehouse = await core.findWarehouse(finishedGiven).catch(() => null);
              if (!warehouse) {
                fail(
                  `مفيش مخزن بالاسم أو الكود «${finishedGiven}» في فرعك. ` +
                    'الإصلاح: اختار مخزن المنتج النهائي من القائمة اللي بتعرض مخازن فرعك.',
                );
              }
              finishedWarehouse = warehouse.code;
            }
            let defaultWarehouse = existing.defaultWarehouse || null;
            const materialsGiven = text(body && body.defaultWarehouse);
            if (materialsGiven) {
              const warehouse = await core.findWarehouse(materialsGiven).catch(() => null);
              if (!warehouse) {
                fail(
                  `مفيش مخزن بالاسم أو الكود «${materialsGiven}» في فرعك. ` +
                    'الإصلاح: اختار مخزن صرف المواد الخام من القائمة اللي بتعرض مخازن فرعك.',
                );
              }
              defaultWarehouse = warehouse.code;
            }
            await db.run(
              `INSERT INTO settings (company_id, finished_warehouse, default_warehouse, updated_at, updated_by)
                    VALUES ($1::uuid, $2, $3, now(), $4::uuid)
               ON CONFLICT (company_id)
                    DO UPDATE SET finished_warehouse = EXCLUDED.finished_warehouse,
                                  default_warehouse = EXCLUDED.default_warehouse,
                                  updated_at = now(),
                                  updated_by = EXCLUDED.updated_by`,
              [company, finishedWarehouse, defaultWarehouse, user?.userId ?? null],
            );
            const rows = await db.rows(SETTINGS_SQL, [company]);
            return { item: rows[0] };
          },
        },
        {
          // The stores a run may issue materials out of: the ones the program
          // says are for raw materials, so the storekeeper is never offered the
          // store the finished goods are waiting in.
          method: 'GET',
          path: 'choices/raw-warehouses',
          permission: 'plugin.manufacturing.recipes.read',
          handler: async ({ db, companyId }) => ({
            items: await warehouseChoices(db, companyOf(companyId), 'RAW'),
          }),
        },
        {
          // The stores a run may make into: the finished-goods ones. A company
          // that has not marked any gets its whole list, so the mandatory choice
          // can still be made - the settings warning says the separation is not
          // set up yet.
          method: 'GET',
          path: 'choices/finished-warehouses',
          permission: 'plugin.manufacturing.recipes.read',
          handler: async ({ db, companyId }) => ({
            items: await warehouseChoices(db, companyOf(companyId), 'FINISHED'),
          }),
        },
      ],
    };
  },
};
