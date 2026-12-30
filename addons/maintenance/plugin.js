'use strict';

/**
 * The maintenance add-on («الصيانة»).
 *
 * A workshop takes a customer's device, inspects it, fits spare parts from the
 * store, charges for the visit and the work, and invoices the lot. The order is
 * the document the workshop actually works from; the invoice is the program's
 * own sales invoice, because a customer's balance, their statement and the tax
 * on the bill belong to the program and not to an add-on.
 *
 * Two rules shape everything below, and both were decided by the owner:
 *
 *  - Parts leave the store when they are issued to the order, not when the
 *    invoice is written. Their value goes to work in progress at the real cost
 *    the program's own valuation produced, and the invoice turns that work in
 *    progress into cost of goods sold. A device that sits a week on the bench
 *    therefore never shows stock that has already walked out of the door.
 *
 *  - Reversing the invoice is not the same as the parts coming back. A return
 *    is its own step, on its own document, and only it puts goods back on the
 *    shelf.
 *
 * The add-on's own data lives in its own schema. The program is asked for the
 * three things it alone can do - value a stock movement, post the entry that
 * moves that value, and raise a customer invoice - through the frame's doors.
 */

const STATUS = {
  DRAFT: 'مسودة',
  WAITING_PART: 'بانتظار قطعة',
  IN_PROGRESS: 'تحت التنفيذ',
  DELIVERED: 'مسلَّم',
  CANCELLED: 'ملغي',
};

const KIND = {
  INSPECTION: 'رسوم كشف',
  LABOR: 'أجرة صيانة',
  DISCOUNT: 'خصم',
};

/** Where an order may go next. A delivered or cancelled order is finished. */
const TRANSITIONS = {
  DRAFT: ['WAITING_PART', 'IN_PROGRESS', 'CANCELLED'],
  WAITING_PART: ['IN_PROGRESS', 'CANCELLED'],
  IN_PROGRESS: ['DELIVERED', 'CANCELLED'],
  DELIVERED: [],
  CANCELLED: [],
};

const ORDER_LIST_SQL = `
  WITH l AS (
    SELECT order_id,
           SUM(CASE WHEN kind = 'INSPECTION' THEN amount ELSE 0 END) AS inspection,
           SUM(CASE WHEN kind = 'LABOR' THEN amount ELSE 0 END) AS labor,
           SUM(CASE WHEN kind = 'DISCOUNT' THEN amount ELSE 0 END) AS discount
      FROM service_lines
     GROUP BY order_id
  ), p AS (
    SELECT order_id,
           SUM(quantity * unit_price) AS parts_revenue,
           SUM(GREATEST(issued_qty - returned_qty, 0) * cost_per_unit) AS parts_cost
      FROM order_parts
     GROUP BY order_id
  )
  SELECT o.id,
         o.number,
         o.order_date::text AS "orderDate",
         o.customer_name AS "customerName",
         COALESCE(o.device_name, '') AS "deviceName",
         COALESCE(o.technician_name, '') AS "technicianName",
         o.status,
         o.no_parts AS "noParts",
         COALESCE(o.invoice_number, '') AS "invoiceNumber",
         COALESCE(o.invoice_total, 0)::numeric(19, 4)::text AS "invoiceTotal",
         COALESCE(o.invoice_subtotal,
                  COALESCE(l.inspection, 0) + COALESCE(l.labor, 0)
                  + COALESCE(p.parts_revenue, 0) - COALESCE(l.discount, 0))::numeric(19, 4)::text AS "netRevenue",
         COALESCE(p.parts_cost, 0)::numeric(19, 4)::text AS "partsCost",
         (COALESCE(o.invoice_subtotal,
                   COALESCE(l.inspection, 0) + COALESCE(l.labor, 0)
                   + COALESCE(p.parts_revenue, 0) - COALESCE(l.discount, 0))
          - COALESCE(p.parts_cost, 0))::numeric(19, 4)::text AS "profit"
    FROM orders o
    LEFT JOIN l ON l.order_id = o.id
    LEFT JOIN p ON p.order_id = o.id
   WHERE ($1::text IS NULL OR o.status = $1::text)
   ORDER BY o.order_date DESC, o.number DESC
   LIMIT 500`;

const ORDER_PROFIT_SQL = `
  WITH l AS (
    SELECT order_id,
           SUM(CASE WHEN kind = 'INSPECTION' THEN amount ELSE 0 END) AS inspection,
           SUM(CASE WHEN kind = 'LABOR' THEN amount ELSE 0 END) AS labor,
           SUM(CASE WHEN kind = 'DISCOUNT' THEN amount ELSE 0 END) AS discount
      FROM service_lines
     GROUP BY order_id
  ), p AS (
    SELECT order_id,
           SUM(quantity * unit_price) AS parts_revenue,
           SUM(GREATEST(issued_qty - returned_qty, 0) * cost_per_unit) AS parts_cost
      FROM order_parts
     GROUP BY order_id
  )
  SELECT o.number,
         o.order_date::text AS "orderDate",
         o.customer_name AS "customerName",
         COALESCE(p.parts_revenue, 0)::numeric(19, 4)::text AS "partsRevenue",
         COALESCE(l.labor, 0)::numeric(19, 4)::text AS "laborRevenue",
         COALESCE(l.inspection, 0)::numeric(19, 4)::text AS "inspectionRevenue",
         COALESCE(l.discount, 0)::numeric(19, 4)::text AS "discount",
         COALESCE(o.invoice_subtotal, 0)::numeric(19, 4)::text AS "netRevenue",
         COALESCE(p.parts_cost, 0)::numeric(19, 4)::text AS "partsCost",
         (COALESCE(o.invoice_subtotal, 0) - COALESCE(p.parts_cost, 0))::numeric(19, 4)::text AS "profit",
         CASE WHEN COALESCE(o.invoice_subtotal, 0) = 0 THEN '0.00'
              ELSE ROUND(((COALESCE(o.invoice_subtotal, 0) - COALESCE(p.parts_cost, 0))
                          / o.invoice_subtotal * 100)::numeric, 2)::text
         END AS "margin"
    FROM orders o
    LEFT JOIN l ON l.order_id = o.id
    LEFT JOIN p ON p.order_id = o.id
   WHERE o.invoiced_at IS NOT NULL
   ORDER BY o.order_date DESC, o.number DESC
   LIMIT 500`;

