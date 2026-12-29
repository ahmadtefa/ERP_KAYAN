import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { companyToday } from '../../common/time/company-today';
import { PrismaService } from '../../common/prisma/prisma.service';

const MONEY_SCALE = 4;
const DISPLAY_SCALE = 2;
const QUANTITY_SCALE = 3;

/// The filters the report takes. Dates are the document dates, the period is
/// inclusive at both ends, and an absent period is the current month up to
/// today in the company's own calendar.
export interface CustomerProfitQuery {
  from?: string;
  to?: string;
  branchId?: string;
  warehouseId?: string;
  customerId?: string;
}

export type CustomerProfitAlert = 'BELOW_COST' | 'ZERO_REVENUE' | 'COST_UNKNOWN' | null;

export interface CustomerProfitRow {
  customerId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  phone: string | null;
  /** How many posted documents in the period carried this customer. */
  documents: number;
  quantity: string;
  /** Net of the line discount, the line's share of the invoice discount, and the returns. */
  revenue: string;
  tax: string | null;
  cost: string | null;
  margin: string | null;
  marginPercent: string | null;
  alert: CustomerProfitAlert;
  costKnown: boolean;
}

export interface CustomerProfitReport {
  from: string;
  to: string;
  rows: CustomerProfitRow[];
  totals: {
    revenue: string;
    tax: string | null;
    cost: string | null;
    margin: string | null;
    marginPercent: string | null;
    customers: number;
  };
  /** Customers whose goods never moved, kept apart from every total. */
  excluded: { customers: number; revenue: string; quantity: string };
  canSeeCost: boolean;
}

type RawRow = {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  phone: string | null;
  qty: string;
  revenue: string;
  tax: string;
  cost: string;
  movements: number;
  documents: number;
};

/**
 * What each customer brought in, what their goods cost, and what was left.
 *
 * This is the item profit report read along the other axis, and it is read the
 * same way on purpose: the revenue of a line is its own value after the line
 * discount and the line's share of the invoice discount, a credit note counts
 * negative, and the cost is what the goods actually left (or came back) at,
 * taken from the stock movement the line wrote. Nothing is recomputed from
 * today's average, so a report of a past month keeps saying what that month
 * said, and the customers add up to the same gross profit the item report and
 * the profit and loss statement carry.
 */
@Injectable()
export class CustomerProfitService {
  constructor(private readonly prisma: PrismaService) {}

