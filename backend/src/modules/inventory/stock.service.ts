import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';

const MONEY_SCALE = 4;

/**
 * Reads the stock ledger.
 *
 * The balance table is a running total kept in step with the movements inside
 * the posting transaction, so this is a plain read rather than an aggregate
 * over every movement ever recorded.
 */
@Injectable()
export class StockService {
  constructor(private readonly prisma: PrismaService) {}

  async balances(
    companyId: string,
    filters: { branchId?: string; itemId?: string; onlyInStock?: boolean },
    mayReadCost = true,
    warehouseIds?: string[],
  ) {
    const where: Prisma.StockBalanceWhereInput = { companyId };
    if (filters.branchId) where.branchId = filters.branchId;
    if (filters.itemId) where.itemId = filters.itemId;
    // `stock_balances` has no warehouse dimension, so a caller restricted to
    // particular shelves is answered from the per-warehouse table instead of
    // being shown the branch total. Returning the total would overstate what
    // they hold; returning nothing would hide their own shelves.
    if (warehouseIds !== undefined) {
      return this.balancesByWarehouse(companyId, filters, mayReadCost, warehouseIds);
    }

    const rows = await this.prisma.stockBalance.findMany({
      where,
      include: {
        item: {
          select: { code: true, nameEn: true, nameAr: true, unit: true },
        },
        branch: { select: { code: true, nameEn: true, nameAr: true } },
      },
      orderBy: { itemId: 'asc' },
    });

    const mapped = rows.map((r) => {
      const quantity = r.quantity;
      const value = r.value;
      // Weighted average: the value on hand divided by the quantity on hand.
      const averageCost = quantity.isZero()
        ? new Prisma.Decimal(0)
        : value.div(quantity).toDecimalPlaces(MONEY_SCALE);

      return {
        itemId: r.itemId,
        itemCode: r.item.code,
        itemNameEn: r.item.nameEn,
        itemNameAr: r.item.nameAr,
        unit: r.item.unit,
        branchId: r.branchId,
        branchCode: r.branch.code,
        quantity: quantity.toFixed(MONEY_SCALE),
        // Valuation and average cost are cost figures: redact without cost.read.
        value: mayReadCost ? value.toFixed(MONEY_SCALE) : null,
        averageCost: mayReadCost ? averageCost.toFixed(MONEY_SCALE) : null,
      };
    });

    return filters.onlyInStock
      ? mapped.filter((m) => !new Prisma.Decimal(m.quantity).isZero())
      : mapped;
  }

  /// Branch totals, split by the warehouses the caller may see.
  ///
  /// A warehouse-restricted account asks for "stock"; the honest answer is what
  /// sits on their own shelves, not the branch figure that includes shelves
  /// they were never granted. The ledger is the only per-warehouse source, and
  /// it is the same signed-movement sum `/stock/by-warehouse` uses.
  private async balancesByWarehouse(
    companyId: string,
    filters: { branchId?: string; itemId?: string; onlyInStock?: boolean },
    mayReadCost: boolean,
    warehouseIds: string[],
  ) {
    if (warehouseIds.length === 0) return [];
    const rows = await this.prisma.$queryRaw<
      Array<{ warehouseId: string; itemId: string; quantity: unknown }>
    >(Prisma.sql`
      SELECT "warehouseId", "itemId",
             SUM(CASE WHEN "direction" = 'IN' THEN "quantity" ELSE -"quantity" END) AS quantity
        FROM stock_movements
       WHERE "companyId" = ${companyId}::uuid
         AND "warehouseId" = ANY(${warehouseIds}::uuid[])
         AND (${filters.branchId ?? null}::uuid IS NULL OR "branchId" = ${filters.branchId ?? null}::uuid)
         AND (${filters.itemId ?? null}::uuid IS NULL OR "itemId" = ${filters.itemId ?? null}::uuid)
       GROUP BY "warehouseId", "itemId"
       ORDER BY "itemId", "warehouseId"
    `);
    const itemIds = [...new Set(rows.map((row) => row.itemId))];
    if (itemIds.length === 0) return [];
    const [items, warehouses] = await Promise.all([
      this.prisma.item.findMany({
        where: { id: { in: itemIds }, companyId, deletedAt: null },
        select: { id: true, code: true, nameEn: true, nameAr: true, unit: true },
      }),
      this.prisma.warehouse.findMany({
        where: { id: { in: warehouseIds }, companyId },
        select: { id: true, code: true, nameEn: true, nameAr: true },
      }),
    ]);
    const itemOf = new Map(items.map((item) => [item.id, item]));
    const warehouseOf = new Map(warehouses.map((w) => [w.id, w]));
    const mapped = rows
      .filter((row) => itemOf.has(row.itemId))
      .map((row) => {
        const item = itemOf.get(row.itemId)!;
        const warehouse = warehouseOf.get(row.warehouseId);
        const quantity = new Prisma.Decimal(String(row.quantity ?? 0));
        return {
          itemId: item.id,
          itemCode: item.code,
          itemNameEn: item.nameEn,
          itemNameAr: item.nameAr,
          unit: item.unit,
          branchId: filters.branchId ?? null,
          warehouseId: row.warehouseId,
          warehouseCode: warehouse?.code ?? null,
          warehouseNameEn: warehouse?.nameEn ?? null,
          warehouseNameAr: warehouse?.nameAr ?? null,
          quantity: quantity.toFixed(MONEY_SCALE),
          // Cost never appears here: the warehouse balance view redacts value
          // through the same report rules, and a second source of value would
          // be a second place to leak it.
          value: null,
          averageCost: null,
        };
      });
    return filters.onlyInStock
      ? mapped.filter((m) => !new Prisma.Decimal(m.quantity).isZero())
      : mapped;
  }

