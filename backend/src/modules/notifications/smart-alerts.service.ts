import { Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import {
  IDLE_CLOCK_ARRIVAL_TYPES,
  IDLE_CLOCK_SALE_TYPES,
} from '../../common/accounting/idle-clock';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CompanySettingsService } from '../../common/settings/company-settings.module';
import { NotificationsService } from './notifications.service';
import {
  NEGATIVE_STOCK,
  PURCHASE_PRICE_UP,
  STAGNANT_STOCK,
  UNUSUAL_DISCOUNT,
  dedupeKey,
} from './notification-kinds';

/// How far back the document side of the scan looks.
///
/// The alerts are about what a person just did - a purchase at a higher price,
/// a discount nobody meant - so the scan reads the documents of the last week
/// rather than the whole history. A document entered late is still caught, and
/// the dedupe key keeps a second pass from raising the same fact twice.
const DOCUMENT_DAYS = 7;

/// The window the item's average sale price is read over.
const AVERAGE_PRICE_DAYS = 180;

interface BalanceRow {
  branchId: string;
  itemId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  quantity: string;
  lastMovement: string | null;
  daysIdle: number | null;
}

interface PriceRow {
  lineId: string;
  invoiceId: string;
  invoiceNumber: string;
  invoiceDate: string;
  branchId: string;
  itemId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  price: string;
  previousPrice: string;
}

interface DiscountRow {
  invoiceId: string;
  invoiceNumber: string;
  invoiceDate: string;
  branchId: string;
  gross: string;
  discount: string;
  percent: string;
}

interface SalePriceRow {
  lineId: string;
  invoiceId: string;
  invoiceNumber: string;
  invoiceDate: string;
  branchId: string;
  itemId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  price: string;
  averagePrice: string;
  gapPercent: string;
}

/**
 * The four smart alerts.
 *
 * Each one compares numbers the company already holds, which is why none of
 * them needs a paid service and why they are on by default: a purchase price
 * against the last price paid for the same item from the same supplier, a
 * discount against the invoice it was taken from, a shelf against zero, and a
 * last movement against the company's own idea of slow.
 *
 * The scan only raises; it never changes a document, a price or a balance. A
 * row it raises is the sentence "somebody should look at this", and the
 * notification centre already knows how to hold it, count its repeats and let
 * a person say they have read it.
 */
