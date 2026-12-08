import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { companyToday, dayInZone } from '../../common/time/company-today';

const MONEY = 2;

/** Which stock documents count as a real movement. An opening balance is not one. */
const OPENING_TYPES = ['OPENING_BALANCE', 'ITEM_OPENING_STOCK'];

/**
 * A transfer moves goods between two stores of the same company. It is not a
 * sale, so it must not restart the idle clock (decision 32): both legs are
 * excluded from the last real movement, and the branch the goods landed in
 * still counts its age from the last time they actually moved.
 */
const TRANSFER_TYPES = ['STOCK_TRANSFER_IN', 'STOCK_TRANSFER_OUT'];

/** Everything that is not a market movement: an opening position or a transfer. */
const NON_MARKET_TYPES = [...OPENING_TYPES, ...TRANSFER_TYPES];

export interface StagnantStockQuery {
  /** Report date. Defaults to today in the company's timezone. */
  to?: string;
  /** How many idle days make an item stagnant. Defaults to 90. */
  days?: number;
  branchId?: string;
  partyId?: string;
  /** Zero-balance rows are hidden unless the caller asks for them. */
  excludeZero?: boolean;
  /** Keep only rows whose last movement is of this kind. */
  movementType?: string;
}

const TYPE_LABEL_AR: Record<string, string> = {
  SALES_INVOICE: 'بيع',
  SALES_RETURN: 'مرتجع بيع',
  PURCHASE_INVOICE: 'شراء',
  PURCHASE_RETURN: 'مرتجع شراء',
  STOCK_TRANSFER_IN: 'تحويل وارد',
  STOCK_TRANSFER_OUT: 'تحويل صادر',
  STOCK_WRITE_OFF: 'إهلاك',
  STOCK_DOCUMENT_REVERSAL: 'عكس مستند مخزون',
  SALES_INVOICE_REVERSAL: 'عكس فاتورة بيع',
  PURCHASE_INVOICE_REVERSAL: 'عكس فاتورة شراء',
};

const TYPE_LABEL_EN: Record<string, string> = {
  SALES_INVOICE: 'Sale',
  SALES_RETURN: 'Sales return',
  PURCHASE_INVOICE: 'Purchase',
  PURCHASE_RETURN: 'Purchase return',
  STOCK_TRANSFER_IN: 'Transfer in',
  STOCK_TRANSFER_OUT: 'Transfer out',
  STOCK_WRITE_OFF: 'Write-off',
  STOCK_DOCUMENT_REVERSAL: 'Stock document reversal',
  SALES_INVOICE_REVERSAL: 'Sales invoice reversal',
  PURCHASE_INVOICE_REVERSAL: 'Purchase invoice reversal',
};

/** The movement kinds a caller may filter on, and the reference types behind each. */
const MOVEMENT_FILTER: Record<string, string[]> = {
  SALE: ['SALES_INVOICE', 'SALES_RETURN'],
  PURCHASE: ['PURCHASE_INVOICE', 'PURCHASE_RETURN'],
  // Kept so a caller asking for transfers gets an empty report rather than an
  // unfiltered one: a transfer is no longer a last movement at all.
  TRANSFER: [...TRANSFER_TYPES],
  WRITE_OFF: ['STOCK_WRITE_OFF'],
};

interface RawRow {
  itemId: string;
  itemCode: string;
  itemNameAr: string;
  itemNameEn: string;
  unit: string;
  branchId: string;
  branchCode: string;
  branchNameAr: string;
  branchNameEn: string;
  quantity: Prisma.Decimal;
  balanceValue: Prisma.Decimal | null;
  balanceQuantity: Prisma.Decimal | null;
  lastDate: Date | null;
  lastType: string | null;
  lastNumber: string | null;
  lastUnitCost: Prisma.Decimal | null;
  lastDirection: string | null;
  /** The last real movement happened at another branch of the company. */
  lastOtherBranch: boolean;
  partyId: string | null;
  partyNameAr: string | null;
  partyNameEn: string | null;
  openDate: Date | null;
  openUnitCost: Prisma.Decimal | null;
  standardCost: Prisma.Decimal | null;
}