  /// Where each item actually sits, warehouse by warehouse.
  ///
  /// `stock_balances` is kept per branch and item, so it cannot answer "how
  /// much is in the main store". The append-only ledger can: this adds the
  /// signed movements per warehouse. A movement without a warehouse (one
  /// recorded before warehouses existed) is reported under `warehouseId: null`
  /// rather than being attributed to a warehouse it never named.
  async byWarehouse(
    companyId: string,
    filters: { branchId?: string; itemIds?: string[] },
    warehouseIds?: string[],
  ) {
    const rows = await this.prisma.$queryRaw<
      Array<{
        warehouseId: string | null;
        itemId: string;
        quantity: unknown;
      }>
    >(Prisma.sql`
      SELECT "warehouseId", "itemId",
             SUM(CASE WHEN "direction" = 'IN' THEN "quantity" ELSE -"quantity" END) AS quantity
        FROM stock_movements
       WHERE "companyId" = ${companyId}::uuid
         AND (${filters.branchId ?? null}::uuid IS NULL OR "branchId" = ${filters.branchId ?? null}::uuid)
         AND (${filters.itemIds && filters.itemIds.length ? filters.itemIds : null}::uuid[] IS NULL
              OR "itemId" = ANY(${filters.itemIds && filters.itemIds.length ? filters.itemIds : null}::uuid[]))
         ${warehouseIds !== undefined ? Prisma.sql`AND "warehouseId" = ANY(${warehouseIds}::uuid[])` : Prisma.empty}
       GROUP BY "warehouseId", "itemId"
       ORDER BY "itemId", "warehouseId"
    `);

    // Named apart from the `warehouseIds` filter parameter above: one is what
    // the caller asked to narrow to, the other is what the ledger actually
    // returned, and they are different sets.
    const presentWarehouseIds = [
      ...new Set(rows.map((row) => row.warehouseId).filter((id): id is string => !!id)),
    ];
    const warehouses = presentWarehouseIds.length
      ? await this.prisma.warehouse.findMany({
          where: { id: { in: presentWarehouseIds }, companyId },
          select: { id: true, code: true, nameEn: true, nameAr: true },
        })
      : [];
    const nameOf = new Map(warehouses.map((warehouse) => [warehouse.id, warehouse]));

    const byItem = new Map<
      string,
      Array<{ warehouseId: string | null; code: string | null; nameEn: string | null; nameAr: string | null; quantity: string }>
    >();
    for (const row of rows) {
      const warehouse = row.warehouseId ? nameOf.get(row.warehouseId) : null;
      const entry = {
        warehouseId: row.warehouseId,
        code: warehouse?.code ?? null,
        nameEn: warehouse?.nameEn ?? null,
        nameAr: warehouse?.nameAr ?? null,
        quantity: new Prisma.Decimal(String(row.quantity ?? 0)).toFixed(MONEY_SCALE),
      };
      const list = byItem.get(row.itemId) ?? [];
      list.push(entry);
      byItem.set(row.itemId, list);
    }

    return [...byItem.entries()].map(([itemId, warehousesOfItem]) => ({
      itemId,
      warehouses: warehousesOfItem,
      total: warehousesOfItem
        .reduce((sum, entry) => sum.add(new Prisma.Decimal(entry.quantity)), new Prisma.Decimal(0))
        .toFixed(MONEY_SCALE),
    }));
  }