@Injectable()
export class SmartAlertsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    @Optional() private readonly settings?: CompanySettingsService,
  ) {}

  /// One pass over one company. Returns how many facts it confirmed, which is
  /// what the log line and the tests read.
  async scan(companyId: string, today: string): Promise<{
    purchasePriceUp: number;
    unusualDiscount: number;
    negativeStock: number;
    stagnantStock: number;
  }> {
    const config = this.settings
      ? await this.settings.get(companyId)
      : null;
    const counts = { purchasePriceUp: 0, unusualDiscount: 0, negativeStock: 0, stagnantStock: 0 };
    if (config && !config.smartAlertsEnabled) return counts;

    const day = today;
    const documentFrom = shiftDays(day, -DOCUMENT_DAYS);
    const averageFrom = shiftDays(day, -AVERAGE_PRICE_DAYS);

    if (!config || config.purchasePriceAlertEnabled) {
      counts.purchasePriceUp = await this.purchasePriceUp(companyId, documentFrom, day);
    }
    if (!config || config.negativeBalanceAlertEnabled) {
      counts.negativeStock = await this.negativeStock(companyId);
    }
    if (!config || config.stagnantStockAlertEnabled) {
      counts.stagnantStock = await this.stagnantStock(companyId, day, config?.stagnantStockDays ?? 90);
    }
    // The discount alerts are not behind a switch of their own: the two
    // percentages are the company's answer to "how much is too much", and a
    // company that wants them quiet sets the threshold to its own limit.
    const threshold = config?.unusualDiscountPercent ?? 10;
    const gap = config?.salePriceGapPercent ?? 10;
    counts.unusualDiscount =
      (await this.discountPercent(companyId, documentFrom, day, threshold)) +
      (await this.salePriceBelowAverage(companyId, documentFrom, averageFrom, day, gap));
    return counts;
  }

  /// A purchase at a higher price than the last one paid for the same item from
  /// the same supplier. A first purchase has nothing to compare with, so it is
  /// silent rather than noisy.
  private async purchasePriceUp(companyId: string, from: string, to: string): Promise<number> {
    const rows = await this.prisma.$queryRaw<PriceRow[]>(Prisma.sql`
      SELECT l.id AS "lineId", i.id AS "invoiceId", i."invoiceNumber", i."invoiceDate"::text AS "invoiceDate",
             i."branchId", l."itemId", it.code, it."nameAr", it."nameEn",
             l."unitPrice"::text AS price, prev.unit_price::text AS "previousPrice"
        FROM purchase_invoice_lines l
        JOIN purchase_invoices i ON i.id = l."invoiceId"
        JOIN items it ON it.id = l."itemId"
        JOIN LATERAL (
          SELECT l2."unitPrice" AS unit_price
            FROM purchase_invoice_lines l2
            JOIN purchase_invoices i2 ON i2.id = l2."invoiceId"
           WHERE i2."companyId" = i."companyId"
             AND i2."supplierId" = i."supplierId"
             AND l2."itemId" = l."itemId"
             AND i2.status = 'POSTED'
             AND i2."deletedAt" IS NULL
             AND (i2."invoiceDate", i2.id) < (i."invoiceDate", i.id)
           ORDER BY i2."invoiceDate" DESC, i2.id DESC
           LIMIT 1
        ) prev ON true
       WHERE i."companyId" = ${companyId}::uuid
         AND i.status = 'POSTED'
         AND i."deletedAt" IS NULL
         AND i."invoiceDate" >= ${from}::date
         AND i."invoiceDate" <= ${to}::date
         AND l."unitPrice" > prev.unit_price
    `);
    for (const row of rows) {
      const previous = new Prisma.Decimal(row.previousPrice);
      const price = new Prisma.Decimal(row.price);
      const difference = price.minus(previous);
      const percent = previous.isZero() ? null : difference.div(previous).times(100);
      await this.notifications.raiseSafely({
        companyId,
        branchId: row.branchId,
        type: PURCHASE_PRICE_UP,
        entityType: 'PurchaseInvoice',
        entityId: row.invoiceId,
        entityRef: row.invoiceNumber,
        actionPath: `/purchases/invoices/${row.invoiceId}`,
        titleAr: `سعر شراء أعلى: ${row.nameAr || row.code}`,
        titleEn: `Purchase price up: ${row.nameEn || row.code}`,
        bodyAr:
          `سعر الشراء في ${row.invoiceNumber} بقى ${price.toFixed(2)} بعد ما كان ${previous.toFixed(2)} ` +
          `(فرق ${difference.toFixed(2)}${percent === null ? '' : `، نسبة ${percent.toFixed(2)}%`}).`,
        bodyEn:
          `The price in ${row.invoiceNumber} is ${price.toFixed(2)}, up from ${previous.toFixed(2)} ` +
          `(a difference of ${difference.toFixed(2)}${percent === null ? '' : `, ${percent.toFixed(2)}%`}).`,
        dedupe: dedupeKey({ type: PURCHASE_PRICE_UP, entityId: row.lineId }),
      });
    }
    return rows.length;
  }

  /// An invoice whose own discount is above the company's limit, read against
  /// the invoice before any discount was taken.
  private async discountPercent(
    companyId: string,
    from: string,
    to: string,
    threshold: number,
  ): Promise<number> {
    const rows = await this.prisma.$queryRaw<DiscountRow[]>(Prisma.sql`
      SELECT i.id AS "invoiceId", i."invoiceNumber", i."invoiceDate"::text AS "invoiceDate", i."branchId",
             SUM(l.quantity * l."unitPrice")::text AS gross,
             (i."discountAmount" + COALESCE(SUM(l."discountAmount"), 0))::text AS discount,
             ((i."discountAmount" + COALESCE(SUM(l."discountAmount"), 0))
               / NULLIF(SUM(l.quantity * l."unitPrice"), 0) * 100)::text AS percent
        FROM sales_invoices i
        JOIN sales_invoice_lines l ON l."invoiceId" = i.id
       WHERE i."companyId" = ${companyId}::uuid
         AND i.status = 'POSTED'
         AND i."deletedAt" IS NULL
         AND i."invoiceDate" >= ${from}::date
         AND i."invoiceDate" <= ${to}::date
       GROUP BY i.id
      HAVING SUM(l.quantity * l."unitPrice") > 0
         AND ((i."discountAmount" + COALESCE(SUM(l."discountAmount"), 0))
              / NULLIF(SUM(l.quantity * l."unitPrice"), 0) * 100) >= ${threshold}
    `);
    for (const row of rows) {
      const percent = new Prisma.Decimal(row.percent);
      await this.notifications.raiseSafely({
        companyId,
        branchId: row.branchId,
        type: UNUSUAL_DISCOUNT,
        entityType: 'SalesInvoice',
        entityId: row.invoiceId,
        entityRef: row.invoiceNumber,
        actionPath: `/sales/invoices/${row.invoiceId}`,
        titleAr: `خصم غير طبيعي: ${row.invoiceNumber}`,
        titleEn: `Unusual discount: ${row.invoiceNumber}`,
        bodyAr:
          `الخصم ${new Prisma.Decimal(row.discount).toFixed(2)} من إجمالي ` +
          `${new Prisma.Decimal(row.gross).toFixed(2)} قبل الخصم، يعني ${percent.toFixed(2)}%، ` +
          `والحد ${threshold}%.`,
        bodyEn:
          `The discount is ${new Prisma.Decimal(row.discount).toFixed(2)} out of ` +
          `${new Prisma.Decimal(row.gross).toFixed(2)} before discount, ${percent.toFixed(2)}%, ` +
          `against a ${threshold}% limit.`,
        dedupe: dedupeKey({ type: UNUSUAL_DISCOUNT, entityId: row.invoiceId, suffix: 'invoice' }),
      });
    }
    return rows.length;
  }

  /// A line sold at least the company's gap below the item's own average price.
  /// An item with no earlier sale has no average, so this condition simply does
  /// not apply to it; the invoice discount condition above still does.
  private async salePriceBelowAverage(
    companyId: string,
    from: string,
    averageFrom: string,
    to: string,
    gap: number,
  ): Promise<number> {
    const rows = await this.prisma.$queryRaw<SalePriceRow[]>(Prisma.sql`
      SELECT l.id AS "lineId", i.id AS "invoiceId", i."invoiceNumber", i."invoiceDate"::text AS "invoiceDate",
             i."branchId", l."itemId", it.code, it."nameAr", it."nameEn",
             l."unitPrice"::text AS price, a.average_price::text AS "averagePrice",
             ((a.average_price - l."unitPrice") / NULLIF(a.average_price, 0) * 100)::text AS "gapPercent"
        FROM sales_invoice_lines l
        JOIN sales_invoices i ON i.id = l."invoiceId"
        JOIN items it ON it.id = l."itemId"
        JOIN LATERAL (
          SELECT AVG(l2."unitPrice") AS average_price
            FROM sales_invoice_lines l2
            JOIN sales_invoices i2 ON i2.id = l2."invoiceId"
           WHERE i2."companyId" = i."companyId"
             AND l2."itemId" = l."itemId"
             AND i2.status = 'POSTED'
             AND i2."deletedAt" IS NULL
             AND i2."invoiceDate" >= ${averageFrom}::date
             AND (i2."invoiceDate", i2.id) < (i."invoiceDate", i.id)
        ) a ON a.average_price IS NOT NULL
       WHERE i."companyId" = ${companyId}::uuid
         AND i.status = 'POSTED'
         AND i."deletedAt" IS NULL
         AND i."invoiceDate" >= ${from}::date
         AND i."invoiceDate" <= ${to}::date
         AND a.average_price > 0
         AND ((a.average_price - l."unitPrice") / NULLIF(a.average_price, 0) * 100) >= ${gap}
    `);
    for (const row of rows) {
      const average = new Prisma.Decimal(row.averagePrice);
      const price = new Prisma.Decimal(row.price);
      const difference = average.minus(price);
      const percent = new Prisma.Decimal(row.gapPercent);
      await this.notifications.raiseSafely({
        companyId,
        branchId: row.branchId,
        type: UNUSUAL_DISCOUNT,
        entityType: 'SalesInvoice',
        entityId: row.invoiceId,
        entityRef: row.invoiceNumber,
        actionPath: `/sales/invoices/${row.invoiceId}`,
        titleAr: `سعر بيع أقل من المتوسط: ${row.nameAr || row.code}`,
        titleEn: `Sale price below average: ${row.nameEn || row.code}`,
        bodyAr:
          `اتبيع في ${row.invoiceNumber} بـ ${price.toFixed(2)} ومتوسط سعر الصنف ${average.toFixed(2)}، ` +
          `يعني أقل بـ ${difference.toFixed(2)} (${percent.toFixed(2)}%)، والحد ${gap}%.`,
        bodyEn:
          `Sold in ${row.invoiceNumber} at ${price.toFixed(2)} against an average of ${average.toFixed(2)}, ` +
          `${difference.toFixed(2)} below it (${percent.toFixed(2)}%), against a ${gap}% limit.`,
        dedupe: dedupeKey({ type: UNUSUAL_DISCOUNT, entityId: row.lineId, suffix: 'price' }),
      });
    }
    return rows.length;
  }

  /// A shelf holding less than nothing. The balance is shown as it is, with
  /// its sign: it is the number the person has to explain.
  private async negativeStock(companyId: string): Promise<number> {
    const rows = await this.prisma.$queryRaw<BalanceRow[]>(Prisma.sql`
      SELECT sb."branchId", sb."itemId", it.code, it."nameAr", it."nameEn",
             sb.quantity::text AS quantity, NULL::text AS "lastMovement", NULL::int AS "daysIdle"
        FROM stock_balances sb
        JOIN items it ON it.id = sb."itemId"
       WHERE sb."companyId" = ${companyId}::uuid
         AND sb.quantity < 0
         AND it."deletedAt" IS NULL
    `);
    for (const row of rows) {
      const quantity = new Prisma.Decimal(row.quantity);
      await this.notifications.raiseSafely({
        companyId,
        branchId: row.branchId,
        type: NEGATIVE_STOCK,
        entityType: 'Item',
        entityId: row.itemId,
        entityRef: row.code,
        actionPath: `/inventory/stock?itemId=${row.itemId}`,
        titleAr: `رصيد سالب: ${row.nameAr || row.code}`,
        titleEn: `Negative balance: ${row.nameEn || row.code}`,
        bodyAr: `رصيد الصنف ${row.code} في الفرع بقى ${quantity.toFixed(2)}. الرصيد بالسالب زي ما هو، والبيع مش متوقف.`,
        bodyEn: `The balance of item ${row.code} in this branch is ${quantity.toFixed(2)}. Shown as it is; selling is not blocked.`,
        dedupe: dedupeKey({ type: NEGATIVE_STOCK, entityId: row.itemId, suffix: row.branchId }),
      });
    }
    return rows.length;
  }

  /// A shelf that still holds stock but has not moved in the company's own
  /// number of days.
  private async stagnantStock(companyId: string, day: string, stagnantDays: number): Promise<number> {
    const rows = await this.prisma.$queryRaw<BalanceRow[]>(Prisma.sql`
      -- The idle clock is the last sale, the same rule the stagnant stock report
      -- uses. A transfer, an adjustment, a count, a purchase return, an asset
      -- activation or a reversal never restarts it; an item that has never been
      -- sold runs from the day its stock first arrived, never from the latest
      -- purchase.
      WITH last_sale AS (
        SELECT "branchId", "itemId", MAX("movementDate") AS last_date
          FROM stock_movements
         WHERE "companyId" = ${companyId}::uuid
           AND "referenceType" IN (${Prisma.join([...IDLE_CLOCK_SALE_TYPES])})
         GROUP BY 1, 2
      ), arrived AS (
        SELECT "branchId", "itemId", MIN("movementDate") AS last_date
          FROM stock_movements
         WHERE "companyId" = ${companyId}::uuid
           AND "referenceType" IN (${Prisma.join([...IDLE_CLOCK_ARRIVAL_TYPES])})
         GROUP BY 1, 2
      )
      SELECT sb."branchId", sb."itemId", it.code, it."nameAr", it."nameEn",
             sb.quantity::text AS quantity,
             COALESCE(ls.last_date, ar.last_date, it."createdAt"::date)::text AS "lastMovement",
             (${day}::date - COALESCE(ls.last_date, ar.last_date, it."createdAt"::date))::int AS "daysIdle"
        FROM stock_balances sb
        JOIN items it ON it.id = sb."itemId"
        LEFT JOIN last_sale ls ON ls."itemId" = sb."itemId" AND ls."branchId" = sb."branchId"
        LEFT JOIN arrived ar ON ar."itemId" = sb."itemId" AND ar."branchId" = sb."branchId"
       WHERE sb."companyId" = ${companyId}::uuid
         AND sb.quantity > 0
         AND it."deletedAt" IS NULL
         AND (${day}::date - COALESCE(ls.last_date, ar.last_date, it."createdAt"::date)) >= ${stagnantDays}
    `);
    for (const row of rows) {
      const idle = row.daysIdle ?? 0;
      await this.notifications.raiseSafely({
        companyId,
        branchId: row.branchId,
        type: STAGNANT_STOCK,
        entityType: 'Item',
        entityId: row.itemId,
        entityRef: row.code,
        actionPath: `/inventory/stock?itemId=${row.itemId}`,
        titleAr: `صنف وقف عن الحركة: ${row.nameAr || row.code}`,
        titleEn: `Item stopped moving: ${row.nameEn || row.code}`,
        bodyAr:
          `آخر حركة للصنف ${row.code} كانت ${row.lastMovement ?? 'مش مسجلة'}، ` +
          `وعمر الرصيد ${idle} يوم (الحد ${stagnantDays})، والرصيد ` +
          `${new Prisma.Decimal(row.quantity).toFixed(2)}.`,
        bodyEn:
          `Item ${row.code} last moved on ${row.lastMovement ?? 'no recorded date'}, ` +
          `${idle} days ago (the limit is ${stagnantDays}), and the balance is ` +
          `${new Prisma.Decimal(row.quantity).toFixed(2)}.`,
        dedupe: dedupeKey({ type: STAGNANT_STOCK, entityId: row.itemId, suffix: row.branchId }),
      });
    }
    return rows.length;
  }
}

function shiftDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
