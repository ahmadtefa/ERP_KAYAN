import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { companyToday } from '../../common/time/company-today';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CompanySettingsService } from '../../common/settings/company-settings.module';

const QUANTITY_SCALE = 3;
const RATE_SCALE = 3;

export type ReorderStatus =
  | 'ORDER_TODAY'
  | 'AFTER_DAYS'
  | 'NO_SUGGESTION'
  | 'NO_RATE'
  | 'LEAD_MISSING';

export interface ReorderQuery {
  to?: string;
  branchId?: string;
  windowDays?: number;
  itemId?: string;
  /** Only the items the suggestion wants ordered today. */
  dueOnly?: boolean;
}

export interface ReorderRow {
  itemId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  unit: string;
  branchId: string;
  branchNameAr: string;
  branchNameEn: string;
  balance: string;
  /** Net quantity sold per day over the window, three decimals. */
  dailyRate: string;
  /** The lead time actually used: the item's own, else the supplier's, floored at the minimum. */
  leadTimeDays: number | null;
  lastPurchaseDate: string | null;
  suggestedQuantity: number | null;
  orderDate: string | null;
  status: ReorderStatus;
  /** Days until the order date when the status is AFTER_DAYS. */
  daysUntilOrder: number | null;
}

export interface ReorderReport {
  /** False when the company turned the suggestion off in its settings. */
  enabled: boolean;
  from: string;
  to: string;
  windowDays: number;
  safetyDays: number;
  rows: ReorderRow[];
}

type RawRow = {
  itemId: string;
  branchId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  unit: string;
  branchNameAr: string;
  branchNameEn: string;
  balance: string;
  netSold: string;
  itemLead: number | null;
  supplierLead: number | null;
  lastPurchase: Date | null;
};

/**
 * How much of each item to order, and when to order it.
 *
 * Every figure comes from what the company already recorded: the balance it
 * holds, the quantity it sold in the window, and how long its supplier takes.
 * Nothing leaves the building, which is why the feature is on by default -
 * it only reads and shows.
 *
 * The suggestion is per branch: a branch that sells fast is not helped by
 * another branch's pile, so the balance, the sales and the last purchase are
 * all the branch's own.
 */
