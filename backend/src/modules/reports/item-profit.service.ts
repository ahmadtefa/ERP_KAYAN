import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { companyToday } from '../../common/time/company-today';
import { PrismaService } from '../../common/prisma/prisma.service';
import { Optional } from '@nestjs/common';
import { SalePriceSuggestionService } from '../inventory/sale-price-suggestion.service';

const MONEY_SCALE = 4;
const DISPLAY_SCALE = 2;
const QUANTITY_SCALE = 3;

/// The filters the report takes. Dates are the document dates, the period is
/// inclusive at both ends, and an absent period is the current month up to
/// today in the company's own calendar.
export interface ItemProfitQuery {
  from?: string;
  to?: string;
  branchId?: string;
  warehouseId?: string;
  customerId?: string;
  includeStopped?: boolean;
}

export type ItemProfitAlert = 'BELOW_COST' | 'ZERO_REVENUE' | 'COST_UNKNOWN' | null;

export interface ItemProfitRow {
  itemId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  unit: string;
  /** Net quantity sold: sales minus the returns that came back in the period. */
  quantity: string;
  /** Value before tax, after the line discount and the line's share of the invoice discount. */
  revenue: string;
  /** The tax inside that value, per line at the line's own rate; informational. */
  tax: string | null;
  /** Null when the caller may not read cost. */
  cost: string | null;
  margin: string | null;
  /** Null when the caller may not read profit, and also when revenue is zero. */
  marginPercent: string | null;
  movements: number;
  alert: ItemProfitAlert;
  costKnown: boolean;
  /** What the shop's margin would put on the shelf, when it can be worked out. */
  suggestedPrice: string | null;
  /** Suggested minus the price on the shelf; negative when the shelf is above it. */
  priceDifference: string | null;
}

export interface ItemProfitReport {
  from: string;
  to: string;
  rows: ItemProfitRow[];
  totals: {
    revenue: string;
    tax: string | null;
    cost: string | null;
    margin: string | null;
    marginPercent: string | null;
    items: number;
  };
  /** Rows whose cost the books never recorded, kept apart from every total. */
  excluded: { items: number; revenue: string; quantity: string };
  canSeeCost: boolean;
}

type RawRow = {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  unit: string;
  isActive: boolean;
  qty: string;
  revenue: string;
  tax: string;
  cost: string;
  movements: number;
};

/**
 * What each item earned, what it cost, and what was left - the one report that
 * answers "which items make money and which ones are being given away".
 *
 * Read from posted documents and from the stock movements they wrote: a line's
 * revenue is its own value after both discounts, its tax is the tax the
 * document itself extracted for that line, and its cost is the cost the goods
 * actually left (or came back) at. Nothing is recomputed from today's average,
 * so a report of a past month keeps saying what that month said.
 */
