'use strict';

/**
 * The advanced manufacturing add-on («تصنيع متقدم»).
 *
 * A separate add-on from the simple one, and separate on purpose: a company runs
 * one of them, never both, so a kilogram of material is never consumed twice.
 * The program's own code is untouched; everything here reaches the program
 * through the frame's doors - a stock movement valued by the program itself, and
 * a journal entry the program posts under the signed-in person's permissions.
 *
 * What it adds over the simple add-on:
 *   - a production order with a life (planned, running, closed) and material
 *     issued and goods received a part at a time;
 *   - recipes that can be multi-level: a component may itself be made;
 *   - standard cost per item, and labour and overhead the order absorbs through
 *     an entry that names the accounts it is carried to;
 *   - substitute materials (one of a group is needed, not all of them) and a
 *     standard scrap allowance on each component;
 *   - the reports a workshop asks for: production by period, cost per item,
 *     scrap, component consumption, and standard against actual.
 *
 * Every table carries the company it belongs to and is read through a filtered
 * view, so two companies on one installation never see each other's orders.
 */

const { randomUUID } = require('node:crypto');

const BOM_LIST_SQL = `
  SELECT b.code,
         COALESCE(b.item_code, '') AS "itemCode",
         b.item_name AS "itemName",
         b.output_qty::text AS "outputQty",
         b.is_active AS "isActive",
         COUNT(l.id)::int AS components,
         COALESCE(b.notes, '') AS notes
    FROM boms b
    LEFT JOIN bom_lines l ON l.bom_id = b.id AND l.company_id = b.company_id
   WHERE b.company_id = $1::uuid
   GROUP BY b.id, b.code, b.item_code, b.item_name, b.output_qty, b.is_active, b.notes
   ORDER BY b.code`;

const BOM_LINE_LIST_SQL = `
  SELECT b.code AS "bomCode",
         b.item_name AS "bomItemName",
         l.component_name AS "componentName",
         l.qty_per_unit::text AS "qtyPerUnit",
         l.scrap_percent::text AS "scrapPercent",
         COALESCE(l.alt_group, '') AS "altGroup"
    FROM bom_lines l
    JOIN boms b ON b.id = l.bom_id AND b.company_id = l.company_id
   WHERE l.company_id = $1::uuid
   ORDER BY b.code, l.component_name`;

const ORDER_LIST_SQL = `
  SELECT o.number,
         o.bom_code AS "bomCode",
         o.item_name AS "itemName",
         o.planned_qty::text AS "plannedQty",
         o.good_qty::text AS "goodQty",
         o.scrap_qty::text AS "scrapQty",
         o.status,
         o.standard_cost::text AS "standardCost",
         (o.material_cost + o.labor_cost + o.overhead_cost)::numeric(19, 4)::text AS "actualCost",
         COALESCE(o.warehouse_name, '') AS "warehouseName",
         COALESCE(o.sales_order_ref, '') AS "salesOrderRef",
         o.started_at::text AS "startedAt",
         o.closed_at::text AS "closedAt"
    FROM production_orders o
   WHERE o.company_id = $1::uuid
   ORDER BY o.created_at DESC
   LIMIT 500`;

const STANDARD_LIST_SQL = `
  SELECT s.item_id AS "itemId",
         COALESCE(s.item_code, '') AS "itemCode",
         s.item_name AS "itemName",
         s.material_cost::text AS "materialCost",
         s.labor_cost::text AS "laborCost",
         s.overhead_cost::text AS "overheadCost",
         s.scrap_percent::text AS "scrapPercent"
    FROM standards s
   WHERE s.company_id = $1::uuid
   ORDER BY s.item_name`;

const PERIOD_SQL = `
  SELECT to_char(COALESCE(o.closed_at::date, o.created_at::date), 'YYYY-MM') AS period,
         COUNT(*)::int AS orders,
         SUM(o.planned_qty)::numeric(18, 4)::text AS "plannedQty",
         SUM(o.good_qty)::numeric(18, 4)::text AS "goodQty",
         SUM(o.scrap_qty)::numeric(18, 4)::text AS "scrapQty",
         SUM(o.material_cost)::numeric(19, 4)::text AS "materialCost",
         SUM(o.labor_cost)::numeric(19, 4)::text AS "laborCost",
         SUM(o.overhead_cost)::numeric(19, 4)::text AS "overheadCost",
         SUM(o.material_cost + o.labor_cost + o.overhead_cost)::numeric(19, 4)::text AS "totalCost"
    FROM production_orders o
   WHERE o.company_id = $1::uuid AND o.status <> 'CANCELLED'
   GROUP BY 1
   ORDER BY 1 DESC`;

const ITEM_COST_SQL = `
  SELECT o.item_id AS "itemId",
         o.item_name AS "itemName",
         COUNT(*)::int AS orders,
         SUM(o.good_qty)::numeric(18, 4)::text AS "goodQty",
         SUM(o.material_cost + o.labor_cost + o.overhead_cost)::numeric(19, 4)::text AS "actualCost",
         CASE WHEN SUM(o.good_qty) > 0
              THEN (SUM(o.material_cost + o.labor_cost + o.overhead_cost) / SUM(o.good_qty))::numeric(19, 4)::text
              ELSE '0.0000' END AS "actualUnitCost",
         COALESCE(MAX(s.material_cost + s.labor_cost + s.overhead_cost), 0)::numeric(19, 4)::text AS "standardUnitCost"
    FROM production_orders o
    LEFT JOIN standards s ON s.company_id = o.company_id AND s.item_id = o.item_id
   WHERE o.company_id = $1::uuid AND o.status <> 'CANCELLED' AND o.good_qty > 0
   GROUP BY o.item_id, o.item_name
   ORDER BY o.item_name`;

const SCRAP_SQL = `
  SELECT o.item_name AS "itemName",
         o.number,
         o.good_qty::text AS "goodQty",
         o.scrap_qty::text AS "scrapQty",
         CASE WHEN (o.good_qty + o.scrap_qty) > 0
              THEN ROUND((o.scrap_qty / (o.good_qty + o.scrap_qty) * 100)::numeric, 2)::text
              ELSE '0.00' END AS "scrapPercent"
    FROM production_orders o
   WHERE o.company_id = $1::uuid AND o.scrap_qty > 0
   ORDER BY o.created_at DESC
   LIMIT 500`;

const SETTINGS_SQL = `
  SELECT COALESCE(labor_account, '') AS "laborAccount",
         COALESCE(overhead_account, '') AS "overheadAccount",
         COALESCE(finished_warehouse, '') AS "finishedWarehouse"
    FROM settings
   WHERE company_id = $1::uuid`;