const PERIOD_PROFIT_SQL = `
  WITH l AS (
    SELECT order_id,
           SUM(CASE WHEN kind = 'INSPECTION' THEN amount ELSE 0 END) AS inspection,
           SUM(CASE WHEN kind = 'LABOR' THEN amount ELSE 0 END) AS labor,
           SUM(CASE WHEN kind = 'DISCOUNT' THEN amount ELSE 0 END) AS discount
      FROM service_lines
     GROUP BY order_id
  ), p AS (
    SELECT order_id,
           SUM(quantity * unit_price) AS parts_revenue,
           SUM(GREATEST(issued_qty - returned_qty, 0) * cost_per_unit) AS parts_cost
      FROM order_parts
     GROUP BY order_id
  )
  SELECT to_char(o.order_date, 'YYYY-MM') AS "period",
         COUNT(*)::int AS "orders",
         SUM(COALESCE(p.parts_revenue, 0))::numeric(19, 4)::text AS "partsRevenue",
         SUM(COALESCE(l.labor, 0))::numeric(19, 4)::text AS "laborRevenue",
         SUM(COALESCE(l.inspection, 0))::numeric(19, 4)::text AS "inspectionRevenue",
         SUM(COALESCE(l.discount, 0))::numeric(19, 4)::text AS "discount",
         SUM(COALESCE(o.invoice_subtotal, 0))::numeric(19, 4)::text AS "netRevenue",
         SUM(COALESCE(p.parts_cost, 0))::numeric(19, 4)::text AS "partsCost",
         (SUM(COALESCE(o.invoice_subtotal, 0)) - SUM(COALESCE(p.parts_cost, 0)))::numeric(19, 4)::text AS "profit"
    FROM orders o
    LEFT JOIN l ON l.order_id = o.id
    LEFT JOIN p ON p.order_id = o.id
   WHERE o.invoiced_at IS NOT NULL
   GROUP BY 1
   ORDER BY 1 DESC`;

const TECHNICIAN_SQL = `
  WITH l AS (
    SELECT order_id,
           SUM(CASE WHEN kind IN ('INSPECTION', 'LABOR') THEN amount ELSE 0 END)
           - SUM(CASE WHEN kind = 'DISCOUNT' THEN amount ELSE 0 END) AS net
      FROM service_lines
     GROUP BY order_id
  ), p AS (
    SELECT order_id, SUM(GREATEST(issued_qty - returned_qty, 0) * cost_per_unit) AS parts_cost
      FROM order_parts
     GROUP BY order_id
  )
  SELECT COALESCE(NULLIF(btrim(o.technician_name), ''), 'بدون فني') AS "technicianName",
         COUNT(*)::int AS "orders",
         COUNT(*) FILTER (WHERE o.status = 'DELIVERED')::int AS "delivered",
         COALESCE(ROUND(AVG(
           CASE WHEN o.delivered_at IS NOT NULL
                THEN EXTRACT(EPOCH FROM (o.delivered_at - o.order_date::timestamptz)) / 86400.0
           END)::numeric, 2), 0)::text AS "averageDays",
         COUNT(*) FILTER (
           WHERE o.status IN ('DRAFT', 'WAITING_PART', 'IN_PROGRESS')
             AND o.order_date < CURRENT_DATE - INTERVAL '7 days'
         )::int AS "lateOrders",
         SUM(COALESCE(o.invoice_subtotal, COALESCE(l.net, 0)))::numeric(19, 4)::text AS "netRevenue",
         (SUM(COALESCE(o.invoice_subtotal, COALESCE(l.net, 0))) - SUM(COALESCE(p.parts_cost, 0)))::numeric(19, 4)::text AS "profit"
    FROM orders o
    LEFT JOIN l ON l.order_id = o.id
    LEFT JOIN p ON p.order_id = o.id
   GROUP BY 1
   ORDER BY COUNT(*) DESC, 1`;

const FAULT_SQL = `
  SELECT COALESCE(NULLIF(btrim(o.device_name), ''), 'جهاز غير مسمى') AS "deviceName",
         COALESCE(o.serial, '') AS "serial",
         o.customer_name AS "customerName",
         COUNT(*)::int AS "ordersCount",
         MAX(o.order_date)::text AS "lastOrderDate",
         (ARRAY_AGG(o.fault ORDER BY o.order_date DESC, o.number DESC))[1] AS "lastFault"
    FROM orders o
   GROUP BY 1, 2, 3
   ORDER BY COUNT(*) DESC, MAX(o.order_date) DESC
   LIMIT 300`;

const OPEN_ORDER_SQL = `
  SELECT o.number,
         o.customer_name AS "customerName",
         COALESCE(o.device_name, '') AS "deviceName",
         COALESCE(o.technician_name, '') AS "technicianName",
         o.status,
         o.order_date::text AS "orderDate",
         (CURRENT_DATE - o.order_date)::int AS "ageDays",
         (SELECT COUNT(*)::int FROM part_moves m WHERE m.order_id = o.id AND m.kind = 'ISSUE') AS "partsIssued"
    FROM orders o
   WHERE o.status IN ('DRAFT', 'WAITING_PART', 'IN_PROGRESS')
   ORDER BY o.order_date ASC, o.number ASC
   LIMIT 500`;

const DEVICE_LIST_SQL = `
  SELECT d.id,
         d.customer_name AS "customerName",
         d.name_ar AS "nameAr",
         COALESCE(d.brand, '') AS "brand",
         COALESCE(d.model, '') AS "model",
         COALESCE(d.serial, '') AS "serial",
         (SELECT COUNT(*)::int FROM orders o WHERE o.device_id = d.id) AS "ordersCount",
         (SELECT MAX(o.order_date)::text FROM orders o WHERE o.device_id = d.id) AS "lastServiceDate"
    FROM devices d
   ORDER BY d.name_ar, d.created_at
   LIMIT 500`;

const DEVICE_HISTORY_SQL = `
  SELECT COALESCE(o.device_name, '') AS "deviceName",
         COALESCE(o.serial, '') AS "serial",
         o.customer_name AS "customerName",
         o.number,
         o.order_date::text AS "orderDate",
         o.fault,
         o.status,
         COALESCE(o.invoice_total, 0)::numeric(19, 4)::text AS "invoiceTotal"
    FROM orders o
   ORDER BY COALESCE(o.device_name, ''), o.order_date DESC, o.number DESC
   LIMIT 500`;

const ORDER_PARTS_SQL = `
  SELECT p.id,
         p.item_id AS "itemId",
         COALESCE(p.item_code, '') AS "itemCode",
         COALESCE(p.item_name, '') AS "itemName",
         p.quantity::text AS "quantity",
         p.unit_price::text AS "unitPrice",
         p.issued_qty::text AS "issuedQty",
         p.returned_qty::text AS "returnedQty",
         p.cost_per_unit::text AS "costPerUnit",
         (p.quantity * p.unit_price)::numeric(19, 4)::text AS "lineTotal"
    FROM order_parts p
   WHERE p.order_id = $1::uuid
   ORDER BY p.created_at`;