/**
 * Stagnant inventory: the capital sitting in items nothing has moved.
 *
 * The rules it follows, all of them visible on the screen:
 *
 *  * an opening balance is not a movement, but it is stock: it counts in the
 *    balance and the idle age runs from its date, and the last-movement column
 *    says "opening balance" with that date rather than "no movement";
 *  * the day exactly on the cutoff counts as stagnant, and the screen says so;
 *  * a transfer is not a movement: moving goods between two stores says nothing
 *    about the market, so it never restarts the idle age, and a branch that
 *    only received the goods by transfer counts from the last real movement
 *    anywhere in the company (decision 32);
 *  * the cost is the pre-tax average cost of the unit - the stock valuation
 *    already carries it before tax, because a purchase posts its inventory
 *    line before VAT - and a row whose cost came from a fallback (last
 *    purchase, then the item's catalogue price) is marked estimated;
 *  * a negative balance is shown with a warning, never dropped.
 */
@Injectable()
export class StagnantInventoryService {
  constructor(private readonly prisma: PrismaService) {}

  async report(companyId: string, query: StagnantStockQuery, mayReadCost: boolean) {
    // The report date is the company's own day, read from its row; the Cairo day
    // in the code is only a fallback for when the row cannot be read.
    const today = await companyToday(this.prisma as never, companyId).catch(() => dayInZone(null));
    const to = this.parseDay(query.to) ?? today;
    const days = Math.max(Number(query.days ?? 90) || 90, 1);
    const cutoff = this.shiftDays(to, -days);
    const excludeZero = query.excludeZero ?? true;

    const branchFilter = query.branchId
      ? Prisma.sql`AND m."branchId" = ${query.branchId}::uuid`
      : Prisma.sql``;
    const balanceBranchFilter = query.branchId
      ? Prisma.sql`AND b."branchId" = ${query.branchId}::uuid`
      : Prisma.sql``;
    const movementTypes = query.movementType ? MOVEMENT_FILTER[query.movementType] ?? [] : [];
    const movementFilter = movementTypes.length
      ? Prisma.sql`AND COALESCE(last_move."referenceType", market_move."referenceType") IN (${Prisma.join(movementTypes)})`
      : Prisma.sql``;
    const partyFilter = query.partyId
      ? Prisma.sql`AND (sale."customerId" = ${query.partyId}::uuid OR purchase."supplierId" = ${query.partyId}::uuid)`
      : Prisma.sql``;

    const rows = await this.prisma.$queryRaw<RawRow[]>(Prisma.sql`
      WITH balance AS (
        SELECT m."itemId", m."branchId",
               SUM(CASE WHEN m.direction = 'IN' THEN m.quantity ELSE -m.quantity END) AS quantity
          FROM stock_movements m
         WHERE m."companyId" = ${companyId}::uuid
           AND m."movementDate" <= ${to}::date
           ${branchFilter}
         GROUP BY 1, 2
      ), last_move AS (
        -- The last real movement of the branch: any direction, any document,
        -- opening balances and transfers excluded - one is a starting position
        -- and the other only moves the goods between stores, so neither says
        -- anything about the market.
        SELECT DISTINCT ON (m."itemId", m."branchId")
               m."itemId", m."branchId", m."movementDate" AS "lastDate",
               m."referenceType", m."referenceNumber", m."referenceId",
               m."unitCost" AS "lastUnitCost", m.direction
          FROM stock_movements m
         WHERE m."companyId" = ${companyId}::uuid
           AND m."movementDate" <= ${to}::date
           AND m."referenceType" NOT IN (${Prisma.join(NON_MARKET_TYPES)})
           ${branchFilter}
         ORDER BY m."itemId", m."branchId", m."movementDate" DESC,
                  m."createdAt" DESC, m."referenceNumber" DESC NULLS LAST
      ), transferred AS (
        -- The branches whose stock arrived or left by transfer. Only those need
        -- the company-wide fallback below: a branch that never saw a transfer
        -- keeps its own history, so an opening balance there is not hidden by a
        -- sale somewhere else.
        SELECT DISTINCT m."itemId", m."branchId"
          FROM stock_movements m
         WHERE m."companyId" = ${companyId}::uuid
           AND m."movementDate" <= ${to}::date
           AND m."referenceType" IN (${Prisma.join(TRANSFER_TYPES)})
           ${branchFilter}
      ), market_move AS (
        -- The same, across the whole company: a branch that only ever received
        -- the goods by transfer never traded them itself, and its idle age
        -- still runs from the last time the goods really moved anywhere.
        SELECT DISTINCT ON (m."itemId")
               m."itemId", m."movementDate" AS "lastDate",
               m."referenceType", m."referenceNumber", m."referenceId",
               m."unitCost" AS "lastUnitCost", m.direction
          FROM stock_movements m
         WHERE m."companyId" = ${companyId}::uuid
           AND m."movementDate" <= ${to}::date
           AND m."referenceType" NOT IN (${Prisma.join(NON_MARKET_TYPES)})
         ORDER BY m."itemId", m."movementDate" DESC,
                  m."createdAt" DESC, m."referenceNumber" DESC NULLS LAST
      ), opened AS (
        SELECT m."itemId", m."branchId",
               MIN(m."movementDate") AS "openDate",
               MIN(m."unitCost") AS "openUnitCost"
          FROM stock_movements m
         WHERE m."companyId" = ${companyId}::uuid
           AND m."movementDate" <= ${to}::date
           AND m."referenceType" IN (${Prisma.join(OPENING_TYPES)})
           ${branchFilter}
         GROUP BY 1, 2
      )
      SELECT b."itemId", i.code AS "itemCode", i."nameAr" AS "itemNameAr", i."nameEn" AS "itemNameEn",
             i.unit, b."branchId", br.code AS "branchCode",
             br."nameAr" AS "branchNameAr", br."nameEn" AS "branchNameEn",
             b.quantity,
             sb.value AS "balanceValue", sb.quantity AS "balanceQuantity",
             COALESCE(last_move."lastDate", market_move."lastDate") AS "lastDate",
             COALESCE(last_move."referenceType", market_move."referenceType") AS "lastType",
             COALESCE(last_move."referenceNumber", market_move."referenceNumber") AS "lastNumber",
             COALESCE(last_move."lastUnitCost", market_move."lastUnitCost") AS "lastUnitCost",
             COALESCE(last_move.direction, market_move.direction) AS "lastDirection",
             (last_move."lastDate" IS NULL AND market_move."lastDate" IS NOT NULL) AS "lastOtherBranch",
             COALESCE(sale."customerId", purchase."supplierId") AS "partyId",
             COALESCE(cust."nameAr", supp."nameAr") AS "partyNameAr",
             COALESCE(cust."nameEn", supp."nameEn") AS "partyNameEn",
             opened."openDate", opened."openUnitCost",
             i."purchasePrice" AS "standardCost"
        FROM balance b
        JOIN items i ON i.id = b."itemId" AND i."deletedAt" IS NULL
        JOIN branches br ON br.id = b."branchId"
        LEFT JOIN stock_balances sb
               ON sb."itemId" = b."itemId" AND sb."branchId" = b."branchId"
              AND sb."companyId" = ${companyId}::uuid
        LEFT JOIN last_move ON last_move."itemId" = b."itemId" AND last_move."branchId" = b."branchId"
        LEFT JOIN transferred ON transferred."itemId" = b."itemId"
              AND transferred."branchId" = b."branchId"
        LEFT JOIN market_move ON market_move."itemId" = b."itemId"
              AND transferred."itemId" IS NOT NULL
        LEFT JOIN opened ON opened."itemId" = b."itemId" AND opened."branchId" = b."branchId"
        LEFT JOIN sales_invoices sale
               ON COALESCE(last_move."referenceType", market_move."referenceType") LIKE 'SALES%'
              AND sale.id = COALESCE(last_move."referenceId", market_move."referenceId")
        LEFT JOIN customers cust ON cust.id = sale."customerId"
        LEFT JOIN purchase_invoices purchase
               ON COALESCE(last_move."referenceType", market_move."referenceType") LIKE 'PURCHASE%'
              AND purchase.id = COALESCE(last_move."referenceId", market_move."referenceId")
        LEFT JOIN suppliers supp ON supp.id = purchase."supplierId"
       WHERE (${excludeZero} = false OR b.quantity <> 0)
         AND (COALESCE(last_move."lastDate", market_move."lastDate") IS NULL
              OR COALESCE(last_move."lastDate", market_move."lastDate") <= ${cutoff}::date)
         ${movementFilter}
         ${partyFilter}
       ORDER BY sb.value DESC NULLS LAST,
                COALESCE(last_move."lastDate", market_move."lastDate") ASC NULLS FIRST,
                i.code ASC
    `);

    const reportDate = new Date(`${to}T00:00:00.000Z`);
    const mapped = rows.map((row) => {
      const quantity = new Prisma.Decimal(row.quantity ?? 0);
      const cost = this.costOf(row);
      const value = mayReadCost ? quantity.times(cost.unitCost).toDecimalPlaces(MONEY) : null;
      const anchor = row.lastDate ?? row.openDate;
      const ageDays = anchor
        ? Math.floor((reportDate.getTime() - new Date(anchor).getTime()) / 86_400_000)
        : null;
      const kind = row.lastDate ? 'MOVEMENT' : row.openDate ? 'OPENING' : 'NONE';
      // An opening balance row has no movement behind it, so its kind, its
      // price and its party are not "the last one": they say so instead of
      // borrowing the opening cost as if a purchase had happened.
      const opening = kind === 'OPENING';
      return {
        itemId: row.itemId,
        itemCode: row.itemCode,
        itemNameAr: row.itemNameAr,
        itemNameEn: row.itemNameEn,
        unit: row.unit,
        branchId: row.branchId,
        branchCode: row.branchCode,
        branchNameAr: row.branchNameAr,
        branchNameEn: row.branchNameEn,
        quantity: quantity.toFixed(4),
        unitCost: mayReadCost ? cost.unitCost.toFixed(4) : null,
        value: value ? value.toFixed(MONEY) : null,
        lastMovementKind: kind,
        lastMovementOn: anchor ? new Date(anchor).toISOString().slice(0, 10) : null,
        lastMovementType: opening ? 'OPENING_BALANCE' : row.lastType,
        lastMovementTypeAr: opening
          ? 'رصيد افتتاحي'
          : row.lastType
            ? TYPE_LABEL_AR[row.lastType] ?? row.lastType
            : null,
        lastMovementTypeEn: opening
          ? 'Opening balance'
          : row.lastType
            ? TYPE_LABEL_EN[row.lastType] ?? row.lastType
            : null,
        lastMovementNumber: opening ? null : row.lastNumber,
        lastMovementPrice:
          !opening && mayReadCost && row.lastUnitCost !== null ? row.lastUnitCost.toFixed(4) : null,
        lastMovementDirection: opening ? null : row.lastDirection,
        // A branch that only received the goods by transfer has no movement of
        // its own; its age runs from the last real movement anywhere, and the
        // screen says the movement was not at this branch.
        lastMovementOtherBranch: opening ? false : row.lastOtherBranch === true,
        ageDays,
        partyId: opening ? null : row.partyId,
        partyNameAr: opening ? null : row.partyNameAr,
        partyNameEn: opening ? null : row.partyNameEn,
        appliedDays: days,
        costEstimated: cost.estimated,
        negative: quantity.isNegative(),
      };
    });

    // A negative balance is stock the books say is owed the other way, not
    // capital sitting on the shelf: subtracting it would make the stagnant
    // total smaller than the stock actually standing there. It is reported on
    // its own line instead.
    const addValue = (rows: typeof mapped) =>
      rows.reduce((sum, row) => (row.value === null ? sum : sum.plus(row.value)), new Prisma.Decimal(0));
    const positiveRows = mapped.filter((row) => !row.negative);
    const negativeRows = mapped.filter((row) => row.negative);
    const totalValue = addValue(positiveRows);
    const negativeValue = addValue(negativeRows);

    return {
      to,
      days,
      cutoff,
      costVisible: mayReadCost,
      rows: mapped,
      totals: {
        // What the stagnant (non-negative) stock ties up.
        value: mayReadCost ? totalValue.toFixed(MONEY) : null,
        // Every row the report shows, negative ones included; they are counted
        // again on their own line below.
        items: mapped.length,
        // The negative balances, on their own line: how many, and how much.
        negativeRows: negativeRows.length,
        negativeValue: mayReadCost ? negativeValue.toFixed(MONEY) : null,
      },
    };
  }