/**
 * The stores a screen may offer, by what the program says each store is for.
 *
 * `purpose` is the program's own column on its warehouses: RAW for what an order
 * consumes, FINISHED for what it makes. A company that has not marked a single
 * store gets its whole list back instead of an empty one: the filter must never
 * be the reason the work stops.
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

const WORK_CENTER_LIST_SQL = `
  SELECT code,
         name_ar AS "nameAr",
         cost_per_hour::text AS "costPerHour",
         COALESCE(cost_account, '') AS "costAccount",
         is_active AS "isActive"
    FROM work_centers
   WHERE company_id = $1::uuid
   ORDER BY code`;

const ROUTING_LIST_SQL = `
  SELECT b.code AS "bomCode",
         r.step_no AS "stepNo",
         r.work_center_name AS "workCenterName",
         r.minutes_per_unit::text AS "minutesPerUnit",
         COALESCE(r.description, '') AS description
    FROM routings r
    JOIN boms b ON b.id = r.bom_id AND b.company_id = r.company_id
   WHERE r.company_id = $1::uuid
   ORDER BY b.code, r.step_no`;

const ORDER_TIME_LIST_SQL = `
  SELECT o.number,
         t.work_center_name AS "workCenterName",
         t.minutes::text AS minutes,
         t.amount::text AS amount,
         COALESCE(t.journal_number, '') AS "journalNumber",
         t.booked_on::text AS "bookedOn"
    FROM order_time t
    JOIN production_orders o ON o.id = t.order_id AND o.company_id = t.company_id
   WHERE t.company_id = $1::uuid
   ORDER BY t.created_at DESC
   LIMIT 500`;

const QUALITY_LIST_SQL = `
  SELECT o.number,
         q.check_name AS "checkName",
         q.result,
         q.checked_qty::text AS "checkedQty",
         q.rejected_qty::text AS "rejectedQty",
         COALESCE(q.notes, '') AS notes,
         q.checked_on::text AS "checkedOn"
    FROM quality_checks q
    JOIN production_orders o ON o.id = q.order_id AND o.company_id = q.company_id
   WHERE q.company_id = $1::uuid
   ORDER BY q.created_at DESC
   LIMIT 500`;

const BY_PRODUCT_LIST_SQL = `
  SELECT b.code AS "bomCode",
         p.item_name AS "itemName",
         p.qty_per_unit::text AS "qtyPerUnit",
         p.cost_share_percent::text AS "costSharePercent"
    FROM by_products p
    JOIN boms b ON b.id = p.bom_id AND b.company_id = p.company_id
   WHERE p.company_id = $1::uuid
   ORDER BY b.code, p.item_name`;

const ACCOUNT_CODE = /^\d{2,8}$/;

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

    async function orderByNumber(db, companyId, number, fail) {
      const rows = await db.rows(
        'SELECT * FROM production_orders WHERE company_id = $1::uuid AND number = $2',
        [companyId, number],
      );
      if (rows.length === 0) {
        fail(
          `مفيش أمر إنتاج بالرقم «${number}» في الشركة الحالية. ` +
            'الإصلاح: راجع الرقم من شاشة «أوامر الإنتاج».',
        );
      }
      return rows[0];
    }

    /**
     * The materials an order needs, exploded through every level of every recipe
     * down to what is actually bought.
     *
     * A component that has its own active recipe is made, not bought, so the
     * order needs what that recipe needs. A recipe that loops back on itself, or
     * one deeper than six levels, is refused: a loop would never finish, and a
     * deep chain is a data error somebody should look at.
     */
    async function explode(db, companyId, itemId, itemName, multiplier, path, out, fail, level = 0) {
      if (level > 6) {
        fail('الوصفة متعددة المستويات أعمق من ٦ مستويات. الإصلاح: راجع مكونات الوصفات، فيه مكوّن بيفتح مكوّن بلا نهاية.');
      }
      if (path.includes(itemId)) {
        fail('فيه دورة في الوصفات: الصنف بيرجع مكوّن في نفسه. الإصلاح: شيل المكوّن اللي بيعمل الدورة.');
      }
      const boms = await db.rows(
        'SELECT * FROM boms WHERE company_id = $1::uuid AND item_id = $2::uuid AND is_active',
        [companyId, itemId],
      );
      if (boms.length === 0) {
        out.push({ itemId, name: itemName, qty: multiplier, level, altGroup: null, members: null });
        return;
      }
      const bom = boms[0];
      const lines = await db.rows(
        'SELECT * FROM bom_lines WHERE company_id = $1::uuid AND bom_id = $2::uuid ORDER BY component_code, component_name',
        [companyId, bom.id],
      );
      if (lines.length === 0) {
        fail(
          `الوصفة «${bom.code}» لسه من غير مكونات. ` +
            'الإصلاح: ضيف مكوناتها من شاشة «مكوّن في الوصفة»، وبعدها نفّذ الأمر.',
        );
      }
      const seenGroups = new Set();
      for (const line of lines) {
        const group = text(line.alt_group) || null;
        // Substitutes: the order needs one of the group, so only the first line
        // of a group carries the requirement and the rest are its alternatives.
        if (group) {
          if (seenGroups.has(group)) continue;
          seenGroups.add(group);
        }
        const qty =
          (Number(line.qty_per_unit) / Number(bom.output_qty)) *
          multiplier *
          (1 + Number(line.scrap_percent) / 100);
        if (group) {
          const members = lines
            .filter((other) => text(other.alt_group) === group)
            .map((other) => ({
              itemId: other.component_item_id,
              code: other.component_code ?? '',
              name: other.component_name,
            }));
          const first = members[0];
          await explode(db, companyId, first.itemId, first.name, qty, [...path, itemId], out, fail, level + 1);
          out[out.length - 1].altGroup = group;
          out[out.length - 1].members = members;
          continue;
        }
        await explode(db, companyId, line.component_item_id, line.component_name, qty, [...path, itemId], out, fail, level + 1);
      }
    }

    /** Required against issued, per component and per substitute group. */
    async function requirements(db, companyId, order, fail) {
      const leaves = [];
      await explode(db, companyId, order.item_id, order.item_name, Number(order.planned_qty), [], leaves, fail);
      const issued = await db.rows(
        `SELECT component_item_id AS "itemId", SUM(qty)::numeric(18, 4)::text AS qty
           FROM order_issues
          WHERE company_id = $1::uuid AND order_id = $2::uuid
          GROUP BY component_item_id`,
        [companyId, order.id],
      );
      const issuedBy = new Map(issued.map((row) => [row.itemId, Number(row.qty)]));

      const items = new Map();
      for (const leaf of leaves) {
        const key = leaf.altGroup ? `group:${leaf.altGroup}` : `item:${leaf.itemId}`;
        const existing = items.get(key);
        if (existing) {
          existing.required += leaf.qty;
          continue;
        }
        items.set(key, {
          key,
          itemId: leaf.itemId,
          name: leaf.name,
          altGroup: leaf.altGroup,
          members: leaf.members,
          required: leaf.qty,
          level: leaf.level,
        });
      }
      const rows = [];
      for (const entry of items.values()) {
        const ids = entry.members ? entry.members.map((member) => member.itemId) : [entry.itemId];
        const alreadyIssued = ids.reduce((total, id) => total + (issuedBy.get(id) ?? 0), 0);
        const names = entry.members
          ? entry.members.map((member) => member.name).join(' / ')
          : entry.name;
        rows.push({
          itemId: entry.itemId,
          itemName: names,
          altGroup: entry.altGroup ?? '',
          level: entry.level,
          required: fixed(entry.required, 4),
          issued: fixed(alreadyIssued, 4),
          outstanding: fixed(Math.max(entry.required - alreadyIssued, 0), 4),
          memberIds: ids,
        });
      }
      return rows.sort((left, right) => left.level - right.level || left.itemName.localeCompare(right.itemName));
    }

    /** What the order has actually cost the program, in one place. */
    function accumulated(order) {
      return Number(order.material_cost) + Number(order.labor_cost) + Number(order.overhead_cost);
    }

    /**
     * A company runs either the simple manufacturing add-on or this one, never
     * both: two add-ons consuming the same material would take it out of the
     * store twice and neither would be wrong on its own.
     *
     * The frame decides what a company may enable, and the program's code is not
     * this add-on's to change, so the check lives here: every route reads the
     * frame's own activation table - read-only - and refuses with the sentence
     * the person can act on.
     */
    function guarded(routes) {
      return routes.map((route) => ({
        ...route,
        handler: async (context) => {
          const company = companyOf(context.companyId);
          const clash = await context.db.rows(
            `SELECT 1 FROM public.plugin_companies
              WHERE "companyId" = $1::uuid AND "pluginId" = 'manufacturing' AND "enabled"`,
            [company],
          );
          if (clash.length > 0) {
            context.fail(
              'الشركة دي مفعّل عليها إضافة «التصنيع» العادية، و«التصنيع المتقدم» ما يشتغلش معاها في نفس الوقت ' +
                'عشان المخزون ما يتصرفش مرتين. الإصلاح: أوقف إضافة «التصنيع» لهذه الشركة من شاشة الإضافات، وبعدها استخدم «التصنيع المتقدم».',
            );
          }
          return route.handler(context);
        },
      }));
    }

    return {
      routes: guarded([
        // ------------------------------------------------------------------
        // Recipes, including multi-level ones
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'boms',
          permission: 'plugin.manufacturing-pro.boms.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(BOM_LIST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'POST',
          path: 'boms',
          permission: 'plugin.manufacturing-pro.boms.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const code = text(body && body.code);
            const itemId = text(body && body.itemId);
            const outputQty = positive(body && body.outputQty) ?? 1;
            const notes = text(body && body.notes);
            if (!code) fail('كود الوصفة مطلوب. الإصلاح: اكتب كوداً قصيراً تميزه بيه، مثال FG-100.');
            if (!itemId) fail('اختر الصنف اللي الوصفة بتعمله.');
            const item = await core.findItem(itemId);
            if (!item.isStockTracked) {
              fail(`الصنف «${item.nameAr}» مش صنف مخزون، فمش ممكن يكون ناتج وصفة. الإصلاح: علّمه كصنف مخزون.`);
            }
            const duplicate = await db.rows(
              'SELECT code FROM boms WHERE company_id = $1::uuid AND (code = $2 OR item_id = $3::uuid)',
              [company, code, itemId],
            );
            if (duplicate.length > 0) {
              fail(
                `فيه وصفة بالفعل بنفس الكود «${code}» أو لنفس الصنف «${item.nameAr}». ` +
                  'الإصلاح: استخدم الكود الموجود وضيف عليه المكونات.',
              );
            }
            const rows = await db.rows(
              `INSERT INTO boms (company_id, code, item_id, item_code, item_name, output_qty, notes, created_by)
                    VALUES ($1::uuid, $2, $3::uuid, $4, $5, $6::numeric, $7, $8::uuid)
                 RETURNING code, item_name AS "itemName", output_qty::text AS "outputQty"`,
              [company, code, itemId, item.code ?? '', item.nameAr || item.nameEn, fixed(outputQty, 4), notes || null, user?.userId ?? null],
            );
            return { item: rows[0] };
          },
        },
        {
          method: 'POST',
          path: 'boms/lines',
          permission: 'plugin.manufacturing-pro.boms.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const bomCode = text(body && body.bomCode);
            const componentItemId = text(body && body.componentItemId);
            const qtyPerUnit = positive(body && body.qtyPerUnit);
            const scrapPercent = nonNegative(body && body.scrapPercent);
            const altGroup = text(body && body.altGroup);
            if (!bomCode) fail('كود الوصفة مطلوب.');
            if (!componentItemId) fail('اختر المكوّن.');
            if (qtyPerUnit === null) fail('الكمية لكل وحدة لازم تكون رقم أكبر من صفر.');
            if (scrapPercent === null) fail('نسبة الهالك المعيارية لازم تكون صفر أو رقم أكبر.');

            const boms = await db.rows('SELECT * FROM boms WHERE company_id = $1::uuid AND code = $2', [company, bomCode]);
            if (boms.length === 0) {
              fail(`مفيش وصفة بالكود «${bomCode}». الإصلاح: اعمل الوصفة الأول من شاشة «وصفة جديدة».`);
            }
            if (componentItemId === boms[0].item_id) {
              fail('الصنف ما ينفعش يكون مكوّن في نفسه. الإصلاح: اختر مكوّناً مختلفاً.');
            }
            const component = await core.findItem(componentItemId);
            const rows = await db.rows(
              `INSERT INTO bom_lines (company_id, bom_id, component_item_id, component_code, component_name,
                                      qty_per_unit, scrap_percent, alt_group, created_by)
                    VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::numeric, $7::numeric, $8, $9::uuid)
               ON CONFLICT (bom_id, component_item_id)
                    DO UPDATE SET qty_per_unit = EXCLUDED.qty_per_unit,
                                  scrap_percent = EXCLUDED.scrap_percent,
                                  alt_group = EXCLUDED.alt_group
                 RETURNING id`,
              [
                company,
                boms[0].id,
                componentItemId,
                component.code ?? '',
                component.nameAr || component.nameEn,
                fixed(qtyPerUnit, 6),
                fixed(scrapPercent, 4),
                altGroup || null,
                user?.userId ?? null,
              ],
            );
            return { item: { bomCode, componentName: component.nameAr || component.nameEn, qtyPerUnit: fixed(qtyPerUnit, 6) } };
          },
        },
        {
          method: 'GET',
          path: 'boms/lines',
          permission: 'plugin.manufacturing-pro.boms.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(BOM_LINE_LIST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'GET',
          path: 'boms/explosion',
          permission: 'plugin.manufacturing-pro.boms.read',
          handler: async ({ db, query, fail, companyId }) => {
            const company = companyOf(companyId);
            const code = text(query && query.code);
            // One recipe when asked for one; every active recipe otherwise, so
            // the screen shows something useful the moment it opens.
            const boms = code
              ? await db.rows('SELECT * FROM boms WHERE company_id = $1::uuid AND code = $2', [company, code])
              : await db.rows('SELECT * FROM boms WHERE company_id = $1::uuid AND is_active ORDER BY code LIMIT 20', [company]);
            if (boms.length === 0) {
              fail(code ? `مفيش وصفة بالكود «${code}».` : 'مفيش وصفات مسجلة لسه. الإصلاح: اعمل وصفة من شاشة «وصفة جديدة».');
            }
            const items = [];
            for (const bom of boms) {
              const leaves = [];
              await explode(db, company, bom.item_id, bom.item_name, 1, [], leaves, fail);
              for (const leaf of leaves) {
                items.push({
                  bomCode: bom.code,
                  level: leaf.level,
                  itemId: leaf.itemId,
                  itemName: leaf.members ? leaf.members.map((member) => member.name).join(' / ') : leaf.name,
                  altGroup: leaf.altGroup ?? '',
                  qtyPerUnit: fixed(leaf.qty, 6),
                });
              }
            }
            return { items };
          },
        },

        // ------------------------------------------------------------------
        // Standard cost
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'standards',
          permission: 'plugin.manufacturing-pro.reports.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(STANDARD_LIST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'POST',
          path: 'standards',
          permission: 'plugin.manufacturing-pro.standards.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const itemId = text(body && body.itemId);
            const materialCost = nonNegative(body && body.materialCost);
            const laborCost = nonNegative(body && body.laborCost);
            const overheadCost = nonNegative(body && body.overheadCost);
            const scrapPercent = nonNegative(body && body.scrapPercent);
            if (!itemId) fail('اختر الصنف اللي هتسجل تكلفته المعيارية.');
            if (materialCost === null || laborCost === null || overheadCost === null || scrapPercent === null) {
              fail('التكاليف المعيارية ونسبة الهالك لازم تكون أرقاماً صفر أو أكبر.');
            }
            const item = await core.findItem(itemId);
            const rows = await db.rows(
              `INSERT INTO standards (company_id, item_id, item_code, item_name, material_cost, labor_cost,
                                      overhead_cost, scrap_percent, updated_by)
                    VALUES ($1::uuid, $2::uuid, $3, $4, $5::numeric, $6::numeric, $7::numeric, $8::numeric, $9::uuid)
               ON CONFLICT (company_id, item_id)
                    DO UPDATE SET material_cost = EXCLUDED.material_cost,
                                  labor_cost = EXCLUDED.labor_cost,
                                  overhead_cost = EXCLUDED.overhead_cost,
                                  scrap_percent = EXCLUDED.scrap_percent,
                                  item_code = EXCLUDED.item_code,
                                  item_name = EXCLUDED.item_name,
                                  updated_at = now(),
                                  updated_by = EXCLUDED.updated_by
                 RETURNING item_name AS "itemName",
                           (material_cost + labor_cost + overhead_cost)::numeric(19, 4)::text AS "standardUnitCost"`,
              [
                company,
                itemId,
                item.code ?? '',
                item.nameAr || item.nameEn,
                fixed(materialCost, 4),
                fixed(laborCost, 4),
                fixed(overheadCost, 4),
                fixed(scrapPercent, 4),
                user?.userId ?? null,
              ],
            );
            return { item: rows[0] };
          },
        },

        // ------------------------------------------------------------------
        // Production orders
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'orders',
          permission: 'plugin.manufacturing-pro.orders.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(ORDER_LIST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'POST',
          path: 'orders',
          permission: 'plugin.manufacturing-pro.orders.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const bomCode = text(body && body.bomCode);
            const plannedQty = positive(body && body.plannedQty);
            const startRaw = text(body && body.plannedStart);
            const endRaw = text(body && body.plannedEnd);
            const plannedStart = startRaw ? dateOrToday(startRaw) : null;
            const plannedEnd = endRaw ? dateOrToday(endRaw) : null;
            if (!bomCode) fail('كود الوصفة مطلوب.');
            if (plannedQty === null) fail('الكمية المخططة لازم تكون رقم أكبر من صفر.');
            if ((startRaw && plannedStart === null) || (endRaw && plannedEnd === null)) {
              fail('التواريخ لازم تكون بالشكل سنة-شهر-يوم.');
            }

            const boms = await db.rows('SELECT * FROM boms WHERE company_id = $1::uuid AND code = $2', [company, bomCode]);
            if (boms.length === 0) fail(`مفيش وصفة بالكود «${bomCode}». الإصلاح: راجع كود الوصفة.`);
            const bom = boms[0];
            const lines = await db.rows(
              'SELECT 1 FROM bom_lines WHERE company_id = $1::uuid AND bom_id = $2::uuid LIMIT 1',
              [company, bom.id],
            );
            if (lines.length === 0) {
              fail(`الوصفة «${bomCode}» من غير مكونات، فمش ممكن يطلع منها أمر إنتاج. الإصلاح: ضيف مكوناتها الأول.`);
            }

            const standards = await db.rows(
              'SELECT material_cost + labor_cost + overhead_cost AS unit FROM standards WHERE company_id = $1::uuid AND item_id = $2::uuid',
              [company, bom.item_id],
            );
            const standardUnit = standards.length ? Number(standards[0].unit) : 0;
            // The warehouse the order works in, when the workshop names one. The
            // program resolves it inside the signed-in branch, so an order can
            // only point at a shelf this person may move goods on.
            const warehouseCode = text(body && body.warehouseCode);
            const warehouse = warehouseCode ? await core.findWarehouse(warehouseCode) : null;
            const salesOrderRef = text(body && body.salesOrderRef);
            const seq = await nextNumber(db, company, 'order');
            const number = `MP-${String(seq).padStart(6, '0')}`;
            const rows = await db.rows(
              `INSERT INTO production_orders (company_id, number, bom_id, bom_code, item_id, item_code, item_name,
                                              planned_qty, planned_start, planned_end, standard_cost,
                                              warehouse_id, warehouse_name, sales_order_ref, created_by)
                    VALUES ($1::uuid, $2, $3::uuid, $4, $5::uuid, $6, $7, $8::numeric, $9::date, $10::date, $11::numeric,
                            $12::uuid, $13, $14, $15::uuid)
                 RETURNING number, status, planned_qty::text AS "plannedQty", standard_cost::text AS "standardCost",
                           COALESCE(warehouse_name, '') AS "warehouseName", COALESCE(sales_order_ref, '') AS "salesOrderRef"`,
              [
                company,
                number,
                bom.id,
                bom.code,
                bom.item_id,
                bom.item_code ?? '',
                bom.item_name,
                fixed(plannedQty, 4),
                plannedStart,
                plannedEnd,
                fixed(standardUnit * plannedQty, 4),
                warehouse ? warehouse.id : null,
                warehouse ? warehouse.nameAr : null,
                salesOrderRef || null,
                user?.userId ?? null,
              ],
            );
            return { item: rows[0] };
          },
        },
        {
          method: 'GET',
          path: 'orders/components',
          permission: 'plugin.manufacturing-pro.orders.read',
          handler: async ({ db, query, fail, companyId }) => {
            const company = companyOf(companyId);
            const number = text(query && query.number);
            // One order when asked for one; everything running otherwise, which
            // is what a workshop wants to see when it opens the screen.
            const orders = number
              ? [await orderByNumber(db, company, number, fail)]
              : await db.rows(
                  `SELECT * FROM production_orders
                    WHERE company_id = $1::uuid AND status = 'RUNNING'
                    ORDER BY created_at DESC LIMIT 50`,
                  [company],
                );
            if (orders.length === 0) {
              fail('مفيش أوامر إنتاج شغالة. الإصلاح: ابدأ أمراً من شاشة «أوامر الإنتاج» الأول.');
            }
            const items = [];
            for (const order of orders) {
              const rows = await requirements(db, company, order, fail);
              for (const row of rows) {
                items.push({ orderNumber: order.number, ...row });
              }
            }
            return { items };
          },
        },
        {
          method: 'POST',
          path: 'orders/start',
          permission: 'plugin.manufacturing-pro.orders.manage',
          handler: async ({ db, body, fail, companyId }) => {
            const company = companyOf(companyId);
            const number = text(body && body.number);
            const order = await orderByNumber(db, company, number, fail);
            if (order.status !== 'PLANNED') {
              fail(`الأمر «${number}» حالته «${order.status}»، والبدء بيتعمل على أمر مخطط بس.`);
            }
            await db.run(
              `UPDATE production_orders SET status = 'RUNNING', started_at = now()
                WHERE company_id = $1::uuid AND id = $2::uuid`,
              [company, order.id],
            );
            return { item: { number, status: 'RUNNING' } };
          },
        },
        {
          method: 'POST',
          path: 'orders/issue',
          permission: 'plugin.manufacturing-pro.orders.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const number = text(body && body.number);
            const itemId = text(body && body.itemId);
            const requestedQty = positive(body && body.quantity);
            const issueDate = dateOrToday(body && body.issueDate);
            if (!number) fail('رقم أمر الإنتاج مطلوب.');
            if (issueDate === null) fail('تاريخ الصرف لازم يكون بالشكل سنة-شهر-يوم.');
            const order = await orderByNumber(db, company, number, fail);
            if (order.status !== 'RUNNING') {
              fail(`الأمر «${number}» مش شغال (حالته «${order.status}»)، والصرف بيتعمل على أمر شغال.`);
            }

            const rows = await requirements(db, company, order, fail);
            const outstanding = rows.filter((row) => Number(row.outstanding) > 0);
            if (outstanding.length === 0) {
              fail(`كل مكونات الأمر «${number}» اتصرفت بالفعل، مفيش حاجة تتصرف تاني.`);
            }

            let chosen;
            if (itemId) {
              chosen = outstanding.find((row) => row.memberIds.includes(itemId));
              if (!chosen) {
                fail(
                  `الصنف المختار مش من مكونات الأمر «${number}» الناقصة. ` +
                    'الإصلاح: افتح شاشة «مكونات الأمر» واختار مكوّناً منها.',
                );
              }
              const qty = requestedQty ?? Number(chosen.outstanding);
              if (requestedQty !== null && requestedQty > Number(chosen.outstanding)) {
                fail(
                  `المطلوب من «${chosen.itemName}» هو ${chosen.outstanding} بس، والكمية المكتوبة ${requestedQty}. ` +
                    'الإصلاح: اكتب كمية أقل من أو تساوي المطلوب.',
                );
              }
              chosen = [{ ...chosen, issueQty: qty, issueItemId: itemId }];
            } else {
              chosen = outstanding.map((row) => ({ ...row, issueQty: Number(row.outstanding), issueItemId: row.itemId }));
            }

            const runId = randomUUID();
            let moved;
            try {
              moved = await core.adjustStock({
                documentDate: issueDate,
                reason: `صرف مواد لأمر الإنتاج ${number}`,
                // The key is scoped to the company and branch it is stored under,
                // and the document's own column holds 120 characters - the company
                // id in the key pushed it past that and the program refused the move.
                idempotencyKey: `mfgpro:${order.id}:issue:${runId}`,
                ...(order.warehouse_id ? { warehouseId: order.warehouse_id } : {}),
                lines: chosen.map((row) => ({ itemId: row.issueItemId, quantity: fixed(-row.issueQty, 4) })),
              });
            } catch (error) {
              fail(`البرنامج رفض صرف مواد الأمر: ${error.message}`);
            }

            const costsByItem = new Map(moved.lines.map((line) => [line.itemId, line]));
            let addedCost = 0;
            for (const row of chosen) {
              const line = costsByItem.get(row.issueItemId) ?? { unitCost: '0', totalCost: '0' };
              addedCost += Number(line.totalCost);
              await db.run(
                `INSERT INTO order_issues (company_id, order_id, component_item_id, component_code, component_name,
                                           qty, unit_cost, total_cost, stock_document_id, stock_document, issued_on, created_by)
                      SELECT $1::uuid, $2::uuid, $3::uuid, $4, $5, $6::numeric, $7::numeric, $8::numeric,
                             $9::uuid, $10, $11::date, $12::uuid`,
                [
                  company,
                  order.id,
                  row.issueItemId,
                  '',
                  row.itemName,
                  fixed(row.issueQty, 4),
                  fixed(Number(line.unitCost), 4),
                  fixed(Number(line.totalCost), 4),
                  moved.documentId,
                  moved.documentNumber,
                  issueDate,
                  user?.userId ?? null,
                ],
              );
            }
            await db.run(
              `UPDATE production_orders SET material_cost = material_cost + $3::numeric
                WHERE company_id = $1::uuid AND id = $2::uuid`,
              [company, order.id, fixed(addedCost, 4)],
            );
            return {
              item: {
                number,
                stockDocument: moved.documentNumber,
                issuedValue: fixed(addedCost, 4),
                lines: chosen.map((row) => ({ itemName: row.itemName, qty: fixed(row.issueQty, 4) })),
              },
            };
          },
        },
        {
          method: 'POST',
          path: 'orders/cost',
          permission: 'plugin.manufacturing-pro.orders.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const number = text(body && body.number);
            const hours = nonNegative(body && body.hours);
            const laborRate = nonNegative(body && body.laborRate);
            const overheadRate = nonNegative(body && body.overheadRate);
            const costDate = dateOrToday(body && body.costDate);
            if (!number) fail('رقم أمر الإنتاج مطلوب.');
            if (hours === null || laborRate === null || overheadRate === null) {
              fail('الساعات ومعدلات الأجر والتحميل لازم تكون أرقاماً صفر أو أكبر.');
            }
            if (costDate === null) fail('تاريخ القيد لازم يكون بالشكل سنة-شهر-يوم.');
            const order = await orderByNumber(db, company, number, fail);
            if (order.status === 'CLOSED' || order.status === 'CANCELLED') {
              fail(`الأمر «${number}» مقفول أو ملغي، فمش ممكن يتحمّل عليه تكلفة.`);
            }
            const labor = hours * laborRate;
            const overhead = hours * overheadRate;
            if (!(labor + overhead > 0)) fail('إجمالي الأجر والتحميل صفر، مفيش قيد يتعمل.');

            const settings = (await db.rows(SETTINGS_SQL, [company]))[0] ?? { laborAccount: '', overheadAccount: '' };
            if (labor > 0 && !settings.laborAccount) {
              fail('مفيش حساب للأجرة في الإعدادات. الإصلاح: افتح «حفظ إعدادات التصنيع المتقدم» واكتب كود حساب الأجرة.');
            }
            if (overhead > 0 && !settings.overheadAccount) {
              fail('مفيش حساب للتحميل غير المباشر في الإعدادات. الإصلاح: افتح «حفظ إعدادات التصنيع المتقدم» واكتب كود حساب التحميل.');
            }

            const lines = [
              {
                accountRole: 'workInProgress',
                debit: fixed(labor + overhead, 4),
                description: `أجر وتحميل الأمر ${number}`,
              },
            ];
            if (labor > 0) lines.push({ accountCode: settings.laborAccount, credit: fixed(labor, 4), description: `أجرة الأمر ${number}` });
            if (overhead > 0) lines.push({ accountCode: settings.overheadAccount, credit: fixed(overhead, 4), description: `تحميل الأمر ${number}` });

            let journal;
            try {
              journal = await core.postJournal({
                entryDate: costDate,
                description: `أجر وتحميل غير مباشر لأمر الإنتاج ${number}`,
                lines,
              });
            } catch (error) {
              fail(`البرنامج رفض قيد الأجر والتحميل: ${error.message}`);
            }

            for (const [kind, amount] of [['LABOR', labor], ['OVERHEAD', overhead]]) {
              if (!(amount > 0)) continue;
              await db.run(
                `INSERT INTO order_costs (company_id, order_id, kind, hours, rate, amount, journal_id, journal_number,
                                          journal_status, cost_date, created_by)
                      VALUES ($1::uuid, $2::uuid, $3, $4::numeric, $5::numeric, $6::numeric, $7::uuid, $8, $9, $10::date, $11::uuid)`,
                [
                  company,
                  order.id,
                  kind,
                  fixed(hours, 4),
                  fixed(kind === 'LABOR' ? laborRate : overheadRate, 4),
                  fixed(amount, 4),
                  journal.id,
                  journal.number,
                  journal.status,
                  costDate,
                  user?.userId ?? null,
                ],
              );
            }
            await db.run(
              `UPDATE production_orders
                  SET labor_cost = labor_cost + $3::numeric,
                      overhead_cost = overhead_cost + $4::numeric
                WHERE company_id = $1::uuid AND id = $2::uuid`,
              [company, order.id, fixed(labor, 4), fixed(overhead, 4)],
            );
            return {
              item: {
                number,
                labor: fixed(labor, 4),
                overhead: fixed(overhead, 4),
                journal: journal.number,
                journalStatus: journal.status,
              },
            };
          },
        },
        {
          method: 'POST',
          path: 'orders/receipt',
          permission: 'plugin.manufacturing-pro.orders.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const number = text(body && body.number);
            const goodQty = nonNegative(body && body.goodQty);
            const scrapQty = nonNegative(body && body.scrapQty);
            const receivedOn = dateOrToday(body && body.receivedOn);
            if (!number) fail('رقم أمر الإنتاج مطلوب.');
            if (goodQty === null || scrapQty === null) fail('الكميات لازم تكون أرقاماً صفر أو أكبر.');
            if (!(goodQty + scrapQty > 0)) fail('لازم تسجل كمية سليمة أو كمية هالكة.');
            if (receivedOn === null) fail('تاريخ الاستلام لازم يكون بالشكل سنة-شهر-يوم.');
            const order = await orderByNumber(db, company, number, fail);
            if (order.status !== 'RUNNING') {
              fail(`الأمر «${number}» مش شغال (حالته «${order.status}»)، والاستلام بيتعمل على أمر شغال.`);
            }
            const remaining = Number(order.planned_qty) - Number(order.good_qty);
            if (goodQty > remaining) {
              fail(
                `الكمية السليمة المطلوبة من الأمر ${fixed(remaining, 4)}، واللي بتستلمه ${fixed(goodQty, 4)}. ` +
                  'الإصلاح: اكتب كمية في حدود المخطط، أو اعمل أمر إنتاج إضافي.',
              );
            }

            // Incremental costing: what has been spent and not yet carried into
            // stock belongs to the goods received now. A by-product takes the
            // share of that cost the recipe gives it; the main item carries the
            // rest, so the two together add up to what was spent.
            const spent = accumulated(order);
            const delta = spent - Number(order.capitalized_cost);
            const byProducts = await db.rows(
              'SELECT * FROM by_products WHERE company_id = $1::uuid AND bom_id = $2::uuid',
              [company, order.bom_id],
            );
            const shareTotal = Math.min(
              byProducts.reduce((total, row) => total + Number(row.cost_share_percent), 0) / 100,
              1,
            );
            const unitCost = goodQty > 0 ? (delta * (1 - shareTotal)) / goodQty : 0;
            const runId = randomUUID();

            // An item the program tracks by batch comes into stock through a lot,
            // never as a bare quantity. The lot is recorded first - the same way
            // the program's own purchase does it - and the movement names it.
            const finished = await core.findItem(order.item_id);
            // What the order made lands in the workshop's finished-goods store,
            // named once in settings, not in the store its materials left from:
            // a workshop that issues from the raw store and receives into it
            // again has no finished-goods store at all.
            const workshopSettings = (await db.rows(SETTINGS_SQL, [company]))[0] ?? {};
            const finishedWarehouseCode = text(workshopSettings.finishedWarehouse);
            if (!finishedWarehouseCode) {
              fail(
                'مفيش «مخزن المنتج النهائي» متحدد في إعدادات التصنيع المتقدم، فاستلام الإنتاج مش هيدخل أي مخزن. ' +
                  'الإصلاح: افتح «إعدادات التصنيع المتقدم» واختار مخزن المنتج النهائي، وبعدها أعد الاستلام.',
              );
            }
            const finishedWarehouse = await core.findWarehouse(finishedWarehouseCode).catch(() => null);
            if (!finishedWarehouse) {
              fail(
                `مخزن المنتج النهائي «${finishedWarehouseCode}» مش موجود في البرنامج. ` +
                  'الإصلاح: افتح «إعدادات التصنيع المتقدم» واختار مخزن موجود.',
              );
            }
            let batchId = null;
            let lotNumber = null;
            if (finished.requiresBatch) {
              const lot = await core.recordLot({
                itemId: order.item_id,
                warehouseId: finishedWarehouse.id,
                // A produced lot always carries a number: the one the caller gave,
                // or one the lot card can name - a lot with no number cannot be
                // told apart from the next one.
                batchNumber: text(body && body.lotNumber) || `${number}-${runId.slice(0, 6)}`,
                ...(text(body && body.expiryDate) ? { expiryDate: text(body.expiryDate) } : {}),
                quantity: fixed(goodQty + scrapQty, 4),
                unitCost: fixed(unitCost, 4),
                date: receivedOn,
                // The lot names the order that made it, so the program's own lot
                // card leads back to this production order and not to nothing.
                sourceType: 'PRODUCTION_ORDER',
                sourceId: order.id,
                sourceNumber: number,
              });
              batchId = lot.batchId;
              lotNumber = lot.batchNumber;
            }

            let receipt = null;
            let waste = null;
            if (goodQty + scrapQty > 0) {
              const lines = [
                {
                  itemId: order.item_id,
                  quantity: fixed(goodQty + scrapQty, 4),
                  unitCost: fixed(unitCost, 4),
                  ...(batchId ? { batchId } : {}),
                },
              ];
              for (const byProduct of byProducts) {
                const qty = Number(byProduct.qty_per_unit) * goodQty;
                if (!(qty > 0)) continue;
                const value = delta * (Number(byProduct.cost_share_percent) / 100);
                lines.push({
                  itemId: byProduct.item_id,
                  quantity: fixed(qty, 4),
                  unitCost: fixed(value / qty, 4),
                });
              }
              try {
                receipt = await core.adjustStock({
                  documentDate: receivedOn,
                  reason: `إنتاج أمر ${number}`,
                  idempotencyKey: `mfgpro:${order.id}:receipt:${runId}`,
                  warehouseId: finishedWarehouse.id,
                  lines,
                });
              } catch (error) {
                fail(`البرنامج رفض استلام الإنتاج: ${error.message}`);
              }
            }
            if (scrapQty > 0) {
              try {
                waste = await core.adjustStock({
                  documentDate: receivedOn,
                  reason: `هالك أمر ${number}`,
                  idempotencyKey: `mfgpro:${order.id}:waste:${runId}`,
                  warehouseId: finishedWarehouse.id,
                  lines: [{ itemId: order.item_id, quantity: fixed(-scrapQty, 4) }],
                });
              } catch (error) {
                fail(
                  `اتسجل الاستلام في «${receipt ? receipt.documentNumber : '—'}»، وبعدها البرنامج رفض تسجيل الهالك: ${error.message}. ` +
                    'الإصلاح: سجّل الهالك من شاشة المخزون بنفس الكمية، وبعدها راجع الأمر.',
                );
              }
            }

            await db.run(
              `INSERT INTO order_receipts (company_id, order_id, good_qty, scrap_qty, unit_cost, stock_document_id,
                                           stock_document, waste_document_id, waste_document, lot_id, lot_number,
                                           received_on, created_by)
                    VALUES ($1::uuid, $2::uuid, $3::numeric, $4::numeric, $5::numeric, $6::uuid, $7, $8::uuid, $9,
                            $10::uuid, $11, $12::date, $13::uuid)`,
              [
                company,
                order.id,
                fixed(goodQty, 4),
                fixed(scrapQty, 4),
                fixed(unitCost, 4),
                receipt ? receipt.documentId : null,
                receipt ? receipt.documentNumber : null,
                waste ? waste.documentId : null,
                waste ? waste.documentNumber : null,
                batchId,
                lotNumber,
                receivedOn,
                user?.userId ?? null,
              ],
            );
            await db.run(
              `UPDATE production_orders
                  SET good_qty = good_qty + $3::numeric,
                      scrap_qty = scrap_qty + $4::numeric,
                      capitalized_cost = capitalized_cost + $5::numeric
                WHERE company_id = $1::uuid AND id = $2::uuid`,
              [company, order.id, fixed(goodQty, 4), fixed(scrapQty, 4), fixed(delta > 0 ? delta : 0, 4)],
            );
            return {
              item: {
                number,
                goodQty: fixed(goodQty, 4),
                scrapQty: fixed(scrapQty, 4),
                unitCost: fixed(unitCost, 4),
                stockDocument: receipt ? receipt.documentNumber : null,
                wasteDocument: waste ? waste.documentNumber : null,
                lotNumber,
              },
            };
          },
        },
        {
          method: 'POST',
          path: 'orders/close',
          permission: 'plugin.manufacturing-pro.orders.manage',
          handler: async ({ db, body, fail, companyId }) => {
            const company = companyOf(companyId);
            const number = text(body && body.number);
            const order = await orderByNumber(db, company, number, fail);
            if (order.status !== 'RUNNING') {
              fail(`الأمر «${number}» مش شغال (حالته «${order.status}»)، والإقفال بيتعمل على أمر شغال.`);
            }
            if (!(Number(order.good_qty) > 0)) {
              fail(`الأمر «${number}» مفيش فيه استلام سليم، فمش ينفع يقفل. الإصلاح: سجّل الاستلام الأول.`);
            }
            await db.run(
              `UPDATE production_orders SET status = 'CLOSED', closed_at = now()
                WHERE company_id = $1::uuid AND id = $2::uuid`,
              [company, order.id],
            );
            const standard = Number(order.standard_cost);
            const actual = accumulated(order);
            return {
              item: {
                number,
                status: 'CLOSED',
                actualCost: fixed(actual, 4),
                standardCost: fixed(standard, 4),
                variance: fixed(actual - standard, 4),
              },
            };
          },
        },
        {
          method: 'POST',
          path: 'orders/cancel',
          permission: 'plugin.manufacturing-pro.orders.manage',
          handler: async ({ db, body, fail, companyId }) => {
            const company = companyOf(companyId);
            const number = text(body && body.number);
            const reason = text(body && body.reason);
            if (!reason) fail('سبب الإلغاء مطلوب.');
            const order = await orderByNumber(db, company, number, fail);
            if (order.status !== 'PLANNED') {
              fail(`الأمر «${number}» حالته «${order.status}»، والإلغاء بيتعمل على أمر مخطط لسه ما اشتغلش.`);
            }
            await db.run(
              `UPDATE production_orders SET status = 'CANCELLED', cancel_reason = $3
                WHERE company_id = $1::uuid AND id = $2::uuid`,
              [company, order.id, reason],
            );
            return { item: { number, status: 'CANCELLED' } };
          },
        },

        // ------------------------------------------------------------------
        // Work centres, routings, booked time, quality, rework, by-products
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'work-centers',
          permission: 'plugin.manufacturing-pro.orders.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(WORK_CENTER_LIST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'POST',
          path: 'work-centers',
          permission: 'plugin.manufacturing-pro.orders.manage',
          handler: async ({ db, body, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const code = text(body && body.code);
            const nameAr = text(body && body.nameAr);
            const costPerHour = nonNegative(body && body.costPerHour);
            const costAccount = text(body && body.costAccount);
            if (!code) fail('كود مركز العمل مطلوب.');
            if (!nameAr) fail('اسم مركز العمل مطلوب.');
            if (costPerHour === null) fail('تكلفة الساعة لازم تكون صفر أو رقم أكبر.');
            if (costAccount && !ACCOUNT_CODE.test(costAccount)) {
              fail('كود حساب تكلفة مركز العمل لازم يكون أرقام دليل الحسابات (من ٢ إلى ٨ أرقام).');
            }
            const rows = await db.rows(
              `INSERT INTO work_centers (company_id, code, name_ar, cost_per_hour, cost_account, created_by)
                    VALUES ($1::uuid, $2, $3, $4::numeric, $5, $6::uuid)
               ON CONFLICT (company_id, code)
                    DO UPDATE SET name_ar = EXCLUDED.name_ar,
                                  cost_per_hour = EXCLUDED.cost_per_hour,
                                  cost_account = EXCLUDED.cost_account
                 RETURNING code, name_ar AS "nameAr", cost_per_hour::text AS "costPerHour"`,
              [company, code, nameAr, fixed(costPerHour, 4), costAccount || null, user?.userId ?? null],
            );
            return { item: rows[0] };
          },
        },
        {
          method: 'GET',
          path: 'routings',
          permission: 'plugin.manufacturing-pro.boms.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(ROUTING_LIST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'POST',
          path: 'routings',
          permission: 'plugin.manufacturing-pro.boms.manage',
          handler: async ({ db, body, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const bomCode = text(body && body.bomCode);
            const stepNo = positive(body && body.stepNo);
            const workCenterCode = text(body && body.workCenterCode);
            const minutesPerUnit = nonNegative(body && body.minutesPerUnit);
            const description = text(body && body.description);
            if (!bomCode) fail('كود الوصفة مطلوب.');
            if (stepNo === null) fail('رقم الخطوة لازم يكون رقم أكبر من صفر.');
            if (!workCenterCode) fail('كود مركز العمل مطلوب.');
            if (minutesPerUnit === null) fail('الدقائق لكل وحدة لازم تكون صفر أو رقم أكبر.');
            const boms = await db.rows('SELECT * FROM boms WHERE company_id = $1::uuid AND code = $2', [company, bomCode]);
            if (boms.length === 0) fail(`مفيش وصفة بالكود «${bomCode}».`);
            const centers = await db.rows('SELECT * FROM work_centers WHERE company_id = $1::uuid AND code = $2', [company, workCenterCode]);
            if (centers.length === 0) fail(`مفيش مركز عمل بالكود «${workCenterCode}». الإصلاح: سجّله الأول من شاشة «مراكز العمل».`);
            const rows = await db.rows(
              `INSERT INTO routings (company_id, bom_id, step_no, work_center_id, work_center_name, minutes_per_unit, description, created_by)
                    VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6::numeric, $7, $8::uuid)
               ON CONFLICT (bom_id, step_no)
                    DO UPDATE SET work_center_id = EXCLUDED.work_center_id,
                                  work_center_name = EXCLUDED.work_center_name,
                                  minutes_per_unit = EXCLUDED.minutes_per_unit,
                                  description = EXCLUDED.description
                 RETURNING step_no AS "stepNo", work_center_name AS "workCenterName"`,
              [
                company,
                boms[0].id,
                stepNo,
                centers[0].id,
                centers[0].name_ar,
                fixed(minutesPerUnit, 4),
                description || null,
                user?.userId ?? null,
              ],
            );
            return { item: { bomCode, ...rows[0] } };
          },
        },
        {
          method: 'GET',
          path: 'orders/time',
          permission: 'plugin.manufacturing-pro.orders.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(ORDER_TIME_LIST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'POST',
          path: 'orders/time',
          permission: 'plugin.manufacturing-pro.orders.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const number = text(body && body.number);
            const workCenterCode = text(body && body.workCenterCode);
            const minutes = positive(body && body.minutes);
            const bookedOn = dateOrToday(body && body.bookedOn);
            if (!number) fail('رقم أمر الإنتاج مطلوب.');
            if (!workCenterCode) fail('كود مركز العمل مطلوب.');
            if (minutes === null) fail('الدقائق لازم تكون رقم أكبر من صفر.');
            if (bookedOn === null) fail('تاريخ الحجز لازم يكون بالشكل سنة-شهر-يوم.');
            const order = await orderByNumber(db, company, number, fail);
            if (order.status !== 'RUNNING') {
              fail(`الأمر «${number}» مش شغال (حالته «${order.status}»)، والوقت بيتحجز على أمر شغال.`);
            }
            const centers = await db.rows('SELECT * FROM work_centers WHERE company_id = $1::uuid AND code = $2', [company, workCenterCode]);
            if (centers.length === 0) fail(`مفيش مركز عمل بالكود «${workCenterCode}».`);
            const center = centers[0];
            const amount = (minutes / 60) * Number(center.cost_per_hour);
            if (!(amount > 0)) {
              fail(`مركز العمل «${center.name_ar}» تكلفة ساعته صفر، فمفيش قيد يتعمل. الإصلاح: حدّد تكلفة الساعة من شاشة «مراكز العمل».`);
            }
            if (!text(center.cost_account)) {
              fail(
                `مركز العمل «${center.name_ar}» من غير حساب تكلفة. ` +
                  'الإصلاح: افتح شاشة «مراكز العمل» واكتب كود الحساب اللي تكلفة المركز بتتقيّد عليه.',
              );
            }
            let journal;
            try {
              journal = await core.postJournal({
                entryDate: bookedOn,
                description: `وقت على ${center.name_ar} لأمر الإنتاج ${number}`,
                lines: [
                  { accountRole: 'workInProgress', debit: fixed(amount, 4), description: `وقت الأمر ${number}` },
                  { accountCode: text(center.cost_account), credit: fixed(amount, 4), description: `تكلفة ${center.name_ar}` },
                ],
              });
            } catch (error) {
              fail(`البرنامج رفض قيد الوقت: ${error.message}`);
            }
            await db.run(
              `INSERT INTO order_time (company_id, order_id, work_center_id, work_center_name, minutes, rate_per_hour,
                                       amount, journal_id, journal_number, journal_status, booked_on, created_by)
                    VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::numeric, $6::numeric, $7::numeric, $8::uuid, $9, $10, $11::date, $12::uuid)`,
              [
                company,
                order.id,
                center.id,
                center.name_ar,
                fixed(minutes, 4),
                fixed(Number(center.cost_per_hour), 4),
                fixed(amount, 4),
                journal.id,
                journal.number,
                journal.status,
                bookedOn,
                user?.userId ?? null,
              ],
            );
            await db.run(
              `UPDATE production_orders SET labor_cost = labor_cost + $3::numeric
                WHERE company_id = $1::uuid AND id = $2::uuid`,
              [company, order.id, fixed(amount, 4)],
            );
            return { item: { number, workCenter: center.name_ar, amount: fixed(amount, 4), journal: journal.number } };
          },
        },
        {
          method: 'GET',
          path: 'orders/quality',
          permission: 'plugin.manufacturing-pro.orders.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(QUALITY_LIST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'POST',
          path: 'orders/quality',
          permission: 'plugin.manufacturing-pro.orders.manage',
          handler: async ({ db, body, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const number = text(body && body.number);
            const checkName = text(body && body.checkName);
            const result = text(body && body.result).toUpperCase();
            const checkedQty = nonNegative(body && body.checkedQty);
            const rejectedQty = nonNegative(body && body.rejectedQty);
            const notes = text(body && body.notes);
            const checkedOn = dateOrToday(body && body.checkedOn);
            if (!number) fail('رقم أمر الإنتاج مطلوب.');
            if (!checkName) fail('اسم الفحص مطلوب.');
            if (result !== 'PASS' && result !== 'FAIL') fail('نتيجة الفحص لازم تكون «PASS» أو «FAIL».');
            if (checkedQty === null || rejectedQty === null) fail('الكميات لازم تكون أرقاماً صفر أو أكبر.');
            if (rejectedQty > checkedQty) fail('المرفوض أكبر من المفحوص. الإصلاح: راجع الكميات.');
            if (checkedOn === null) fail('تاريخ الفحص لازم يكون بالشكل سنة-شهر-يوم.');
            const order = await orderByNumber(db, company, number, fail);
            if (order.status === 'CANCELLED') fail(`الأمر «${number}» ملغي، فمش ممكن يتسجل عليه فحص.`);
            await db.run(
              `INSERT INTO quality_checks (company_id, order_id, check_name, result, checked_qty, rejected_qty,
                                           notes, checked_on, created_by)
                    VALUES ($1::uuid, $2::uuid, $3, $4, $5::numeric, $6::numeric, $7, $8::date, $9::uuid)`,
              [
                company,
                order.id,
                checkName,
                result,
                fixed(checkedQty, 4),
                fixed(rejectedQty, 4),
                notes || null,
                checkedOn,
                user?.userId ?? null,
              ],
            );
            return { item: { number, checkName, result, rejectedQty: fixed(rejectedQty, 4) } };
          },
        },
        {
          method: 'GET',
          path: 'boms/by-products',
          permission: 'plugin.manufacturing-pro.boms.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(BY_PRODUCT_LIST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'POST',
          path: 'boms/by-products',
          permission: 'plugin.manufacturing-pro.boms.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const bomCode = text(body && body.bomCode);
            const itemId = text(body && body.itemId);
            const qtyPerUnit = positive(body && body.qtyPerUnit);
            const share = nonNegative(body && body.costSharePercent);
            if (!bomCode) fail('كود الوصفة مطلوب.');
            if (!itemId) fail('اختر الصنف الثانوي.');
            if (qtyPerUnit === null) fail('الكمية لكل وحدة لازم تكون رقم أكبر من صفر.');
            if (share === null || share > 100) fail('نسبة تحمّل التكلفة لازم تكون بين صفر و١٠٠.');
            const boms = await db.rows('SELECT * FROM boms WHERE company_id = $1::uuid AND code = $2', [company, bomCode]);
            if (boms.length === 0) fail(`مفيش وصفة بالكود «${bomCode}».`);
            if (itemId === boms[0].item_id) fail('الصنف الأساسي ما ينفعش يكون منتجاً ثانوياً لنفس الوصفة.');
            const item = await core.findItem(itemId);
            const rows = await db.rows(
              `INSERT INTO by_products (company_id, bom_id, item_id, item_code, item_name, qty_per_unit, cost_share_percent, created_by)
                    VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::numeric, $7::numeric, $8::uuid)
               ON CONFLICT (bom_id, item_id)
                    DO UPDATE SET qty_per_unit = EXCLUDED.qty_per_unit,
                                  cost_share_percent = EXCLUDED.cost_share_percent
                 RETURNING item_name AS "itemName", qty_per_unit::text AS "qtyPerUnit"`,
              [
                company,
                boms[0].id,
                itemId,
                item.code ?? '',
                item.nameAr || item.nameEn,
                fixed(qtyPerUnit, 6),
                fixed(share, 4),
                user?.userId ?? null,
              ],
            );
            return { item: { bomCode, ...rows[0] } };
          },
        },
        {
          method: 'POST',
          path: 'orders/rework',
          permission: 'plugin.manufacturing-pro.orders.manage',
          handler: async ({ db, body, fail, user, companyId }) => {
            const company = companyOf(companyId);
            const number = text(body && body.number);
            const order = await orderByNumber(db, company, number, fail);
            if (order.status !== 'CLOSED') {
              fail(`الأمر «${number}» مش منتهي (حالته «${order.status}»)، وإعادة التشغيل بتتعمل على أمر منتهي.`);
            }
            const scrap = Number(order.scrap_qty);
            if (!(scrap > 0)) fail(`الأمر «${number}» مفيش فيه هالك، فمفيش حاجة تتشغّل تاني.`);
            const standards = await db.rows(
              'SELECT material_cost + labor_cost + overhead_cost AS unit FROM standards WHERE company_id = $1::uuid AND item_id = $2::uuid',
              [company, order.item_id],
            );
            const standardUnit = standards.length ? Number(standards[0].unit) : 0;
            const seq = await nextNumber(db, company, 'order');
            const reworkNumber = `MP-${String(seq).padStart(6, '0')}`;
            const rows = await db.rows(
              `INSERT INTO production_orders (company_id, number, bom_id, bom_code, item_id, item_code, item_name,
                                              planned_qty, status, standard_cost, rework_of, rework_of_number, created_by)
                    VALUES ($1::uuid, $2, $3::uuid, $4, $5::uuid, $6, $7, $8::numeric, 'PLANNED', $9::numeric, $10::uuid, $11, $12::uuid)
                 RETURNING number, planned_qty::text AS "plannedQty", status`,
              [
                company,
                reworkNumber,
                order.bom_id,
                order.bom_code,
                order.item_id,
                order.item_code ?? '',
                order.item_name,
                fixed(scrap, 4),
                fixed(standardUnit * scrap, 4),
                order.id,
                order.number,
                user?.userId ?? null,
              ],
            );
            return { item: { ...rows[0], reworkOf: order.number } };
          },
        },

        // ------------------------------------------------------------------
        // Settings: where labour and overhead are carried
        // ------------------------------------------------------------------
        {
          // The accounts the settings screen offers, by name and code: a code
          // typed from memory is how a shift's labour was posted to the wrong
          // account. Only accounts a transfer may post to are offered.
          method: 'GET',
          path: 'choices/accounts',
          permission: 'plugin.manufacturing-pro.settings.manage',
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
          // The accounts the settings screen offers, by name and code: a code
          // typed from memory is how a shift's labour was posted to the wrong
          // account. Only accounts a transfer may post to are offered.
          method: 'GET',
          path: 'choices/cash-accounts',
          permission: 'plugin.manufacturing-pro.settings.manage',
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
          // The stores an order may issue materials out of: the raw-materials
          // ones, so the storekeeper is never offered the store the finished
          // goods are waiting in.
          method: 'GET',
          path: 'choices/raw-warehouses',
          permission: 'plugin.manufacturing-pro.orders.read',
          handler: async ({ db, companyId }) => ({
            items: await warehouseChoices(db, companyOf(companyId), 'RAW'),
          }),
        },
        {
          // The stores a receipt may land in: the finished-goods ones. A company
          // that has not marked any gets its whole list, so the mandatory choice
          // can still be made.
          method: 'GET',
          path: 'choices/finished-warehouses',
          permission: 'plugin.manufacturing-pro.settings.manage',
          handler: async ({ db, companyId }) => ({
            items: await warehouseChoices(db, companyOf(companyId), 'FINISHED'),
          }),
        },
        {
          method: 'GET',
          path: 'settings',
          permission: 'plugin.manufacturing-pro.reports.read',
          handler: async ({ db, companyId }) => {
            const rows = await db.rows(SETTINGS_SQL, [companyOf(companyId)]);
            return {
              items: [rows[0] ?? { laborAccount: '', overheadAccount: '', finishedWarehouse: '' }],
            };
          },
        },
        {
          method: 'POST',
          path: 'settings',
          permission: 'plugin.manufacturing-pro.settings.manage',
          handler: async ({ db, body, core, fail, companyId }) => {
            const company = companyOf(companyId);
            const laborAccount = text(body && body.laborAccount);
            const overheadAccount = text(body && body.overheadAccount);
            for (const [code, label] of [[laborAccount, 'الأجرة'], [overheadAccount, 'التحميل غير المباشر']]) {
              if (code && !ACCOUNT_CODE.test(code)) {
                fail(`كود حساب ${label} لازم يكون أرقام دليل الحسابات (من ٢ إلى ٨ أرقام). الإصلاح: انسخ الكود من دليل الحسابات.`);
              }
            }
            // A box the person did not touch arrives empty, and an empty box
            // keeps the account it already had: activation fills these from the
            // chart, and saving the screen must not wipe them.
            const existing = (await db.rows(SETTINGS_SQL, [company]))[0] ?? {};
            const keepLabor = laborAccount || existing.laborAccount || null;
            const keepOverhead = overheadAccount || existing.overheadAccount || null;
            // The finished-goods store is the workshop's own choice, made once:
            // an empty box keeps the store it already had, so saving the screen
            // never wipes the one a receipt depends on.
            let keepFinished = existing.finishedWarehouse || null;
            const finishedGiven = text(body && body.finishedWarehouse);
            if (finishedGiven) {
              const warehouse = await core.findWarehouse(finishedGiven).catch(() => null);
              if (!warehouse) {
                fail(
                  `مفيش مخزن بالاسم أو الكود «${finishedGiven}» في فرعك. ` +
                    'الإصلاح: اختار مخزن المنتج النهائي من القائمة اللي بتعرض مخازن فرعك.',
                );
              }
              keepFinished = warehouse.code;
            }
            await db.run(
              `INSERT INTO settings (company_id, labor_account, overhead_account, finished_warehouse, updated_at)
                    VALUES ($1::uuid, $2, $3, $4, now())
               ON CONFLICT (company_id)
                    DO UPDATE SET labor_account = EXCLUDED.labor_account,
                                  overhead_account = EXCLUDED.overhead_account,
                                  finished_warehouse = EXCLUDED.finished_warehouse,
                                  updated_at = now()`,
              [company, keepLabor, keepOverhead, keepFinished],
            );
            const rows = await db.rows(SETTINGS_SQL, [company]);
            return { item: rows[0] };
          },
        },

        // ------------------------------------------------------------------
        // Reports
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'reports/period',
          permission: 'plugin.manufacturing-pro.reports.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(PERIOD_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'GET',
          path: 'reports/item-cost',
          permission: 'plugin.manufacturing-pro.reports.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(ITEM_COST_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'GET',
          path: 'reports/scrap',
          permission: 'plugin.manufacturing-pro.reports.read',
          handler: async ({ db, companyId }) => ({
            items: await db.rows(SCRAP_SQL, [companyOf(companyId)]),
          }),
        },
        {
          method: 'GET',
          path: 'reports/consumption',
          permission: 'plugin.manufacturing-pro.reports.read',
          handler: async ({ db, companyId }) => {
            const company = companyOf(companyId);
            const orders = await db.rows(
              `SELECT * FROM production_orders
                WHERE company_id = $1::uuid AND status <> 'CANCELLED'
                ORDER BY created_at DESC LIMIT 200`,
              [company],
            );
            const items = [];
            for (const order of orders) {
              const rows = await requirements(db, company, order, (message) => {
                throw new Error(message);
              });
              for (const row of rows) {
                if (Number(row.issued) === 0) continue;
                items.push({
                  orderNumber: order.number,
                  itemName: row.itemName,
                  required: row.required,
                  issued: row.issued,
                  variance: fixed(Number(row.issued) - Number(row.required), 4),
                });
              }
            }
            return { items };
          },
        },
        {
          method: 'GET',
          path: 'reports/mrp',
          permission: 'plugin.manufacturing-pro.reports.read',
          handler: async ({ db, core, companyId }) => {
            const company = companyOf(companyId);
            const orders = await db.rows(
              `SELECT * FROM production_orders
                WHERE company_id = $1::uuid AND status IN ('PLANNED', 'RUNNING')
                ORDER BY created_at`,
              [company],
            );
            // Everything the open orders still need, added up per component,
            // against what the shelf actually holds right now.
            const totals = new Map();
            for (const order of orders) {
              const rows = await requirements(db, company, order, (message) => {
                throw new Error(message);
              });
              for (const row of rows) {
                const outstanding = Number(row.outstanding);
                if (!(outstanding > 0)) continue;
                const existing = totals.get(row.itemId);
                if (existing) {
                  existing.required += outstanding;
                  existing.orders += 1;
                  continue;
                }
                totals.set(row.itemId, {
                  itemId: row.itemId,
                  itemName: row.itemName,
                  required: outstanding,
                  orders: 1,
                });
              }
            }
            const items = [];
            for (const entry of totals.values()) {
              const available = await core.itemAvailability(entry.itemId);
              const onHand = Number(available.quantity);
              items.push({
                // the row carries the item's own id as well as its name, so a
                // report line can be followed back to the item it is about
                itemId: entry.itemId,
                itemName: entry.itemName,
                required: fixed(entry.required, 4),
                available: fixed(onHand, 4),
                shortage: fixed(Math.max(entry.required - onHand, 0), 4),
                orders: entry.orders,
              });
            }
            return { items: items.sort((left, right) => Number(right.shortage) - Number(left.shortage)) };
          },
        },
        {
          method: 'GET',
          path: 'reports/variance',
          permission: 'plugin.manufacturing-pro.reports.read',
          handler: async ({ db, companyId }) => {
            const company = companyOf(companyId);
            const orders = await db.rows(
              `SELECT number, item_name AS "itemName", planned_qty::text AS "plannedQty",
                      good_qty::text AS "goodQty", scrap_qty::text AS "scrapQty",
                      standard_cost::text AS "standardCost",
                      (material_cost + labor_cost + overhead_cost)::numeric(19, 4)::text AS "actualCost"
                 FROM production_orders
                WHERE company_id = $1::uuid AND status <> 'CANCELLED'
                ORDER BY created_at DESC LIMIT 500`,
              [company],
            );
            return {
              items: orders.map((order) => {
                const standard = Number(order.standardCost);
                const actual = Number(order.actualCost);
                const goodQty = Number(order.goodQty);
                return {
                  number: order.number,
                  itemName: order.itemName,
                  plannedQty: order.plannedQty,
                  goodQty: order.goodQty,
                  standardCost: fixed(standard, 4),
                  actualCost: fixed(actual, 4),
                  variance: fixed(actual - standard, 4),
                  variancePercent:
                    standard > 0 ? fixed(((actual - standard) / standard) * 100, 2) : '0.00',
                  actualUnitCost: goodQty > 0 ? fixed(actual / goodQty, 4) : '0.0000',
                };
              }),
            };
          },
        },
      ]),
    };
  },
};