const ORDER_LINES_SQL = `
  SELECT id, kind, COALESCE(description, '') AS description, amount::text AS "amount"
    FROM service_lines
   WHERE order_id = $1::uuid
   ORDER BY created_at`;

const ORDER_MOVES_SQL = `
  SELECT kind,
         COALESCE(item_name, '') AS "itemName",
         quantity::text AS "quantity",
         cost::text AS "cost",
         COALESCE(stock_document_number, '') AS "stockDocumentNumber",
         COALESCE(reclass_status, '') AS "reclassStatus",
         moved_at::text AS "movedAt"
    FROM part_moves
   WHERE order_id = $1::uuid
   ORDER BY moved_at DESC`;

const SETTINGS_SQL = `
  SELECT COALESCE(default_warehouse, '') AS "defaultWarehouse"
    FROM settings
   WHERE company_id = $1::uuid`;

/**
 * The stores a parts issue may offer, by what the program says each store is
 * for: the raw-materials ones, so whoever issues a part is never offered the
 * store the finished goods are waiting in. A company that has marked no store
 * gets its whole list back, so the filter never stops the work.
 */
async function warehouseChoices(db, companyId) {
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
        AND purpose::text = 'RAW'`,
    [companyId],
  );
  if (marked.length === 0) return rows;
  const wanted = new Set(marked.map((row) => row.code));
  return rows.filter((row) => wanted.has(row.id));
}

function text(value) {
  return value === null || value === undefined ? '' : String(value).trim();
}

/** A number as a fixed four-decimal string, which is the scale every amount is kept at. */
function money(value) {
  return Number(value).toFixed(4);
}

function number(value, labelAr, fail, options = {}) {
  const raw = text(value);
  const parsed = Number(raw);
  if (!raw || !Number.isFinite(parsed)) {
    fail(`${labelAr} لازم يكون رقم. الإصلاح: اكتب ${labelAr} بالأرقام وأعد المحاولة.`);
  }
  if (options.positive && parsed <= 0) {
    fail(`${labelAr} لازم يكون أكبر من صفر. الإصلاح: اكتب قيمة صحيحة وأعد المحاولة.`);
  }
  if (options.notNegative && parsed < 0) {
    fail(`${labelAr} ما ينفعش يكون بالسالب. الإصلاح: اكتب قيمة موجبة وأعد المحاولة.`);
  }
  return parsed;
}

/** `YYYY-MM-DD`, or today when nobody named a date. */
function dateOnly(value, fallbackToday = true) {
  const raw = text(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  if (!raw && fallbackToday) return new Date().toISOString().slice(0, 10);
  return null;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

module.exports = {
  activate(context) {
    const logger = context.logger;

    async function orderByNumber(db, rawNumber, fail) {
      const orderNumber = text(rawNumber);
      if (!orderNumber) {
        fail('رقم أمر الصيانة مطلوب. الإصلاح: اكتب رقم الأمر زي SP-2026-00001.');
      }
      const rows = await db.rows('SELECT * FROM orders WHERE number = $1', [orderNumber]);
      if (rows.length === 0) {
        fail(`مفيش أمر صيانة بالرقم «${orderNumber}». الإصلاح: راجع رقم الأمر من شاشة أوامر الصيانة.`);
      }
      return rows[0];
    }

    function requireEditable(order, fail) {
      if (order.status === 'CANCELLED') {
        fail(`الأمر ${order.number} ملغي، فمش ممكن يتعدّل. الإصلاح: اعمل أمر جديد لو العميل رجع.`);
      }
      if (order.status === 'DELIVERED') {
        fail(`الأمر ${order.number} اتسلّم بالفعل، فمش ممكن يتعدّل. الإصلاح: اعمل أمر جديد لأي شغل جديد.`);
      }
      if (order.invoice_id) {
        fail(`الأمر ${order.number} اتعملت له فاتورة، فمش ممكن يتعدّل. الإصلاح: لو فيه تصحيح، اعمله بعكس الفاتورة أو بأمر جديد.`);
      }
    }

    async function recalculatePartsCost(db, orderId) {
      const rows = await db.rows(
        `SELECT COALESCE(SUM(GREATEST(issued_qty - returned_qty, 0) * cost_per_unit), 0)::numeric(19, 4)::text AS cost
           FROM order_parts WHERE order_id = $1::uuid`,
        [orderId],
      );
      const cost = text(rows[0] && rows[0].cost) || '0';
      await db.run('UPDATE orders SET parts_cost = $2::numeric WHERE id = $1::uuid', [orderId, cost]);
      return cost;
    }

    return {
      routes: [
        // ------------------------------------------------------------------
        // Orders
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'orders',
          permission: 'plugin.maintenance.orders.read',
          handler: async ({ db, query }) => {
            const status = text(query && query.status).toUpperCase();
            const allowed = Object.keys(STATUS);
            return { items: await db.rows(ORDER_LIST_SQL, [allowed.includes(status) ? status : null]) };
          },
        },
        {
          method: 'POST',
          path: 'orders',
          permission: 'plugin.maintenance.orders.manage',
          handler: async ({ db, body, core, fail, companyId }) => {
            const source = body || {};
            const customerId = text(source.customerId);
            if (!customerId) {
              fail('العميل مطلوب. الإصلاح: اختر العميل من شاشة العملاء قبل حفظ أمر الصيانة.');
            }
            const customer = await core.findCustomer(customerId);
            const fault = text(source.fault);
            if (!fault) {
              fail('وصف العطل مطلوب. الإصلاح: اكتب اللي العميل بيشتكي منه.');
            }
            const orderDate = dateOnly(source.orderDate);
            if (!orderDate) {
              fail('تاريخ الأمر غير صالح. الإصلاح: اكتب التاريخ بالشكل YYYY-MM-DD.');
            }

            let deviceId = null;
            let deviceName = text(source.deviceName);
            let serial = text(source.serial);
            const requestedDevice = text(source.deviceId);
            if (requestedDevice) {
              const devices = await db.rows('SELECT * FROM devices WHERE id = $1::uuid', [requestedDevice]);
              const device = devices[0];
              if (!device) {
                fail('الجهاز المختار مش موجود في الإضافة. الإصلاح: أضف الجهاز من شاشة الأجهزة أولاً.');
              }
              if (device.customer_id !== customerId) {
                fail(`الجهاز «${device.name_ar}» مسجّل على عميل تاني. الإصلاح: اختر جهاز من أجهزة العميل المختار، أو صحّح العميل.`);
              }
              deviceId = device.id;
              deviceName = deviceName || device.name_ar;
              serial = serial || text(device.serial);
            }

            const taxRate = text(source.taxRate) === ''
              ? 14
              : number(source.taxRate, 'نسبة الضريبة', fail, { notNegative: true });
            const noParts = source.noParts === true || text(source.noParts) === 'true';
            const year = orderDate.slice(0, 4);
            // One counter per company: an order number means the same thing in
            // every company, and a company's series starts at one. The insert
            // both reads and advances the counter in one statement, so two
            // people saving at the same moment cannot draw the same number.
            const sequence = await db.rows(
              `INSERT INTO number_series (company_id, name, last_value)
                    VALUES ($1::uuid, $2, 1)
               ON CONFLICT (company_id, name)
                    DO UPDATE SET last_value = number_series.last_value + 1
                 RETURNING last_value::text AS value`,
              [companyId, `order-${year}`],
            );
            const orderNumber = `SP-${year}-${String(sequence[0].value).padStart(5, '0')}`;

            const created = await db.rows(
              `INSERT INTO orders (number, order_date, customer_id, customer_name, device_id, device_name, serial,
                                   fault, technician_name, warehouse_id, tax_rate, no_parts, notes, created_by)
               VALUES ($1, $2::date, $3::uuid, $4, $5::uuid, $6, $7, $8, $9, $10::uuid, $11::numeric, $12, $13, $14::uuid)
               RETURNING id, number, status`,
              [
                orderNumber,
                orderDate,
                customerId,
                customer.nameAr || customer.nameEn || customer.code || '',
                deviceId,
                deviceName || null,
                serial || null,
                fault,
                text(source.technicianName) || null,
                text(source.warehouseId) || null,
                money(taxRate),
                noParts,
                text(source.notes) || null,
                text(source.createdBy) || null,
              ],
            );
            logger.log(`maintenance order ${orderNumber} created`);
            return { item: created[0] };
          },
        },
        {
          method: 'GET',
          path: 'orders/:id',
          permission: 'plugin.maintenance.orders.read',
          handler: async ({ db, params, fail }) => {
            // The id the shell has, or the number the person reads on the
            // order: both name the same order, and the detail screen is opened
            // from a row that carries the number.
            const rows = await db.rows(
              `SELECT * FROM orders
                WHERE number = $1 OR (CASE WHEN $1 ~ '^[0-9a-fA-F-]{36}$' THEN id = $1::uuid ELSE false END)`,
              [params.id],
            );
            const order = rows[0];
            if (!order) fail('أمر الصيانة مش موجود.');
            return {
              item: order,
              parts: await db.rows(ORDER_PARTS_SQL, [order.id]),
              serviceLines: await db.rows(ORDER_LINES_SQL, [order.id]),
              moves: await db.rows(ORDER_MOVES_SQL, [order.id]),
            };
          },
        },
        {
          method: 'POST',
          path: 'orders/status',
          permission: 'plugin.maintenance.orders.manage',
          handler: async ({ db, body, fail }) => {
            const source = body || {};
            const order = await orderByNumber(db, source.number, fail);
            const wanted = text(source.status).toUpperCase();
            if (!STATUS[wanted]) {
              fail('الحالة المطلوبة غير معروفة. الإصلاح: اختر واحدة من مسودة/بانتظار قطعة/تحت التنفيذ/مسلَّم/ملغي.');
            }
            if (wanted === order.status) {
              fail(`الأمر ${order.number} حالته «${STATUS[order.status]}» بالفعل.`);
            }
            if (!(TRANSITIONS[order.status] || []).includes(wanted)) {
              fail(
                `مش ممكن الأمر ${order.number} ينتقل من «${STATUS[order.status]}» إلى «${STATUS[wanted]}». ` +
                  `الإصلاح: الخطوة الجاية المسموحة: ${(TRANSITIONS[order.status] || []).map((s) => STATUS[s]).join('، ') || 'مفيش، الأمر منتهي'}.`,
              );
            }
            if (wanted === 'DELIVERED' && !order.invoice_id) {
              fail(`الأمر ${order.number} مش ممكن يتسلّم قبل ما تطلع له فاتورة. الإصلاح: أصدر الفاتورة الأول.`);
            }
            if (wanted === 'CANCELLED') {
              if (order.invoice_id) {
                fail(
                  `الأمر ${order.number} اتعملت له فاتورة، فمش ممكن يلغي. ` +
                    'الإصلاح: اعكس الفاتورة من شاشة فواتير البيع، وبعدها سجّل رجوع القطع لو رجعت.',
                );
              }
              const outstanding = await db.rows(
                `SELECT COALESCE(SUM(issued_qty - returned_qty), 0)::text AS qty
                   FROM order_parts WHERE order_id = $1::uuid`,
                [order.id],
              );
              if (Number(text(outstanding[0] && outstanding[0].qty) || '0') > 0) {
                fail(
                  `الأمر ${order.number} فيه قطع مصروفة لسه ما رجعتش، فمش ممكن يلغي. ` +
                    'الإصلاح: سجّل رجوع القطع الأول من شاشة رجوع قطع، وبعدها الغِ الأمر.',
                );
              }
            }

            const delivered = wanted === 'DELIVERED' ? 'now()' : 'NULL';
            const cancelled = wanted === 'CANCELLED' ? 'now()' : 'NULL';
            await db.run(
              `UPDATE orders
                  SET status = $2,
                      delivered_at = ${delivered},
                      cancelled_at = ${cancelled},
                      cancel_reason = CASE WHEN $2 = 'CANCELLED' THEN $3 ELSE cancel_reason END
                WHERE id = $1::uuid`,
              [order.id, wanted, text(source.reason) || null],
            );
            return { item: { number: order.number, status: wanted, statusAr: STATUS[wanted] } };
          },
        },
        {
          method: 'POST',
          path: 'orders/cancel',
          permission: 'plugin.maintenance.orders.manage',
          handler: async ({ db, body, fail }) => {
            const source = body || {};
            const order = await orderByNumber(db, source.number, fail);
            const reason = text(source.reason);
            if (reason.length < 3) {
              fail('سبب الإلغاء مطلوب (٣ حروف على الأقل). الإصلاح: اكتب سبب الإلغاء عشان يبقى في السجل.');
            }
            if (order.invoice_id) {
              fail(
                `الأمر ${order.number} اتعملت له فاتورة، فمش ممكن يلغي. ` +
                  'الإصلاح: اعكس الفاتورة من شاشة فواتير البيع، وبعدها سجّل رجوع القطع لو رجعت.',
              );
            }
            if (order.status === 'CANCELLED') {
              fail(`الأمر ${order.number} ملغي بالفعل.`);
            }
            if (order.status === 'DELIVERED') {
              fail(`الأمر ${order.number} اتسلّم بالفعل، فمش ممكن يلغي.`);
            }
            const outstanding = await db.rows(
              `SELECT COALESCE(SUM(issued_qty - returned_qty), 0)::text AS qty
                 FROM order_parts WHERE order_id = $1::uuid`,
              [order.id],
            );
            if (Number(text(outstanding[0] && outstanding[0].qty) || '0') > 0) {
              fail(
                `الأمر ${order.number} فيه قطع مصروفة لسه ما رجعتش. ` +
                  'الإصلاح: سجّل رجوع القطع الأول من شاشة رجوع قطع، وبعدها الغِ الأمر.',
              );
            }
            await db.run(
              `UPDATE orders SET status = 'CANCELLED', cancelled_at = now(), cancel_reason = $2
                WHERE id = $1::uuid`,
              [order.id, reason],
            );
            return { item: { number: order.number, status: 'CANCELLED', statusAr: STATUS.CANCELLED } };
          },
        },

        // ------------------------------------------------------------------
        // What the order is made of: parts and service lines
        // ------------------------------------------------------------------
        {
          method: 'POST',
          path: 'orders/parts',
          permission: 'plugin.maintenance.orders.manage',
          handler: async ({ db, body, core, fail }) => {
            const source = body || {};
            const order = await orderByNumber(db, source.number, fail);
            requireEditable(order, fail);
            if (order.no_parts) {
              fail(
                `الأمر ${order.number} متسجل كـ«صيانة بدون قطع»، فمش ممكن تضيف له قطع. ` +
                  'الإصلاح: لو الجهاز محتاج قطع، اعمله أمر جديد من غير علامة «صيانة بدون قطع».',
              );
            }
            const itemId = text(source.itemId);
            if (!itemId) {
              fail('الصنف مطلوب. الإصلاح: اختر القطعة من قائمة الأصناف.');
            }
            const item = await core.findItem(itemId);
            const quantity = number(source.quantity, 'الكمية', fail, { positive: true });
            const price = text(source.unitPrice) === ''
              ? Number(item.salePrice || 0)
              : number(source.unitPrice, 'سعر البيع', fail, { notNegative: true });

            const created = await db.rows(
              `INSERT INTO order_parts (order_id, item_id, item_code, item_name, quantity, unit_price, created_by)
               VALUES ($1::uuid, $2::uuid, $3, $4, $5::numeric, $6::numeric, $7::uuid)
               RETURNING id, quantity::text AS quantity, unit_price::text AS "unitPrice"`,
              [
                order.id,
                itemId,
                text(item.code) || null,
                text(item.nameAr) || text(item.nameEn) || null,
                money(quantity),
                money(price),
                null,
              ],
            );
            return {
              item: {
                id: created[0].id,
                orderNumber: order.number,
                itemName: text(item.nameAr) || text(item.nameEn),
                quantity: created[0].quantity,
                unitPrice: created[0].unitPrice,
              },
            };
          },
        },
        {
          method: 'POST',
          path: 'orders/service-lines',
          permission: 'plugin.maintenance.orders.manage',
          handler: async ({ db, body, fail }) => {
            const source = body || {};
            const order = await orderByNumber(db, source.number, fail);
            requireEditable(order, fail);
            const kind = text(source.kind).toUpperCase();
            if (!KIND[kind]) {
              fail('نوع البند غير معروف. الإصلاح: اختر رسوم كشف أو أجرة صيانة أو خصم.');
            }
            const amount = number(source.amount, 'المبلغ', fail, { positive: true });
            const created = await db.rows(
              `INSERT INTO service_lines (order_id, kind, description, amount)
               VALUES ($1::uuid, $2, $3, $4::numeric)
               RETURNING id, kind, amount::text AS amount`,
              [order.id, kind, text(source.description) || null, money(amount)],
            );
            return {
              item: {
                id: created[0].id,
                orderNumber: order.number,
                kind,
                kindAr: KIND[kind],
                amount: created[0].amount,
              },
            };
          },
        },

        // ------------------------------------------------------------------
        // Parts leave the store, and come back
        // ------------------------------------------------------------------
        {
          method: 'POST',
          path: 'orders/issue-parts',
          permission: 'plugin.maintenance.stock.move',
          handler: async ({ db, body, core, user, fail, companyId }) => {
            const source = body || {};
            const order = await orderByNumber(db, source.number, fail);
            if (order.status === 'CANCELLED') {
              fail(`الأمر ${order.number} ملغي، فمش ممكن تصرف له قطع.`);
            }
            if (order.no_parts) {
              fail(`الأمر ${order.number} «صيانة بدون قطع»، فمفيش قطع تصرف.`);
            }
            const parts = await db.rows(
              `SELECT id, item_id AS "itemId", item_code AS "itemCode", item_name AS "itemName",
                      (quantity - issued_qty)::text AS "remaining"
                 FROM order_parts
                WHERE order_id = $1::uuid AND quantity > issued_qty
                ORDER BY created_at`,
              [order.id],
            );
            if (parts.length === 0) {
              fail(
                `الأمر ${order.number} مفيش فيه قطع مستنية الصرف. ` +
                  'الإصلاح: أضف القطع الأول من شاشة «إضافة قطعة للأمر».',
              );
            }

            const lines = parts.map((part) => ({ itemId: part.itemId, quantity: `-${money(part.remaining)}` }));
            // The order's own store when it named one, otherwise the parts
            // store the workshop named once in its settings - never "whatever
            // the branch default happens to be".
            let issueWarehouseId = text(order.warehouse_id) || null;
            if (!issueWarehouseId) {
              const settings = (await db.rows(SETTINGS_SQL, [companyId]))[0] ?? {};
              const partsStore = text(settings.defaultWarehouse);
              if (partsStore) {
                const store = await core.findWarehouse(partsStore).catch(() => null);
                if (!store) {
                  fail(
                    `مخزن صرف قطع الغيار «${partsStore}» مش موجود في البرنامج. ` +
                      'الإصلاح: افتح «إعدادات الصيانة» واختار مخزن موجود.',
                  );
                }
                issueWarehouseId = store.id;
              }
            }
            const moved = await core.adjustStock({
              documentDate: today(),
              ...(issueWarehouseId ? { warehouseId: issueWarehouseId } : {}),
              reason: `صرف قطع غيار لأمر صيانة ${order.number}`,
              lines,
              // The key names exactly this batch. A retry after a failure finds
              // the same document instead of taking the parts out a second time,
              // and a genuinely new batch (different parts or quantities) gets a
              // key of its own.
              idempotencyKey: `maintenance-issue-${order.id}-${parts.map((part) => `${part.itemId}:${part.remaining}`).join('|')}`,
            });

            let cost = 0;
            const priced = Array.isArray(moved.lines) ? moved.lines : [];
            for (const [index, part] of parts.entries()) {
              const line = priced[index] || {};
              const unitCost = Number(text(line.unitCost) || '0');
              const lineCost = Number(text(line.totalCost) || money(unitCost * Number(part.remaining)));
              cost += lineCost;
              await db.run(
                `UPDATE order_parts
                    SET issued_qty = issued_qty + $2::numeric,
                        cost_per_unit = CASE WHEN issued_qty = 0 THEN $3::numeric
                                             ELSE ROUND(((issued_qty * cost_per_unit) + $4::numeric) / (issued_qty + $2::numeric), 4)
                                        END
                  WHERE id = $1::uuid`,
                [part.id, money(part.remaining), money(unitCost), money(lineCost)],
              );
              await db.run(
                `INSERT INTO part_moves (order_id, part_id, item_id, item_code, item_name, kind, quantity, cost,
                                         stock_document_id, stock_document_number, reclass_journal_id, reclass_status, moved_by)
                 VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, 'ISSUE', $6::numeric, $7::numeric,
                         $8::uuid, $9, $10::uuid, $11, $12::uuid)`,
                [
                  order.id,
                  part.id,
                  part.itemId,
                  text(part.itemCode) || null,
                  text(part.itemName) || null,
                  money(part.remaining),
                  money(lineCost),
                  text(moved.documentId) || null,
                  text(moved.documentNumber) || null,
                  text(moved.reclassJournalId) || null,
                  text(moved.reclassStatus) || null,
                  text(user && user.userId) || null,
                ],
              );
            }
            const partsCost = await recalculatePartsCost(db, order.id);
            if (order.status === 'DRAFT' || order.status === 'WAITING_PART') {
              await db.run(`UPDATE orders SET status = 'IN_PROGRESS' WHERE id = $1::uuid`, [order.id]);
            }
            return {
              item: {
                orderNumber: order.number,
                stockDocumentNumber: text(moved.documentNumber),
                value: money(cost),
                partsCost,
                reclassStatus: text(moved.reclassStatus),
                reclassNote:
                  text(moved.reclassStatus) === 'draft'
                    ? 'الشركة بتطلب اعتماد للقيود، فقيد تحويل قيمة القطع لأعمال تحت التنفيذ اتسجل كمسودة ومحتاج اعتماد من شاشة القيود.'
                    : '',
              },
            };
          },
        },
        {
          method: 'POST',
          path: 'orders/return-parts',
          permission: 'plugin.maintenance.stock.move',
          handler: async ({ db, body, core, user, fail }) => {
            const source = body || {};
            const order = await orderByNumber(db, source.number, fail);
            if (order.status === 'CANCELLED') {
              fail(`الأمر ${order.number} ملغي، فمفيش قطع ترجع منه.`);
            }
            const itemId = text(source.itemId);
            if (!itemId) {
              fail('الصنف الراجع مطلوب. الإصلاح: اختر القطعة اللي رجعت للمخزن.');
            }
            const quantity = number(source.quantity, 'الكمية الراجعة', fail, { positive: true });
            const rows = await db.rows(
              `SELECT id, item_code AS "itemCode", item_name AS "itemName",
                      (issued_qty - returned_qty)::text AS "outstanding", cost_per_unit::text AS "cost"
                 FROM order_parts
                WHERE order_id = $1::uuid AND item_id = $2::uuid AND issued_qty > returned_qty
                ORDER BY created_at
                LIMIT 1`,
              [order.id, itemId],
            );
            const part = rows[0];
            if (!part) {
              fail(
                `مفيش قطع من الصنف ده مصروفة للأمر ${order.number}. ` +
                  'الإصلاح: راجع القطع المصروفة في أمر الصيانة.',
              );
            }
            const outstanding = Number(text(part.outstanding));
            if (quantity > outstanding) {
              fail(
                `الكمية الراجعة أكبر من المصروف. المصروف المتبقي من الصنف ده ${outstanding}. ` +
                  'الإصلاح: اكتب كمية أقل من أو تساوي المتبقي.',
              );
            }
            const moved = await core.adjustStock({
              documentDate: today(),
              warehouseId: text(order.warehouse_id) || undefined,
              reason: `رجوع قطع من أمر صيانة ${order.number}`,
              lines: [{ itemId, quantity: money(quantity) }],
              idempotencyKey: `maintenance-return-${order.id}-${itemId}-${quantity}-${part.outstanding}`,
            });
            const unitCost = Number(text(part.cost) || '0');
            const lineCost = Number(
              text((Array.isArray(moved.lines) && moved.lines[0] && moved.lines[0].totalCost) || money(unitCost * quantity)),
            );
            await db.run(
              `UPDATE order_parts SET returned_qty = returned_qty + $2::numeric WHERE id = $1::uuid`,
              [part.id, money(quantity)],
            );
            await db.run(
              `INSERT INTO part_moves (order_id, part_id, item_id, item_code, item_name, kind, quantity, cost,
                                       stock_document_id, stock_document_number, reclass_journal_id, reclass_status, moved_by)
               VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, 'RETURN', $6::numeric, $7::numeric,
                       $8::uuid, $9, $10::uuid, $11, $12::uuid)`,
              [
                order.id,
                part.id,
                itemId,
                text(part.itemCode) || null,
                text(part.itemName) || null,
                money(quantity),
                money(lineCost),
                text(moved.documentId) || null,
                text(moved.documentNumber) || null,
                text(moved.reclassJournalId) || null,
                text(moved.reclassStatus) || null,
                text(user && user.userId) || null,
              ],
            );
            const partsCost = await recalculatePartsCost(db, order.id);
            return {
              item: {
                orderNumber: order.number,
                stockDocumentNumber: text(moved.documentNumber),
                returned: money(quantity),
                value: money(lineCost),
                partsCost,
              },
            };
          },
        },

        // ------------------------------------------------------------------
        // The invoice
        // ------------------------------------------------------------------
        {
          method: 'POST',
          path: 'orders/invoice',
          permission: 'plugin.maintenance.invoices.issue',
          handler: async ({ db, body, core, fail }) => {
            const source = body || {};
            const order = await orderByNumber(db, source.number, fail);
            if (order.status === 'CANCELLED') {
              fail(`الأمر ${order.number} ملغي، فمش ممكن تصدر له فاتورة.`);
            }
            if (order.invoice_id) {
              fail(
                `الأمر ${order.number} له فاتورة بالفعل (${order.invoice_number}${
                  text(order.invoice_status) === 'draft' ? ' — مسودة مش مرحّلة' : ''
                }). ` +
                  (text(order.invoice_status) === 'draft'
                    ? 'الإصلاح: رحّل المسودة من شاشة «ترحيل فاتورة مسودة» بدل إصدار فاتورة جديدة.'
                    : 'الإصلاح: راجع الفاتورة من شاشة فواتير البيع.'),
              );
            }
            const parts = await db.rows(
              `SELECT item_code AS "itemCode", item_name AS "itemName",
                      quantity::text AS "quantity", unit_price::text AS "unitPrice",
                      issued_qty::text AS "issuedQty"
                 FROM order_parts WHERE order_id = $1::uuid ORDER BY created_at`,
              [order.id],
            );
            for (const part of parts) {
              if (Number(part.issuedQty) < Number(part.quantity)) {
                fail(
                  `الأمر ${order.number} فيه قطع لسه ما اتصرفتش من المخزن. ` +
                    'الإصلاح: اضغط «صرف القطع» الأول، وبعدها أصدر الفاتورة.',
                );
              }
            }
            const serviceLines = await db.rows(
              `SELECT kind, COALESCE(description, '') AS description, amount::text AS "amount"
                 FROM service_lines WHERE order_id = $1::uuid ORDER BY created_at`,
              [order.id],
            );

            const hideParts = source.hideParts === true || text(source.hideParts) === 'true';
            const taxRate = Number(text(order.tax_rate) || '0');
            const lines = [];
            let partsRevenue = 0;
            for (const part of parts) {
              const amount = Number(part.quantity) * Number(part.unitPrice);
              partsRevenue += amount;
              if (hideParts || amount <= 0) continue;
              lines.push({
                description: `قطعة ${text(part.itemCode)} ${text(part.itemName)} × ${Number(part.quantity)}`.trim(),
                amount: money(amount),
                taxRate: money(taxRate),
              });
            }
            if (hideParts && partsRevenue > 0) {
              lines.push({
                description: 'قطع غيار (بدون تفاصيل)',
                amount: money(partsRevenue),
                taxRate: money(taxRate),
              });
            }
            let discount = 0;
            for (const line of serviceLines) {
              const amount = Number(line.amount);
              if (line.kind === 'DISCOUNT') {
                discount += amount;
                continue;
              }
              if (amount <= 0) continue;
              const label = text(line.description) || KIND[line.kind];
              lines.push({ description: label, amount: money(amount), taxRate: money(taxRate) });
            }
            if (lines.length === 0) {
              fail(
                `الأمر ${order.number} مفيش فيه أي بند يستحق الفاتورة. ` +
                  'الإصلاح: أضف أجرة صيانة أو رسوم كشف أو قطع قبل إصدار الفاتورة.',
              );
            }
            const gross = lines.reduce((total, line) => total + Number(line.amount), 0);
            if (discount > gross) {
              fail(
                `الخصم (${discount}) أكبر من قيمة البنود (${gross}). ` +
                  'الإصلاح: قلّل الخصم لحد ما يبقى أقل من أو يساوي قيمة البنود.',
              );
            }
            if (gross - discount <= 0) {
              fail(
                'الفاتورة هتطلع بقيمة صفر بعد الخصم، والبرنامج ما يقبلش فاتورة صفرية. ' +
                  'الإصلاح: قلّل الخصم أو أضف بند خدمة.',
              );
            }

            // The program spreads a document discount over goods lines only, and
            // a maintenance invoice is made of service lines: there is nothing
            // for it to spread over. The discount is therefore taken off the
            // lines here, in exact proportion and to the fils, so the customer
            // pays the same figure either way; the order keeps the discount as a
            // line of its own for the profitability report.
            if (discount > 0) {
              const grossCents = Math.round(gross * 10000);
              const discountCents = Math.round(discount * 10000);
              let left = discountCents;
              for (const [index, line] of lines.entries()) {
                const valueCents = Math.round(Number(line.amount) * 10000);
                const share = index === lines.length - 1
                  ? left
                  : Math.min(left, Math.floor((valueCents * discountCents) / grossCents));
                left -= share;
                line.amount = money((valueCents - share) / 10000);
              }
              for (let index = lines.length - 1; index >= 0 && left > 0; index -= 1) {
                const valueCents = Math.round(Number(lines[index].amount) * 10000);
                const take = Math.min(left, valueCents);
                left -= take;
                lines[index].amount = money((valueCents - take) / 10000);
              }
              if (left > 0) {
                fail('الخصم أكبر من قيمة البنود. الإصلاح: قلّل الخصم وأعد المحاولة.');
              }
              for (let index = lines.length - 1; index >= 0; index -= 1) {
                if (Number(lines[index].amount) <= 0) lines.splice(index, 1);
              }
            }

            const invoice = await core.createInvoice({
              invoiceDate: today(),
              customerId: order.customer_id,
              lines,
              notes: `أمر صيانة ${order.number}${order.fault ? ` — ${order.fault}` : ''}${
                discount > 0 ? ` — خصم ${money(discount)}` : ''
              }`,
              partsCost: text(order.parts_cost) || '0',
            });

            // The invoice id is written down whether or not the program posted
            // it: a refused posting leaves a draft, and a retry must find that
            // draft instead of raising a second invoice.
            await db.run(
              `UPDATE orders
                  SET invoice_id = $2::uuid, invoice_number = $3,
                      invoice_subtotal = $4::numeric, invoice_tax = $5::numeric, invoice_total = $6::numeric,
                      invoice_status = $7,
                      invoiced_at = CASE WHEN $7 = 'posted' THEN now() ELSE invoiced_at END,
                      status = CASE WHEN status = 'DRAFT' AND $7 = 'posted' THEN 'IN_PROGRESS' ELSE status END
                WHERE id = $1::uuid`,
              [
                order.id,
                invoice.id,
                invoice.invoiceNumber,
                invoice.subTotal,
                invoice.taxAmount,
                invoice.totalAmount,
                text(invoice.status) || 'posted',
              ],
            );
            return {
              item: {
                orderNumber: order.number,
                invoiceNumber: invoice.invoiceNumber,
                status: text(invoice.status) || 'posted',
                subTotal: invoice.subTotal,
                taxAmount: invoice.taxAmount,
                totalAmount: invoice.totalAmount,
                partsCost: text(order.parts_cost) || '0',
                costJournalStatus: text(invoice.costJournalStatus) || '',
                hideParts,
                note:
                  text(invoice.status) === 'draft'
                    ? `الفاتورة ${invoice.invoiceNumber} اتسجلت كمسودة والبرنامج رفض ترحيلها: ${text(invoice.message)} — صحّح السبب وأعد ترحيلها من شاشة «ترحيل فاتورة مسودة»، مش من هنا.`
                    : '',
              },
            };
          },
        },

        {
          method: 'POST',
          path: 'orders/post-invoice',
          permission: 'plugin.maintenance.invoices.issue',
          handler: async ({ db, body, core, fail }) => {
            const source = body || {};
            const order = await orderByNumber(db, source.number, fail);
            if (!order.invoice_id) {
              fail(`الأمر ${order.number} مفيش له فاتورة لسه. الإصلاح: أصدر الفاتورة الأول.`);
            }
            if (text(order.invoice_status) === 'posted') {
              fail(`فاتورة الأمر ${order.number} (${order.invoice_number}) مرحّلة بالفعل.`);
            }
            const invoice = await core.postInvoice(order.invoice_id, text(order.parts_cost) || '0');
            if (text(invoice.status) !== 'posted') {
              fail(
                `البرنامج رفض ترحيل الفاتورة ${invoice.invoiceNumber} مرة تانية: ${text(invoice.message)}`,
              );
            }
            await db.run(
              `UPDATE orders
                  SET invoice_status = 'posted', invoiced_at = now(),
                      invoice_subtotal = $2::numeric, invoice_tax = $3::numeric, invoice_total = $4::numeric,
                      status = CASE WHEN status = 'DRAFT' THEN 'IN_PROGRESS' ELSE status END
                WHERE id = $1::uuid`,
              [order.id, invoice.subTotal, invoice.taxAmount, invoice.totalAmount],
            );
            return {
              item: {
                orderNumber: order.number,
                invoiceNumber: invoice.invoiceNumber,
                status: 'posted',
                totalAmount: invoice.totalAmount,
              },
            };
          },
        },

        // ------------------------------------------------------------------
        // Devices
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'devices',
          permission: 'plugin.maintenance.devices.read',
          handler: async ({ db }) => ({ items: await db.rows(DEVICE_LIST_SQL) }),
        },
        {
          method: 'GET',
          path: 'devices/history',
          permission: 'plugin.maintenance.devices.read',
          handler: async ({ db }) => ({ items: await db.rows(DEVICE_HISTORY_SQL) }),
        },
        {
          method: 'POST',
          path: 'devices',
          permission: 'plugin.maintenance.devices.manage',
          handler: async ({ db, body, core, fail }) => {
            const source = body || {};
            const customerId = text(source.customerId);
            if (!customerId) {
              fail('العميل مطلوب. الإصلاح: اختر العميل من شاشة العملاء.');
            }
            const customer = await core.findCustomer(customerId);
            const nameAr = text(source.nameAr);
            if (!nameAr) {
              fail('اسم الجهاز مطلوب. الإصلاح: اكتب نوع الجهاز، مثل «ثلاجة عرض».');
            }
            const purchaseDate = text(source.purchaseDate) ? dateOnly(source.purchaseDate) : null;
            if (text(source.purchaseDate) && !purchaseDate) {
              fail('تاريخ الشراء غير صالح. الإصلاح: اكتبه بالشكل YYYY-MM-DD.');
            }
            const warrantyMonths = text(source.warrantyMonths) === ''
              ? null
              : number(source.warrantyMonths, 'الضمان بالأشهر', fail, { notNegative: true });
            const created = await db.rows(
              `INSERT INTO devices (customer_id, customer_name, name_ar, brand, model, serial,
                                    purchase_date, warranty_months, notes)
               VALUES ($1::uuid, $2, $3, $4, $5, $6, $7::date, $8::int, $9)
               RETURNING id, name_ar AS "nameAr", COALESCE(serial, '') AS serial`,
              [
                customerId,
                customer.nameAr || customer.nameEn || customer.code || '',
                nameAr,
                text(source.brand) || null,
                text(source.model) || null,
                text(source.serial) || null,
                purchaseDate,
                warrantyMonths === null ? null : Math.round(warrantyMonths),
                text(source.notes) || null,
              ],
            );
            return { item: created[0] };
          },
        },

        // ------------------------------------------------------------------
        // Reports
        // ------------------------------------------------------------------
        {
          method: 'GET',
          path: 'reports/order-profit',
          permission: 'plugin.maintenance.reports.profit',
          handler: async ({ db }) => ({ items: await db.rows(ORDER_PROFIT_SQL) }),
        },
        {
          method: 'GET',
          path: 'reports/period-profit',
          permission: 'plugin.maintenance.reports.profit',
          handler: async ({ db }) => ({ items: await db.rows(PERIOD_PROFIT_SQL) }),
        },
        {
          method: 'GET',
          path: 'reports/technicians',
          permission: 'plugin.maintenance.reports.operations',
          handler: async ({ db }) => ({ items: await db.rows(TECHNICIAN_SQL) }),
        },
        {
          method: 'GET',
          path: 'reports/faults',
          permission: 'plugin.maintenance.reports.operations',
          handler: async ({ db }) => ({ items: await db.rows(FAULT_SQL) }),
        },
        {
          method: 'GET',
          path: 'reports/open-orders',
          permission: 'plugin.maintenance.reports.operations',
          handler: async ({ db }) => ({ items: await db.rows(OPEN_ORDER_SQL) }),
        },
        {
          method: 'GET',
          path: 'settings',
          permission: 'plugin.maintenance.orders.read',
          handler: async ({ db, companyId }) => {
            const rows = await db.rows(SETTINGS_SQL, [companyId]);
            return { items: [rows[0] ?? { defaultWarehouse: '' }] };
          },
        },
        {
          method: 'POST',
          path: 'settings',
          permission: 'plugin.maintenance.settings.manage',
          handler: async ({ db, body, core, fail, user, companyId }) => {
            const existing = (await db.rows(SETTINGS_SQL, [companyId]))[0] ?? {};
            // An empty box keeps the store it already had: saving this screen
            // must not wipe the store a parts issue depends on.
            let defaultWarehouse = existing.defaultWarehouse || null;
            const given = text(body && body.defaultWarehouse);
            if (given) {
              const store = await core.findWarehouse(given).catch(() => null);
              if (!store) {
                fail(
                  `مفيش مخزن بالاسم أو الكود «${given}» في فرعك. ` +
                    'الإصلاح: اختار المخزن من القائمة اللي بتعرض مخازن فرعك.',
                );
              }
              defaultWarehouse = store.code;
            }
            await db.run(
              `INSERT INTO settings (company_id, default_warehouse, updated_at, updated_by)
                    VALUES ($1::uuid, $2, now(), $3::uuid)
               ON CONFLICT (company_id)
                    DO UPDATE SET default_warehouse = EXCLUDED.default_warehouse,
                                  updated_at = now(),
                                  updated_by = EXCLUDED.updated_by`,
              [companyId, defaultWarehouse, user?.userId ?? null],
            );
            const rows = await db.rows(SETTINGS_SQL, [companyId]);
            return { item: rows[0] };
          },
        },
        {
          method: 'GET',
          path: 'choices/raw-warehouses',
          permission: 'plugin.maintenance.orders.read',
          handler: async ({ db, companyId }) => ({ items: await warehouseChoices(db, companyId) }),
        },
      ],
    };
  },
};