@Injectable()
export class ReorderSuggestionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: CompanySettingsService,
  ) {}

  async report(companyId: string, query: ReorderQuery = {}): Promise<ReorderReport> {
    const config = await this.settings.get(companyId);
    const to = query.to?.slice(0, 10) ?? (await companyToday(this.prisma as never, companyId));
    const windowDays = Math.min(Math.max(query.windowDays ?? config.reorderWindowDays, 7), 365);
    const safetyDays = config.reorderSafetyDays;
    const defaultLead = config.reorderDefaultLeadDays;
    const minLead = config.reorderMinLeadDays;
    const from = addDays(to, -(windowDays - 1));
    if (!config.reorderEnabled) {
      // Turned off: the report says so instead of quietly returning nothing.
      return { enabled: false, from, to, windowDays, safetyDays, rows: [] };
    }

    const rows = await this.prisma.$queryRaw<RawRow[]>(Prisma.sql`
      WITH sold AS (
        SELECT l."itemId" AS item_id, i."branchId" AS branch_id,
               SUM(CASE WHEN i."documentType" = 'CREDIT_NOTE' THEN -l.quantity ELSE l.quantity END) AS net
          FROM sales_invoice_lines l
          JOIN sales_invoices i ON i.id = l."invoiceId"
         WHERE i."companyId" = ${companyId}::uuid
           AND i."deletedAt" IS NULL
           AND i.status = 'POSTED'
           AND i."documentType" IN ('INVOICE', 'CREDIT_NOTE')
           AND i."invoiceDate" >= ${from}::date
           AND i."invoiceDate" <= ${to}::date
           AND l."itemId" IS NOT NULL
           AND l."isAdditionalCharge" = false
         GROUP BY 1, 2
      ), last_purchase AS (
        SELECT DISTINCT ON (l."itemId", i."branchId")
               l."itemId" AS item_id, i."branchId" AS branch_id,
               i."invoiceDate" AS last_date, i."supplierId" AS supplier_id
          FROM purchase_invoice_lines l
          JOIN purchase_invoices i ON i.id = l."invoiceId"
         WHERE i."companyId" = ${companyId}::uuid
           AND i."deletedAt" IS NULL
           AND i.status = 'POSTED'
           AND l."itemId" IS NOT NULL
         ORDER BY l."itemId", i."branchId", i."invoiceDate" DESC
      )
      SELECT b."itemId" AS "itemId", b."branchId" AS "branchId",
             it.code, it."nameAr", it."nameEn", it.unit,
             br."nameAr" AS "branchNameAr", br."nameEn" AS "branchNameEn",
             b.quantity::text AS balance,
             COALESCE(sold.net, 0)::text AS "netSold",
             it."leadTimeDays" AS "itemLead",
             s."leadTimeDays" AS "supplierLead",
             lp.last_date AS "lastPurchase"
        FROM stock_balances b
        JOIN items it ON it.id = b."itemId" AND it."isActive"
        JOIN branches br ON br.id = b."branchId"
        LEFT JOIN sold ON sold.item_id = b."itemId" AND sold.branch_id = b."branchId"
        LEFT JOIN last_purchase lp ON lp.item_id = b."itemId" AND lp.branch_id = b."branchId"
        LEFT JOIN suppliers s ON s.id = lp.supplier_id
       WHERE b."companyId" = ${companyId}::uuid
         ${query.branchId ? Prisma.sql`AND b."branchId" = ${query.branchId}::uuid` : Prisma.sql``}
         ${query.itemId ? Prisma.sql`AND b."itemId" = ${query.itemId}::uuid` : Prisma.sql``}
       ORDER BY it.code ASC, br.code ASC
    `);

    const shaped: ReorderRow[] = rows.map((row) => {
      const balance = new Prisma.Decimal(row.balance);
      const netSold = new Prisma.Decimal(row.netSold);
      const rate = netSold.div(windowDays);
      // The item's own lead time wins; otherwise the supplier's, and the
      // company default for a supplier that never said. An item with neither a
      // lead time nor a recorded supplier cannot be planned at all.
      const itemLead = row.itemLead ?? null;
      const supplierLead = row.supplierLead ?? (row.lastPurchase ? defaultLead : null);
      const rawLead = itemLead ?? supplierLead;
      const leadTimeDays = rawLead === null ? null : Math.max(rawLead, minLead);
      const lastPurchaseDate = row.lastPurchase ? toDateString(row.lastPurchase) : null;

      if (rate.isZero()) {
        return {
          ...base(row, balance),
          dailyRate: rate.toFixed(RATE_SCALE),
          leadTimeDays,
          lastPurchaseDate,
          suggestedQuantity: null,
          orderDate: null,
          status: 'NO_RATE' as ReorderStatus,
          daysUntilOrder: null,
        };
      }
      if (leadTimeDays === null) {
        return {
          ...base(row, balance),
          dailyRate: rate.toFixed(RATE_SCALE),
          leadTimeDays: null,
          lastPurchaseDate,
          suggestedQuantity: null,
          orderDate: null,
          status: 'LEAD_MISSING' as ReorderStatus,
          daysUntilOrder: null,
        };
      }

      const raw = rate.times(leadTimeDays + safetyDays).minus(balance);
      // Rounded up to whole units; nothing to order when the answer is zero or
      // less, and the status says so rather than printing a zero.
      const suggested = raw.lessThanOrEqualTo(0) ? null : Math.ceil(raw.toNumber());
      const daysLeft = Math.round(balance.div(rate).toNumber());
      const orderDate = addDays(to, daysLeft - leadTimeDays);
      const daysUntilOrder = daysBetween(to, orderDate);
      // Nothing to order means nothing to schedule: the row says so instead of
      // carrying a status that would put it on a buying list.
      return {
        ...base(row, balance),
        dailyRate: rate.toFixed(RATE_SCALE),
        leadTimeDays,
        lastPurchaseDate,
        suggestedQuantity: suggested,
        orderDate,
        status: (suggested === null
          ? 'NO_SUGGESTION'
          : daysUntilOrder <= 0
            ? 'ORDER_TODAY'
            : 'AFTER_DAYS') as ReorderStatus,
        daysUntilOrder: suggested === null ? null : daysUntilOrder,
      };
    });

    return {
      enabled: true,
      from,
      to,
      windowDays,
      safetyDays,
      rows: query.dueOnly ? shaped.filter((row) => row.status === 'ORDER_TODAY') : shaped,
    };
  }
}

function base(row: RawRow, balance: Prisma.Decimal) {
  return {
    itemId: row.itemId,
    code: row.code,
    nameAr: row.nameAr,
    nameEn: row.nameEn,
    unit: row.unit,
    branchId: row.branchId,
    branchNameAr: row.branchNameAr,
    branchNameEn: row.branchNameEn,
    balance: balance.toFixed(QUANTITY_SCALE),
  };
}

/** A calendar day as YYYY-MM-DD, in the company's own day, not the server's. */
function toDateString(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  const a = new Date(`${from}T00:00:00Z`).getTime();
  const b = new Date(`${to}T00:00:00Z`).getTime();
  return Math.round((b - a) / 86_400_000);
}