  async report(
    companyId: string,
    query: CustomerProfitQuery,
    visibility: { canSeeCost: boolean },
  ): Promise<CustomerProfitReport> {
    return this.prisma.$transaction(
      async (tx) => this.snapshot(tx, companyId, query, visibility),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  private async snapshot(
    tx: Prisma.TransactionClient,
    companyId: string,
    query: CustomerProfitQuery,
    visibility: { canSeeCost: boolean },
  ): Promise<CustomerProfitReport> {
    const to = query.to?.slice(0, 10) ?? (await companyToday(tx as never, companyId));
    const from = query.from?.slice(0, 10) ?? `${to.slice(0, 7)}-01`;

    const branch = query.branchId
      ? Prisma.sql`AND i."branchId" = ${query.branchId}::uuid`
      : Prisma.sql``;
    const warehouse = query.warehouseId
      ? Prisma.sql`AND i."warehouseId" = ${query.warehouseId}::uuid`
      : Prisma.sql``;
    const customer = query.customerId
      ? Prisma.sql`AND i."customerId" = ${query.customerId}::uuid`
      : Prisma.sql``;

    const raw = await tx.$queryRaw<RawRow[]>(Prisma.sql`
      WITH line_cost AS (
        SELECT "sourceLineId" AS line_id,
               SUM(CASE WHEN direction = 'OUT' THEN quantity * "unitCost"
                        ELSE -(quantity * "unitCost") END) AS cost,
               COUNT(*)::int AS moved
          FROM stock_movements
         WHERE "companyId" = ${companyId}::uuid
           AND "sourceLineId" IS NOT NULL
         GROUP BY 1
      ), lines AS (
        SELECT i."customerId" AS customer_id,
               i.id AS invoice_id,
               CASE WHEN i."documentType" = 'CREDIT_NOTE' THEN -l.quantity ELSE l.quantity END AS qty,
               CASE WHEN i."documentType" = 'CREDIT_NOTE'
                    THEN -(l."lineTotal" - l."invoiceDiscountAmount")
                    ELSE (l."lineTotal" - l."invoiceDiscountAmount") END AS revenue,
               CASE WHEN i."documentType" = 'CREDIT_NOTE' THEN -l."taxAmount" ELSE l."taxAmount" END AS tax,
               lc.cost AS cost,
               COALESCE(lc.moved, 0) AS moved
          FROM sales_invoice_lines l
          JOIN sales_invoices i ON i.id = l."invoiceId"
          LEFT JOIN line_cost lc ON lc.line_id = l.id
         WHERE i."companyId" = ${companyId}::uuid
           AND i."deletedAt" IS NULL
           AND i.status = 'POSTED'
           AND i."documentType" IN ('INVOICE', 'CREDIT_NOTE')
           AND i."invoiceDate" >= ${from}::date
           AND i."invoiceDate" <= ${to}::date
           AND i."customerId" IS NOT NULL
           AND l."itemId" IS NOT NULL
           AND l."isAdditionalCharge" = false
           ${branch}${warehouse}${customer}
      )
      SELECT c.id, c.code, c."nameAr", c."nameEn", c.phone,
             COALESCE(SUM(lines.qty), 0)::text AS qty,
             COALESCE(SUM(lines.revenue), 0)::text AS revenue,
             COALESCE(SUM(lines.tax), 0)::text AS tax,
             COALESCE(SUM(COALESCE(lines.cost, 0)), 0)::text AS cost,
             COALESCE(SUM(lines.moved), 0)::int AS movements,
             COUNT(DISTINCT lines.invoice_id)::int AS documents
        FROM lines
        JOIN customers c ON c.id = lines.customer_id
       GROUP BY c.id, c.code, c."nameAr", c."nameEn", c.phone
    `);

    const canSeeCost = visibility.canSeeCost;
    const rows: CustomerProfitRow[] = [];
    let revenueTotal = new Prisma.Decimal(0);
    let taxTotal = new Prisma.Decimal(0);
    let costTotal = new Prisma.Decimal(0);
    let excludedRevenue = new Prisma.Decimal(0);
    let excludedQuantity = new Prisma.Decimal(0);
    let excludedCustomers = 0;
    let countedCustomers = 0;

    for (const row of raw) {
      const quantity = new Prisma.Decimal(row.qty);
      const revenue = new Prisma.Decimal(row.revenue);
      const tax = new Prisma.Decimal(row.tax);
      const cost = new Prisma.Decimal(row.cost);
      // The movement is what says what the goods cost. A recorded zero is a
      // known cost; a line with no movement behind it never had one.
      const costKnown = row.movements > 0;
      const margin = revenue.minus(cost);
      const alert: CustomerProfitAlert = !costKnown
        ? 'COST_UNKNOWN'
        : revenue.isZero()
          ? 'ZERO_REVENUE'
          : margin.lessThan(0)
            ? 'BELOW_COST'
            : null;

      const revenueShown = revenue.toDecimalPlaces(DISPLAY_SCALE);
      const costShown = cost.toDecimalPlaces(DISPLAY_SCALE);
      const marginShown = revenueShown.minus(costShown);
      const percentShown = revenueShown.isZero()
        ? null
        : marginShown.div(revenueShown).times(100).toDecimalPlaces(DISPLAY_SCALE);

      if (costKnown) {
        revenueTotal = revenueTotal.plus(revenueShown);
        taxTotal = taxTotal.plus(tax.toDecimalPlaces(DISPLAY_SCALE));
        costTotal = costTotal.plus(costShown);
        countedCustomers += 1;
      } else {
        excludedRevenue = excludedRevenue.plus(revenueShown);
        excludedQuantity = excludedQuantity.plus(quantity);
        excludedCustomers += 1;
      }

      rows.push({
        customerId: row.id,
        code: row.code,
        nameAr: row.nameAr,
        nameEn: row.nameEn,
        phone: row.phone,
        documents: Number(row.documents),
        quantity: quantity.toFixed(QUANTITY_SCALE),
        revenue: revenueShown.toFixed(DISPLAY_SCALE),
        tax: tax.toDecimalPlaces(DISPLAY_SCALE).toFixed(DISPLAY_SCALE),
        cost: canSeeCost && costKnown ? costShown.toFixed(DISPLAY_SCALE) : null,
        margin: canSeeCost && costKnown ? marginShown.toFixed(DISPLAY_SCALE) : null,
        marginPercent:
          canSeeCost && costKnown && percentShown ? percentShown.toFixed(DISPLAY_SCALE) : null,
        alert,
        costKnown,
      });
    }

    const marginTotal = revenueTotal.minus(costTotal);
    return {
      from,
      to,
      rows: this.order(rows, canSeeCost),
      totals: {
        revenue: revenueTotal.toDecimalPlaces(DISPLAY_SCALE).toFixed(DISPLAY_SCALE),
        tax: taxTotal.toDecimalPlaces(DISPLAY_SCALE).toFixed(DISPLAY_SCALE),
        cost: canSeeCost ? costTotal.toDecimalPlaces(DISPLAY_SCALE).toFixed(DISPLAY_SCALE) : null,
        margin: canSeeCost ? marginTotal.toDecimalPlaces(DISPLAY_SCALE).toFixed(DISPLAY_SCALE) : null,
        marginPercent:
          canSeeCost && !revenueTotal.isZero()
            ? marginTotal
                .div(revenueTotal)
                .times(100)
                .toDecimalPlaces(DISPLAY_SCALE)
                .toFixed(DISPLAY_SCALE)
            : null,
        customers: countedCustomers,
      },
      excluded: {
        customers: excludedCustomers,
        revenue: excludedRevenue.toDecimalPlaces(DISPLAY_SCALE).toFixed(DISPLAY_SCALE),
        quantity: excludedQuantity.toFixed(QUANTITY_SCALE),
      },
      canSeeCost,
    };
  }

  /// The order the report promises: a reader who may see profit reads it by
  /// margin, a reader who may not reads it by what sold. Either way the
  /// customers whose cost is unknown come after every priced one, in code
  /// order, so they never sit between two figures that can be compared.
  private order(rows: CustomerProfitRow[], byMargin: boolean): CustomerProfitRow[] {
    const priced = rows.filter((row) => row.costKnown);
    const unpriced = rows
      .filter((row) => !row.costKnown)
      .sort((a, b) => a.code.localeCompare(b.code, 'en'));
    priced.sort((a, b) => {
      if (byMargin) {
        const byMarginValue = Number(b.margin) - Number(a.margin);
        if (byMarginValue !== 0) return byMarginValue;
      }
      const byRevenue = Number(b.revenue) - Number(a.revenue);
      if (byRevenue !== 0) return byRevenue;
      return a.code.localeCompare(b.code, 'en');
    });
    return [...priced, ...unpriced];
  }
}