  async itemLedger(
    companyId: string,
    itemId: string,
    mayReadCost = true,
    warehouseIds?: string[],
    branchIds?: string[] | null,
    range: { from?: string; to?: string } = {},
  ) {
    // A real calendar day: 2026-02-31 matches the shape but is not a date.
    const dayOk = (v?: string) => {
      if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined;
      const parsed = new Date(`${v}T00:00:00.000Z`);
      return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === v ? v : undefined;
    };
    const from = dayOk(range.from);
    const to = dayOk(range.to);
    if ((range.from && !from) || (range.to && !to)) {
      throw new BadRequestException({ code: 'FIELD_BAD_DATE', message: 'from and to must be dates (YYYY-MM-DD)' });
    }
    if (from && to && from > to) {
      throw new BadRequestException({ code: 'FIELD_BAD_DATE', message: 'from must not be after to' });
    }
    const item = await this.prisma.item.findFirst({
      where: { id: itemId, companyId, deletedAt: null },
      select: { id: true, code: true, nameEn: true, nameAr: true, unit: true },
    });
    if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND', message: 'Item not found' });

    const movements = await this.prisma.stockMovement.findMany({
      where: {
        companyId,
        itemId,
        // An item carries no branch of its own, so an account bound to
        // branches must be shown only the movements inside them. `null` is a
        // company-wide account and adds no condition.
        ...(branchIds ? { branchId: { in: branchIds } } : {}),
        ...(warehouseIds !== undefined ? { warehouseId: { in: warehouseIds } } : {}),
        // Everything up to the end date is read so the running balance starts
        // from the true opening figure; the start date only trims what is shown.
        ...(to ? { movementDate: { lte: new Date(`${to}T23:59:59.999Z`) } } : {}),
      },
      orderBy: [{ movementDate: 'asc' }, { createdAt: 'asc' }],
      include: {
        branch: { select: { code: true } },
        warehouse: { select: { code: true, nameEn: true, nameAr: true } },
      },
    });

    let runningQty = new Prisma.Decimal(0);
    let runningValue = new Prisma.Decimal(0);

    const shown: typeof movements = [];
    let openingQty = new Prisma.Decimal(0);
    let openingValue = new Prisma.Decimal(0);
    for (const m of movements) {
      if (from && m.movementDate.toISOString().slice(0, 10) < from) {
        openingQty = openingQty.plus(m.direction === 'IN' ? m.quantity : m.quantity.negated());
        openingValue = openingValue.plus(m.direction === 'IN' ? m.totalCost : m.totalCost.negated());
      } else {
        shown.push(m);
      }
    }
    runningQty = openingQty;
    runningValue = openingValue;

    return {
      item,
      from: from ?? null,
      to: to ?? null,
      openingQuantity: openingQty.toFixed(MONEY_SCALE),
      openingValue: mayReadCost ? openingValue.toFixed(MONEY_SCALE) : null,
      movements: shown.map((m) => {
        const signedQty = m.direction === 'IN' ? m.quantity : m.quantity.negated();
        const signedValue = m.direction === 'IN' ? m.totalCost : m.totalCost.negated();
        runningQty = runningQty.plus(signedQty);
        runningValue = runningValue.plus(signedValue);

        return {
          id: m.id,
          // `date` is the key consumed by the stock-card screen; keep the
          // explicit name too for clients that use the API directly.
          date: m.movementDate.toISOString().slice(0, 10),
          movementDate: m.movementDate.toISOString().slice(0, 10),
          direction: m.direction.toLowerCase(),
          branchCode: m.branch.code,
          warehouseCode: m.warehouse?.code ?? null,
          warehouseNameEn: m.warehouse?.nameEn ?? null,
          warehouseNameAr: m.warehouse?.nameAr ?? null,
          quantity: m.quantity.toFixed(MONEY_SCALE),
          // Ledger money columns reveal unit cost: redact without cost.read.
          unitCost: mayReadCost ? m.unitCost.toFixed(MONEY_SCALE) : null,
          totalCost: mayReadCost ? m.totalCost.toFixed(MONEY_SCALE) : null,
          referenceType: m.referenceType,
          referenceNumber: m.referenceNumber,
          notes: m.notes,
          runningQuantity: runningQty.toFixed(MONEY_SCALE),
          runningValue: mayReadCost ? runningValue.toFixed(MONEY_SCALE) : null,
        };
      }),
    };
  }
}