  /**
   * The average cost of one unit, and whether it is a real average or a
   * stand-in. The stock balance carries the valuation the ledger agrees with;
   * without it the last movement's cost is the closest truth; the item's
   * catalogue price is only a last resort and is marked estimated.
   */
  private costOf(row: RawRow): { unitCost: Prisma.Decimal; estimated: boolean } {
    const quantity = new Prisma.Decimal(row.balanceQuantity ?? 0);
    if (row.balanceValue !== null && !quantity.isZero()) {
      return {
        unitCost: new Prisma.Decimal(row.balanceValue).div(quantity).toDecimalPlaces(4),
        estimated: false,
      };
    }
    if (row.lastUnitCost !== null && !new Prisma.Decimal(row.lastUnitCost).isZero()) {
      return { unitCost: new Prisma.Decimal(row.lastUnitCost), estimated: false };
    }
    if (row.openUnitCost !== null && !new Prisma.Decimal(row.openUnitCost).isZero()) {
      return { unitCost: new Prisma.Decimal(row.openUnitCost), estimated: false };
    }
    return { unitCost: new Prisma.Decimal(row.standardCost ?? 0), estimated: true };
  }

  private parseDay(value?: string): string | null {
    if (!value) return null;
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
    return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
  }

  private shiftDays(day: string, delta: number): string {
    const date = new Date(`${day}T00:00:00.000Z`);
    date.setUTCDate(date.getUTCDate() + delta);
    return date.toISOString().slice(0, 10);
  }
}