@Injectable()
export class ItemProfitService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly priceSuggestions?: SalePriceSuggestionService,
  ) {}

  async report(
    companyId: string,
    query: ItemProfitQuery,
    visibility: { canSeeCost: boolean },
  ): Promise<ItemProfitReport> {
    return this.prisma.$transaction(
      async (tx) => this.snapshot(tx, companyId, query, visibility),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  private async snapshot(
    tx: Prisma.TransactionClient,
    companyId: string,
    query: ItemProfitQuery,
    visibility: { canSeeCost: boolean },
  ): Promise<ItemProfitReport> {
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

    // The cost each line moved, read from the movement it wrote: goods leaving
    // carry their cost out, goods returning carry the same cost back, and a
    // movement priced at zero means the books never knew what the goods cost.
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
        SELECT l."itemId" AS item_id,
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
           AND l."itemId" IS NOT NULL
           AND l."isAdditionalCharge" = false
           ${branch}${warehouse}${customer}
      )
      SELECT it.id, it.code, it."nameAr", it."nameEn", it.unit, it."isActive",
             COALESCE(SUM(lines.qty), 0)::text AS qty,
             COALESCE(SUM(lines.revenue), 0)::text AS revenue,
             COALESCE(SUM(lines.tax), 0)::text AS tax,
             COALESCE(SUM(COALESCE(lines.cost, 0)), 0)::text AS cost,
             COALESCE(SUM(lines.moved), 0)::int AS movements
        FROM lines
        JOIN items it ON it.id = lines.item_id
       GROUP BY it.id, it.code, it."nameAr", it."nameEn", it.unit, it."isActive"
    `);

    const canSeeCost = visibility.canSeeCost;
    const rows: ItemProfitRow[] = [];
    let revenueTotal = new Prisma.Decimal(0);
    let taxTotal = new Prisma.Decimal(0);
    let costTotal = new Prisma.Decimal(0);
    let excludedRevenue = new Prisma.Decimal(0);
    let excludedQuantity = new Prisma.Decimal(0);
    let excludedItems = 0;
    let countedItems = 0;

    for (const row of raw) {
      if (!query.includeStopped && !row.isActive) continue;
      const quantity = new Prisma.Decimal(row.qty);
      const revenue = new Prisma.Decimal(row.revenue);
      const tax = new Prisma.Decimal(row.tax);
      const cost = new Prisma.Decimal(row.cost);
      // A row is priced when the goods behind it actually moved: the movement
      // is what says what they cost. A recorded cost of zero is a cost the
      // books know - goods that came in free - so it stays in the totals with
      // its whole price as margin. A line with no movement behind it (a
      // value-only credit note, or goods that left without the books ever
      // pricing them) is the one the report keeps apart.
      const costKnown = row.movements > 0;
      const margin = revenue.minus(cost);
      const alert: ItemProfitAlert = !costKnown
        ? 'COST_UNKNOWN'
        : revenue.isZero()
          ? 'ZERO_REVENUE'
          : margin.lessThan(0)
            ? 'BELOW_COST'
            : null;

      // The report adds up the figures it prints, not the raw ones: a reader who
      // adds the column with a calculator must land on the total on the page.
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
        countedItems += 1;
      } else {
        excludedRevenue = excludedRevenue.plus(revenueShown);
        excludedQuantity = excludedQuantity.plus(quantity);
        excludedItems += 1;
      }

      rows.push({
        itemId: row.id,
        code: row.code,
        nameAr: row.nameAr,
        nameEn: row.nameEn,
        unit: row.unit,
        quantity: quantity.toFixed(QUANTITY_SCALE),
        revenue: revenueShown.toFixed(DISPLAY_SCALE),
        tax: tax.toDecimalPlaces(DISPLAY_SCALE).toFixed(DISPLAY_SCALE),
        // A row whose cost the books never recorded shows no cost, no margin
        // and no percentage: a zero there would read as a real figure.
        cost: canSeeCost && costKnown ? costShown.toFixed(DISPLAY_SCALE) : null,
        margin: canSeeCost && costKnown ? marginShown.toFixed(DISPLAY_SCALE) : null,
        marginPercent:
          canSeeCost && costKnown && percentShown ? percentShown.toFixed(DISPLAY_SCALE) : null,
        movements: Number(row.movements),
        alert,
        costKnown,
        // Filled in after the period is read, from today's cost.
        suggestedPrice: null,
        priceDifference: null,
      });
    }

    const ordered = this.order(rows, canSeeCost);
    // The suggested price is a reading of today's cost, not of the period, so
    // it is added here rather than inside the period's own query. A reader who
    // may not see cost is not shown a price built out of it.
    const suggestions = this.priceSuggestions
      ? await this.priceSuggestions.forItems(companyId, ordered.map((row) => row.itemId))
      : new Map();
    const withPrices = ordered.map((row) => {
      const suggestion = suggestions.get(row.itemId);
      const shown = canSeeCost && suggestion?.status === 'OK' ? suggestion : null;
      return {
        ...row,
        suggestedPrice: shown?.suggestedPrice ?? null,
        priceDifference: shown?.difference ?? null,
      };
    });
    const marginTotal = revenueTotal.minus(costTotal);
    return {
      from,
      to,
      rows: withPrices,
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
        items: countedItems,
      },
      excluded: {
        items: excludedItems,
        revenue: excludedRevenue.toDecimalPlaces(DISPLAY_SCALE).toFixed(DISPLAY_SCALE),
        quantity: excludedQuantity.toFixed(QUANTITY_SCALE),
      },
      canSeeCost,
    };
  }

  /// The order the report promises: a reader who may see profit reads it by
  /// margin, a reader who may not reads it by what sold. Either way the rows
  /// whose cost is unknown come after every priced row, in code order, so they
  /// never sit between two figures that can be compared.
  private order(rows: ItemProfitRow[], byMargin: boolean): ItemProfitRow[] {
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
      if (!byMargin) {
        const byQuantity = Number(b.quantity) - Number(a.quantity);
        if (byQuantity !== 0) return byQuantity;
      }
      return a.code.localeCompare(b.code, 'en');
    });
    return [...priced, ...unpriced];
  }
}
