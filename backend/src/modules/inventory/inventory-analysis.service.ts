import { BadRequestException, Injectable } from '@nestjs/common';
import { companyToday, dayInZone } from '../../common/time/company-today';
import { Prisma } from '@prisma/client';

import { roleCodeSql } from '../accounting/account-map.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { WarehouseScope } from '../../common/warehouse/warehouse.service';

const MONEY_SCALE = 4;

export interface ReportFilter {
  from?: string;
  to?: string;
  warehouseId?: string;
  warehouseIds?: string[];
  branchId?: string;
  itemId?: string;
  categoryId?: string;
  days?: number;
  /// How many movements a card may show.
  limit?: number;
  /// Which page of a list report the caller wants, and how wide it is. A card
  /// ignores both: its rows are a running balance, and a page cut out of the
  /// middle would carry a closing figure that belongs to another page.
  page?: number;
  pageSize?: number;
}

/// The reports whose rows are one item's running balance rather than a list of
/// records. They are read whole, and they say so when they are cut.
const CARD_REPORTS = new Set(['item-card', 'item-movement']);

/// The widest page the server will send, so a caller cannot ask for the whole
/// table back and freeze the screen it was trying to protect.
const MAX_PAGE_SIZE = 500;

/// The reports a warehouse manager asks for, answered from the books.
///
/// Every one of them reads the same two sources - the movements and the
/// per-warehouse balance - so a figure on the item card and the same figure on
/// the valuation report are the same number, not two calculations that happen
/// to agree today.
/// The branch a user asked for, limited to the branches they may see. Asking for a branch outside
/// their reach returns nothing; it never widens to every branch they can see.
function branchWhere(requested: string | undefined, scope: string[] | null): { branchId?: string | { in: string[] } } {
  if (scope === null) return requested ? { branchId: requested } : {};
  if (requested) return scope.includes(requested) ? { branchId: requested } : { branchId: { in: [] } };
  return { branchId: { in: scope } };
}

@Injectable()
export class InventoryAnalysisService {
  constructor(private readonly prisma: PrismaService) {}

  /// The list the screen offers, with the filters each report understands.
  catalogue() {
    return {
      reports: [
        // A card is one item's running balance: it cannot answer without the
        // item, and the screen must ask for one before it calls.
        { slug: 'item-card', titleEn: 'Item card', titleAr: 'بطاقة الصنف', filters: ['itemId', 'warehouseId', 'from', 'to'], requires: ['itemId'] },
        { slug: 'item-movement', titleEn: 'Item movement', titleAr: 'حركة الصنف', filters: ['itemId', 'warehouseId', 'from', 'to'], requires: ['itemId'] },
        { slug: 'balance-by-warehouse', titleEn: 'Balance by warehouse', titleAr: 'الرصيد حسب المخزن', filters: ['warehouseId', 'itemId', 'categoryId'] },
        { slug: 'balance-by-branch', titleEn: 'Balance by branch', titleAr: 'الرصيد حسب الفرع', filters: ['branchId', 'itemId'] },
        { slug: 'valuation-by-warehouse', titleEn: 'Valuation by warehouse', titleAr: 'تقييم المخزون لكل مخزن', filters: ['warehouseId'] },
        { slug: 'below-minimum', titleEn: 'Below minimum', titleAr: 'تحت الحد الأدنى', filters: ['warehouseId'] },
        { slug: 'above-maximum', titleEn: 'Above maximum', titleAr: 'فوق الحد الأقصى', filters: ['warehouseId'] },
        { slug: 'slow-moving', titleEn: 'Slow moving', titleAr: 'بطيئة الحركة', filters: ['days', 'warehouseId'] },
        { slug: 'dead-stock', titleEn: 'Dead stock', titleAr: 'راكدة', filters: ['days', 'warehouseId'] },
        { slug: 'zero-stock', titleEn: 'Zero balance', titleAr: 'أصناف بصفر رصيد', filters: ['warehouseId'] },
        { slug: 'lots', titleEn: 'Lots', titleAr: 'تقرير الدفعات', filters: ['itemId', 'warehouseId', 'from', 'to'] },
        { slug: 'expiring', titleEn: 'Expiring soon', titleAr: 'قرب انتهاء الصلاحية', filters: ['days', 'warehouseId'] },
        { slug: 'expired', titleEn: 'Expired', titleAr: 'منتهي الصلاحية', filters: ['warehouseId'] },
        { slug: 'value-at-risk', titleEn: 'Value at risk', titleAr: 'القيمة المعرضة للخطر', filters: ['days', 'warehouseId'] },
        { slug: 'write-offs', titleEn: 'Write-offs and scrap', titleAr: 'الهالك والإعدام', filters: ['from', 'to', 'warehouseId'] },
        { slug: 'transfers', titleEn: 'Transfers', titleAr: 'التحويلات', filters: ['from', 'to', 'warehouseId'] },
        { slug: 'count-variances', titleEn: 'Count variances', titleAr: 'فروق الجرد', filters: ['from', 'to', 'warehouseId'] },
        { slug: 'cost-by-warehouse', titleEn: 'Warehouse cost report', titleAr: 'تقرير تكلفة المخزون', filters: ['warehouseId'] },
        { slug: 'reconciliation', titleEn: 'Stock against the ledger', titleAr: 'مطابقة المخزون مع الحسابات', filters: ['branchId'] },
        { slug: 'audit-trail', titleEn: 'Inventory audit trail', titleAr: 'سجل تدقيق المخزون', filters: ['from', 'to'] },
        { slug: 'data-quality', titleEn: 'Item data quality', titleAr: 'جودة بيانات الأصناف', filters: [] },
      ],
    };
  }

  /// Every list report answers one page at a time.
  ///
  /// The shop has thousands of items, and a report that sends all of them makes
  /// the screen build thousands of rows at once - seconds of frozen window for
  /// a table the person reads one screenful of. The figures above the table are
  /// computed over the whole report before the page is cut, so a total never
  /// means "the total of this page".
  async run(slug: string, companyId: string, filter: ReportFilter, scope: WarehouseScope = null) {
    const report = await this.dispatch(slug, companyId, filter, scope);
    return this.page(slug, report, filter);
  }

  /// The whole report, with no page cut. The CSV export needs every row the
  /// report can answer, and a caller that wants a page asks through run().
  async runAll(slug: string, companyId: string, filter: ReportFilter, scope: WarehouseScope = null) {
    return this.dispatch(slug, companyId, filter, scope);
  }

  private page(slug: string, report: unknown, filter: ReportFilter): unknown {
    const rows = (report as { rows?: unknown } | null)?.rows;
    if (CARD_REPORTS.has(slug) || !Array.isArray(rows)) return report;
    const requested = filter.pageSize;
    // No page asked for means the whole report, which is what the report's own
    // tests and the export read. The HTTP API always names a page.
    if (requested === undefined || !Number.isFinite(requested) || requested <= 0) return report;
    const pageSize = Math.min(Math.floor(requested), MAX_PAGE_SIZE);
    const page = filter.page !== undefined && Number.isFinite(filter.page) && filter.page > 0 ? Math.floor(filter.page) : 1;
    const total = rows.length;
    const start = (page - 1) * pageSize;
    return {
      ...(report as Record<string, unknown>),
      rows: rows.slice(start, start + pageSize),
      total,
      page,
      pageSize,
      hasMore: start + pageSize < total,
    };
  }

  private async dispatch(slug: string, companyId: string, filter: ReportFilter, scope: WarehouseScope) {
    switch (slug) {
      case 'item-card':
        return this.itemCard(companyId, filter, scope);
      case 'item-movement':
        return this.itemMovement(companyId, filter, scope);
      case 'balance-by-warehouse':
        return this.balanceByWarehouse(companyId, filter, scope);
      case 'balance-by-branch':
        return this.balanceByBranch(companyId, filter, scope);
      case 'valuation-by-warehouse':
        return this.valuationByWarehouse(companyId, filter, scope);
      case 'below-minimum':
        return this.thresholds(companyId, filter, scope, 'below');
      case 'above-maximum':
        return this.thresholds(companyId, filter, scope, 'above');
      case 'slow-moving':
        return this.idle(companyId, filter, scope, false);
      case 'dead-stock':
        return this.idle(companyId, filter, scope, true);
      case 'zero-stock':
        return this.zeroStock(companyId, filter, scope);
      case 'lots':
        return this.lots(companyId, filter, scope, null);
      case 'expiring':
        return this.lots(companyId, filter, scope, 'EXPIRING');
      case 'expired':
        return this.lots(companyId, filter, scope, 'EXPIRED');
      case 'value-at-risk':
        return this.lots(companyId, filter, scope, 'EXPIRING', true);
      case 'write-offs':
        return this.documents(companyId, filter, scope, 'WRITE_OFF');
      case 'transfers':
        return this.documents(companyId, filter, scope, 'TRANSFER');
      case 'count-variances':
        return this.documents(companyId, filter, scope, 'COUNT');
      case 'cost-by-warehouse':
        return this.costByWarehouse(companyId, filter, scope);
      case 'reconciliation':
        return this.reconciliation(companyId, filter, scope);
      case 'audit-trail':
        return this.auditTrail(companyId, filter);
      case 'data-quality':
        return this.dataQuality(companyId);
      default:
        throw new BadRequestException({ code: 'REPORT_UNKNOWN', message: `Unknown report: ${slug}` });
    }
  }

  /// What a person should fix in the catalogue before the shop trades on it,
  /// named rather than counted away:
  ///  - the same barcode on two different things: the till scans it and sells
  ///    whichever it finds first;
  ///  - an active item with no selling price: every margin and price report
  ///    reads zero for it;
  ///  - an active item with no category: it drops out of every report grouped
  ///    by category;
  ///  - a stock-tracked item with no known cost: its valuation comes from its
  ///    documents, and nothing says the cost is missing.
  /// Read-only. It decides nothing and changes nothing.
  private async dataQuality(companyId: string) {
    const items = await this.prisma.item.findMany({
      where: { companyId, deletedAt: null },
      select: {
        id: true, code: true, nameEn: true, nameAr: true, unit: true, barcode: true, salePrice: true,
        purchasePrice: true, isStockTracked: true, categoryId: true, isActive: true,
        units: { select: { unit: true, barcode: true } },
      },
      orderBy: { code: 'asc' },
    });

    type Entry = { itemId: string; code: string; nameAr: string; nameEn: string; unit: string };
    const seen = new Map<string, Entry[]>();
    const note = (raw: string | null | undefined, row: Entry) => {
      const barcode = (raw ?? '').trim();
      if (!barcode) return; // an empty barcode is not a duplicate, it is no barcode
      const list = seen.get(barcode) ?? [];
      if (!list.some((r) => r.itemId === row.itemId && r.unit === row.unit)) list.push(row);
      seen.set(barcode, list);
    };
    for (const item of items) {
      const row: Entry = { itemId: item.id, code: item.code, nameAr: item.nameAr, nameEn: item.nameEn, unit: item.unit };
      note(item.barcode, row);
      for (const unit of item.units) note(unit.barcode, { ...row, unit: unit.unit });
    }

    const duplicates = [...seen.entries()]
      .filter(([, rows]) => rows.length > 1)
      .map(([barcode, rows]) => ({ barcode, count: rows.length, items: rows.slice(0, 20) }));

    const active = items.filter((item) => item.isActive);
    const noSalePrice = active.filter((item) => item.salePrice.isZero());
    const noCategory = active.filter((item) => !item.categoryId);
    // No known cost is not the same as a cost of zero: a stock-tracked item
    // with no purchase price is valued from its documents, and a report that
    // shows nothing for it hides the gap until the valuation is read.
    const noCost = active.filter((item) => item.isStockTracked && (item.purchasePrice === null || item.purchasePrice.isZero()));

    const cut = <T>(list: T[]) => list.slice(0, 200);
    const duplicateBarcodes = cut(duplicates);
    const salePriceRows = cut(noSalePrice);
    const categoryRows = cut(noCategory);
    const costRows = cut(noCost);
    const brief = (item: (typeof items)[number]) => ({ itemId: item.id, code: item.code, nameAr: item.nameAr, nameEn: item.nameEn, unit: item.unit });
    const name = (item: { nameAr: string; nameEn: string }) => item.nameAr || item.nameEn;

    // One row per thing to fix, so the reports screen can list them as a table
    // and the CSV export carries the same rows the screen shows.
    const rows: Array<Record<string, unknown>> = [];
    for (const duplicate of duplicateBarcodes) {
      for (const entry of duplicate.items) {
        rows.push({ kind: 'duplicateBarcode', itemCode: entry.code, itemName: name(entry), unit: entry.unit, barcode: duplicate.barcode, copies: duplicate.count });
      }
    }
    for (const item of salePriceRows) rows.push({ kind: 'noSalePrice', itemCode: item.code, itemName: name(item), unit: item.unit });
    for (const item of categoryRows) rows.push({ kind: 'noCategory', itemCode: item.code, itemName: name(item), unit: item.unit });
    for (const item of costRows) rows.push({ kind: 'noCost', itemCode: item.code, itemName: name(item), unit: item.unit });

    const truncated =
      duplicates.length > 200 || noSalePrice.length > 200 || noCategory.length > 200 || noCost.length > 200;

    return {
      slug: 'data-quality',
      rows,
      totals: {
        duplicateBarcodes: duplicates.length,
        noSalePrice: noSalePrice.length,
        noCategory: noCategory.length,
        noCost: noCost.length,
      },
      duplicateBarcodes,
      noSalePrice: salePriceRows.map(brief),
      noCategory: categoryRows.map(brief),
      noCost: costRows.map(brief),
      truncated,
    };
  }

  // ────────────────────────────────────────────────────────────── readings

  private async itemCard(companyId: string, filter: ReportFilter, scope: WarehouseScope) {
    if (!filter.itemId) throw new BadRequestException({ code: 'ITEM_CARD_NEEDS_ITEM', message: 'The item card needs an item.' });
    const from = this.date(filter.from) ?? new Date('2000-01-01T00:00:00.000Z');
    // A card opened with no end date runs to the end of the company's own day:
    // the server's UTC day would already have closed the card on yesterday's
    // date for a company east of UTC, and would run it into tomorrow's
    // movements for a company west of it.
    const to = this.date(filter.to) ?? new Date(`${await companyToday(this.prisma as never, companyId)}T23:59:59.999Z`);
    const limit = Math.min(filter.limit ?? 1000, 5000);
    const fetched = await this.prisma.stockMovement.findMany({
      where: {
        companyId,
        itemId: filter.itemId,
        movementDate: { gte: from, lte: to },
        ...(filter.warehouseIds ? { warehouseId: { in: filter.warehouseIds } } : filter.warehouseId ? { warehouseId: filter.warehouseId } : {}),
        ...(scope !== null ? { branchId: { in: scope } } : {}),
      },
      orderBy: [{ movementDate: 'asc' }, { createdAt: 'asc' }],
      take: limit + 1,
      include: { warehouse: { select: { code: true } }, batch: { select: { batchNumber: true } } },
    });
    // One extra row tells us the card was cut. A cut card must say so: its last
    // running balance is the balance after the last SHOWN row, not the closing.
    const truncated = fetched.length > limit;
    const rows = truncated ? fetched.slice(0, limit) : fetched;

    // The opening balance is everything before the first day of the window,
    // so the running card starts where the period starts rather than at zero.
    const opening = await this.prisma.$queryRaw<
      Array<{ quantity: Prisma.Decimal; value: Prisma.Decimal }>
    >(Prisma.sql`
      SELECT COALESCE(SUM(CASE WHEN "direction" = 'IN' THEN "quantity" ELSE -"quantity" END), 0) AS "quantity",
             COALESCE(SUM(CASE WHEN "direction" = 'IN' THEN "totalCost" ELSE -"totalCost" END), 0) AS "value"
        FROM "stock_movements"
       WHERE "companyId" = ${companyId}::uuid
         AND "itemId" = ${filter.itemId}::uuid
         AND "movementDate" < ${from.toISOString().slice(0, 10)}::date
         ${filter.warehouseIds ? Prisma.sql`AND "warehouseId" = ANY(${filter.warehouseIds}::uuid[])` : filter.warehouseId ? Prisma.sql`AND "warehouseId" = ${filter.warehouseId}::uuid` : Prisma.empty}
         ${scope !== null ? Prisma.sql`AND "branchId" = ANY(${scope}::uuid[])` : Prisma.empty}
    `);
    let runningQuantity = new Prisma.Decimal(opening[0]?.quantity ?? 0);
    let runningValue = new Prisma.Decimal(opening[0]?.value ?? 0);

    const lines = rows.map((row) => {
      const signed = row.direction === 'IN' ? row.quantity : row.quantity.negated();
      const signedValue = row.direction === 'IN' ? row.totalCost : row.totalCost.negated();
      runningQuantity = runningQuantity.plus(signed);
      runningValue = runningValue.plus(signedValue);
      return {
        date: row.movementDate,
        reference: row.referenceNumber,
        type: row.referenceType,
        direction: row.direction,
        warehouse: row.warehouse?.code ?? null,
        batchNumber: row.batch?.batchNumber ?? null,
        quantityIn: row.direction === 'IN' ? row.quantity.toFixed(MONEY_SCALE) : null,
        quantityOut: row.direction === 'OUT' ? row.quantity.toFixed(MONEY_SCALE) : null,
        unitCost: row.unitCost.toFixed(MONEY_SCALE),
        // A cost the books did not know - the catalogue price standing in on a
        // zero balance - is marked so the card never reads as a valuation.
        costEstimated: row.costEstimated,
        value: signedValue.toFixed(MONEY_SCALE),
        balanceQuantity: runningQuantity.toFixed(MONEY_SCALE),
        balanceValue: runningValue.toFixed(MONEY_SCALE),
      };
    });

    return {
      slug: 'item-card',
      opening: {
        quantity: new Prisma.Decimal(opening[0]?.quantity ?? 0).toFixed(MONEY_SCALE),
        value: new Prisma.Decimal(opening[0]?.value ?? 0).toFixed(MONEY_SCALE),
      },
      closing: {
        quantity: runningQuantity.toFixed(MONEY_SCALE),
        value: runningValue.toFixed(MONEY_SCALE),
      },
      rows: lines,
      rowCount: lines.length,
      truncated,
      ...(truncated ? { truncatedNote: 'Only the first ' + limit + ' movements are shown. Narrow the date range or the warehouse to see the rest; the closing figure is the balance after the last movement shown.' } : {}),
    };
  }

  private async itemMovement(companyId: string, filter: ReportFilter, scope: WarehouseScope) {
    const fetched = await this.prisma.stockMovement.findMany({
      where: {
        companyId,
        ...(filter.itemId ? { itemId: filter.itemId } : {}),
        ...(filter.warehouseIds ? { warehouseId: { in: filter.warehouseIds } } : filter.warehouseId ? { warehouseId: filter.warehouseId } : {}),
        ...(scope !== null ? { branchId: { in: scope } } : {}),
        ...this.rangeWhere(filter, 'movementDate'),
      },
      orderBy: [{ movementDate: 'desc' }, { createdAt: 'desc' }],
      take: Math.min(filter.limit ?? 500, 2000) + 1,
      include: {
        item: { select: { code: true, nameEn: true, nameAr: true } },
        warehouse: { select: { code: true } },
      },
    });
    // One extra row tells us the list was cut, so the report can say so.
    const cap = Math.min(filter.limit ?? 500, 2000);
    const truncated = fetched.length > cap;
    const rows = truncated ? fetched.slice(0, cap) : fetched;
    return {
      slug: 'item-movement',
      truncated,
      ...(truncated ? { truncatedNote: 'Only the latest ' + cap + ' movements are shown. Narrow the date range, the item or the warehouse to see the rest. / تظهر آخر ' + cap + ' حركة فقط، ضيّق الفترة أو الصنف أو المخزن لعرض الباقي.' } : {}),
      rows: rows.map((row) => ({
        date: row.movementDate,
        itemCode: row.item.code,
        itemNameEn: row.item.nameEn,
        itemNameAr: row.item.nameAr,
        warehouse: row.warehouse?.code ?? null,
        direction: row.direction,
        quantity: row.quantity.toFixed(MONEY_SCALE),
        unitCost: row.unitCost.toFixed(MONEY_SCALE),
        costEstimated: row.costEstimated,
        value: row.totalCost.toFixed(MONEY_SCALE),
        reference: row.referenceNumber,
        type: row.referenceType,
      })),
      rowCount: rows.length,
    };
  }

  private async balanceByWarehouse(companyId: string, filter: ReportFilter, scope: WarehouseScope) {
    const rows = await this.prisma.warehouseStockBalance.findMany({
      where: {
        companyId,
        ...(filter.warehouseIds ? { warehouseId: { in: filter.warehouseIds } } : filter.warehouseId ? { warehouseId: filter.warehouseId } : {}),
        ...(filter.itemId ? { itemId: filter.itemId } : {}),
        ...(filter.categoryId ? { item: { categoryId: filter.categoryId } } : {}),
        ...(scope !== null ? { branchId: { in: scope } } : {}),
        quantity: { not: 0 },
      },
      orderBy: [{ warehouseId: 'asc' }, { itemId: 'asc' }],
      take: 5001,
      include: {
        item: { select: { code: true, nameEn: true, nameAr: true, unit: true } },
        warehouse: { select: { code: true, nameEn: true, nameAr: true } },
      },
    });
    const cut = rows.length > 5000;
    if (cut) rows.pop();
    return {
      truncated: cut,
      ...(cut
        ? {
            truncatedNote:
              'التقرير مقتطع عند 5000 صف. ضيّق الفلتر لترى كل الصفوف. / The report is cut at 5000 rows. Narrow the filter to see every row.',
          }
        : {}),
      slug: 'balance-by-warehouse',
      rows: rows.map((row) => ({
        warehouseCode: row.warehouse.code,
        warehouseNameEn: row.warehouse.nameEn,
        warehouseNameAr: row.warehouse.nameAr,
        itemCode: row.item.code,
        itemNameEn: row.item.nameEn,
        itemNameAr: row.item.nameAr,
        unit: row.item.unit,
        quantity: row.quantity.toFixed(MONEY_SCALE),
        averageCost: row.quantity.isZero()
          ? '0.0000'
          : row.value.div(row.quantity).toFixed(MONEY_SCALE),
        value: row.value.toFixed(MONEY_SCALE),
      })),
      totals: { value: this.sum(rows.map((row) => row.value)).toFixed(MONEY_SCALE) },
      rowCount: rows.length,
    };
  }

  private async balanceByBranch(companyId: string, filter: ReportFilter, scope: WarehouseScope) {
    if (filter.warehouseIds || filter.warehouseId) {
      const warehouses = filter.warehouseIds ?? [filter.warehouseId!];
      const balances = await this.prisma.warehouseStockBalance.findMany({
        where: {
          companyId,
          warehouseId: { in: warehouses },
          ...branchWhere(filter.branchId, scope),
          ...(filter.itemId ? { itemId: filter.itemId } : {}),
          quantity: { not: 0 },
        },
        include: {
          item: { select: { code: true, nameEn: true, nameAr: true, unit: true } },
          branch: { select: { code: true, nameEn: true } },
        },
      });
      const byKey = new Map<string, { branchCode: string; branchNameEn: string; item: typeof balances[number]['item']; quantity: Prisma.Decimal; value: Prisma.Decimal }>();
      for (const row of balances) {
        const key = `${row.branchId}:${row.itemId}`;
        const current = byKey.get(key) ?? {
          branchCode: row.branch.code, branchNameEn: row.branch.nameEn, item: row.item,
          quantity: new Prisma.Decimal(0), value: new Prisma.Decimal(0),
        };
        current.quantity = current.quantity.plus(row.quantity);
        current.value = current.value.plus(row.value);
        byKey.set(key, current);
      }
      const rows = [...byKey.values()].map((row) => ({
        branchCode: row.branchCode, branchNameEn: row.branchNameEn,
        itemCode: row.item.code, itemNameEn: row.item.nameEn, itemNameAr: row.item.nameAr,
        quantity: row.quantity.toFixed(MONEY_SCALE), value: row.value.toFixed(MONEY_SCALE),
      }));
      return { slug: 'balance-by-branch', rows, totals: { value: this.sum(rows.map((row) => new Prisma.Decimal(row.value))).toFixed(MONEY_SCALE) }, rowCount: rows.length };
    }
    const rows = await this.prisma.stockBalance.findMany({
      where: {
        companyId,
        ...branchWhere(filter.branchId, scope),
        ...(filter.itemId ? { itemId: filter.itemId } : {}),
        quantity: { not: 0 },
      },
      take: 5001,
      include: {
        item: { select: { code: true, nameEn: true, nameAr: true, unit: true } },
        branch: { select: { code: true, nameEn: true } },
      },
    });
    const cut = rows.length > 5000;
    if (cut) rows.pop();
    return {
      truncated: cut,
      ...(cut
        ? {
            truncatedNote:
              'التقرير مقتطع عند 5000 صف. ضيّق الفلتر لترى كل الصفوف. / The report is cut at 5000 rows. Narrow the filter to see every row.',
          }
        : {}),
      slug: 'balance-by-branch',
      rows: rows.map((row) => ({
        branchCode: row.branch.code, branchNameEn: row.branch.nameEn,
        itemCode: row.item.code, itemNameEn: row.item.nameEn, itemNameAr: row.item.nameAr,
        quantity: row.quantity.toFixed(MONEY_SCALE), value: row.value.toFixed(MONEY_SCALE),
      })),
      totals: { value: this.sum(rows.map((row) => row.value)).toFixed(MONEY_SCALE) },
      rowCount: rows.length,
    };
  }

  /// The report the whole per-warehouse cost book exists to make possible.
  private async valuationByWarehouse(companyId: string, filter: ReportFilter, scope: WarehouseScope) {
    const rows = await this.prisma.$queryRaw<
      Array<{
        warehouseId: string;
        warehouseCode: string;
        warehouseNameEn: string;
        warehouseNameAr: string;
        lines: bigint;
        quantity: Prisma.Decimal;
        value: Prisma.Decimal;
      }>
    >(Prisma.sql`
      SELECT w."id" AS "warehouseId", w."code" AS "warehouseCode",
             w."nameEn" AS "warehouseNameEn", w."nameAr" AS "warehouseNameAr",
             COUNT(*) AS "lines",
             SUM(b."quantity") AS "quantity",
             SUM(b."value") AS "value"
        FROM "warehouse_stock_balances" b
        JOIN "warehouses" w ON w."id" = b."warehouseId"
       WHERE b."companyId" = ${companyId}::uuid
         AND w."deletedAt" IS NULL
         ${filter.warehouseIds ? Prisma.sql`AND b."warehouseId" = ANY(${filter.warehouseIds}::uuid[])` : filter.warehouseId ? Prisma.sql`AND b."warehouseId" = ${filter.warehouseId}::uuid` : Prisma.empty}
         ${scope !== null ? Prisma.sql`AND b."branchId" = ANY(${scope}::uuid[])` : Prisma.empty}
       GROUP BY w."id", w."code", w."nameEn", w."nameAr"
       ORDER BY w."code"
    `);
    return {
      slug: 'valuation-by-warehouse',
      // The id stays out of the row: a uuid is not a column a person reads,
      // and it would be the one column with no name in the shop's language.
      rows: rows.map((row) => ({
        warehouseCode: row.warehouseCode,
        warehouseNameEn: row.warehouseNameEn,
        warehouseNameAr: row.warehouseNameAr,
        itemCount: Number(row.lines),
        quantity: new Prisma.Decimal(row.quantity).toFixed(MONEY_SCALE),
        value: new Prisma.Decimal(row.value).toFixed(MONEY_SCALE),
      })),
      totals: {
        value: this.sum(rows.map((row) => new Prisma.Decimal(row.value))).toFixed(MONEY_SCALE),
      },
      rowCount: rows.length,
    };
  }

  private async thresholds(
    companyId: string,
    filter: ReportFilter,
    scope: WarehouseScope,
    side: 'below' | 'above',
  ) {
    const settings = await this.prisma.itemWarehouseSetting.findMany({
      where: {
        companyId,
        ...(filter.warehouseIds ? { warehouseId: { in: filter.warehouseIds } } : filter.warehouseId ? { warehouseId: filter.warehouseId } : {}),
        ...(scope !== null ? { warehouse: { branchId: { in: scope } } } : {}),
        OR: [{ minQuantity: { gt: 0 } }, { maxQuantity: { gt: 0 } }],
      },
      take: 5001,
      include: {
        item: { select: { code: true, nameEn: true, nameAr: true, unit: true } },
        warehouse: { select: { code: true } },
      },
    });
    const cut = settings.length > 5000;
    if (cut) settings.pop();
    const balances = await this.prisma.warehouseStockBalance.findMany({
      where: { companyId, warehouseId: { in: [...new Set(settings.map((row) => row.warehouseId))] } },
      select: { warehouseId: true, itemId: true, quantity: true },
    });
    const at = new Map(
      balances.map((row) => [`${row.warehouseId}:${row.itemId}`, new Prisma.Decimal(row.quantity)]),
    );
    // Quantity in lots that cannot be sold or issued (quarantine, written off, closed, expired) is still in the
    // balance table but is not available, exactly as the reorder report already treats it.
    const unusable = new Map<string, Prisma.Decimal>();
    const db = this.prisma as unknown as { $queryRaw?: unknown };
    if (typeof db.$queryRaw === 'function' && settings.length > 0) {
      const held = await this.prisma.$queryRaw<Array<{ warehouseId: string; itemId: string; quantity: Prisma.Decimal }>>(Prisma.sql`
        SELECT b."warehouseId", b."itemId", SUM(b."remainingQuantity") AS quantity
          FROM "item_batches" b
         WHERE b."companyId" = ${companyId}::uuid
           AND b."remainingQuantity" > 0
           AND (b."status" IN ('QUARANTINE', 'WRITTEN_OFF', 'CLOSED', 'EXPIRED')
                OR (b."expiryDate" IS NOT NULL AND b."expiryDate" < (now() AT TIME ZONE 'Africa/Cairo')::date))
           AND b."warehouseId" IN (${Prisma.join([...new Set(settings.map((row) => row.warehouseId))].map((id) => Prisma.sql`${id}::uuid`))})
         GROUP BY b."warehouseId", b."itemId"
      `);
      for (const row of held ?? []) {
        if (row?.warehouseId && row.itemId && row.quantity !== undefined) unusable.set(`${row.warehouseId}:${row.itemId}`, new Prisma.Decimal(row.quantity));
      }
    }
    type Row = { setting: (typeof settings)[number]; onHand: Prisma.Decimal };
    const rows = settings
      .map<Row>((setting) => {
        const key = `${setting.warehouseId}:${setting.itemId}`;
        const onHand = Prisma.Decimal.max(
          (at.get(key) ?? new Prisma.Decimal(0)).minus(unusable.get(key) ?? new Prisma.Decimal(0)),
          new Prisma.Decimal(0),
        );
        return { setting, onHand };
      })
      .filter(({ setting, onHand }: Row) =>
        side === 'below'
          ? setting.minQuantity.greaterThan(0) && onHand.lessThanOrEqualTo(setting.minQuantity)
          : setting.maxQuantity.greaterThan(0) && onHand.greaterThan(setting.maxQuantity),
      )
      .map(({ setting, onHand }) => ({
        warehouseCode: setting.warehouse.code,
        itemCode: setting.item.code,
        itemNameEn: setting.item.nameEn,
        itemNameAr: setting.item.nameAr,
        unit: setting.item.unit,
        onHand: onHand.toFixed(MONEY_SCALE),
        minimum: setting.minQuantity.toFixed(MONEY_SCALE),
        reorder: setting.reorderQuantity.toFixed(MONEY_SCALE),
        maximum: setting.maxQuantity.toFixed(MONEY_SCALE),
        shortage: side === 'below'
          // Never negative: with no reorder level set the minimum is the target, and a surplus is no shortage.
          ? Prisma.Decimal.max(
              (setting.reorderQuantity.greaterThan(0) ? setting.reorderQuantity : setting.minQuantity).minus(onHand),
              new Prisma.Decimal(0),
            ).toFixed(MONEY_SCALE)
          : '0.0000',
      }));
    return {
      slug: side === 'below' ? 'below-minimum' : 'above-maximum',
      rows,
      rowCount: rows.length,
      truncated: cut,
      ...(cut
        ? {
            truncatedNote:
              'التقرير مقتطع عند 5000 صف. ضيّق المخازن لترى كل الأصناف. / The report is cut at 5000 rows. Narrow the warehouses to see every item.',
          }
        : {}),
    };
  }

  /// Stock that has not moved for `days`. Slow moving means nothing left the
  /// shelf in the window (issues only - the same definition the printable
  /// slow-moving report uses, so the two reports with the same name agree);
  /// dead stock means nothing moved at all, not even a receipt.
  private async idle(
    companyId: string,
    filter: ReportFilter,
    scope: WarehouseScope,
    dead: boolean,
  ) {
    const days = Math.max(filter.days ?? (dead ? 180 : 90), 1);
    const cutoff = new Date(Date.now() - days * 86_400_000);
    const rows = await this.prisma.$queryRaw<
      Array<{
        warehouseCode: string;
        itemCode: string;
        nameEn: string;
        nameAr: string;
        quantity: Prisma.Decimal;
        value: Prisma.Decimal;
        lastMovement: Date | null;
      }>
    >(Prisma.sql`
      SELECT w."code" AS "warehouseCode", i."code" AS "itemCode",
             i."nameEn", i."nameAr", b."quantity", b."value",
             (SELECT MAX(m."movementDate") FROM "stock_movements" m
               WHERE m."companyId" = b."companyId"
                 AND m."warehouseId" = b."warehouseId"
                 AND m."itemId" = b."itemId"
                 ${dead ? Prisma.empty : Prisma.sql`AND m."direction" = 'OUT'`}) AS "lastMovement"
        FROM "warehouse_stock_balances" b
        JOIN "warehouses" w ON w."id" = b."warehouseId"
        JOIN "items" i ON i."id" = b."itemId"
       WHERE b."companyId" = ${companyId}::uuid
         AND b."quantity" > 0
         ${filter.warehouseIds ? Prisma.sql`AND b."warehouseId" = ANY(${filter.warehouseIds}::uuid[])` : filter.warehouseId ? Prisma.sql`AND b."warehouseId" = ${filter.warehouseId}::uuid` : Prisma.empty}
         ${scope !== null ? Prisma.sql`AND b."branchId" = ANY(${scope}::uuid[])` : Prisma.empty}
         AND NOT EXISTS (
           SELECT 1 FROM "stock_movements" m2
            WHERE m2."companyId" = b."companyId"
              AND m2."warehouseId" = b."warehouseId"
              AND m2."itemId" = b."itemId"
              AND m2."movementDate" >= ${cutoff.toISOString().slice(0, 10)}::date
              ${dead ? Prisma.empty : Prisma.sql`AND m2."direction" = 'OUT'`}
         )
       ORDER BY b."value" DESC
       LIMIT 2001
    `);
    // The 2000th row tells whether a 2001st exists: a cut report must say so,
    // because its totals only cover what is shown.
    const cut = rows.length > 2000;
    if (cut) rows.pop();
    return {
      slug: dead ? 'dead-stock' : 'slow-moving',
      truncated: cut,
      ...(cut
        ? {
            truncatedNote:
              'التقرير مقتطع عند 2000 صف. ضيّق المخازن أو المدة لترى كل الأصناف. / The report is cut at 2000 rows. Narrow the warehouses or the period to see every item.',
          }
        : {}),
      filters: { days, since: cutoff.toISOString().slice(0, 10) },
      rows: rows.map((row) => ({
        warehouseCode: row.warehouseCode,
        itemCode: row.itemCode,
        itemNameEn: row.nameEn,
        itemNameAr: row.nameAr,
        quantity: new Prisma.Decimal(row.quantity).toFixed(MONEY_SCALE),
        value: new Prisma.Decimal(row.value).toFixed(MONEY_SCALE),
        lastMovement: row.lastMovement,
      })),
      totals: {
        value: this.sum(rows.map((row) => new Prisma.Decimal(row.value))).toFixed(MONEY_SCALE),
      },
      rowCount: rows.length,
    };
  }

  private async zeroStock(companyId: string, filter: ReportFilter, scope: WarehouseScope) {
    if (filter.warehouseIds || filter.warehouseId) {
      const warehouseIds = filter.warehouseIds ?? [filter.warehouseId!];
      const [items, warehouses, balances] = await Promise.all([
        this.prisma.item.findMany({ where: { companyId, deletedAt: null, isActive: true, isStockTracked: true }, take: 5001, select: { id: true, code: true, nameEn: true, nameAr: true, unit: true } }),
        this.prisma.warehouse.findMany({ where: { companyId, id: { in: warehouseIds }, deletedAt: null, ...(scope !== null ? { branchId: { in: scope } } : {}) }, select: { id: true, code: true } }),
        this.prisma.warehouseStockBalance.findMany({ where: { companyId, warehouseId: { in: warehouseIds }, quantity: { not: 0 }, ...(scope !== null ? { branchId: { in: scope } } : {}) }, select: { warehouseId: true, itemId: true } }),
      ]);
      const catalogueCut = items.length > 5000;
      if (catalogueCut) items.pop();
      const held = new Set(balances.map((row) => `${row.warehouseId}:${row.itemId}`));
      const rows = warehouses.flatMap((warehouse) => items.filter((item) => !held.has(`${warehouse.id}:${item.id}`)).map((item) => ({ warehouseCode: warehouse.code, itemCode: item.code, itemNameEn: item.nameEn, itemNameAr: item.nameAr, unit: item.unit })));
      return {
        slug: 'zero-stock',
        rows,
        rowCount: rows.length,
        truncated: catalogueCut,
        ...(catalogueCut
          ? {
              truncatedNote:
                'كتالوج الأصناف أكبر من 5000 صنف فالقائمة ناقصة. صدّر لكل مخزن على حدة. / The item catalogue is over 5000, so the list is incomplete. Export one warehouse at a time.',
            }
          : {}),
      };
    }
    const items = await this.prisma.item.findMany({
      where: {
        companyId,
        deletedAt: null,
        isActive: true,
        isStockTracked: true,
        ...(scope !== null ? {} : {}),
      },
      take: 5001,
      select: { id: true, code: true, nameEn: true, nameAr: true, unit: true },
    });
    const cut = items.length > 5000;
    if (cut) items.pop();
    const rows = await this.prisma.stockBalance.findMany({
      where: { companyId, quantity: { not: 0 }, ...(scope !== null ? { branchId: { in: scope } } : {}) },
      select: { itemId: true },
    });
    const held = new Set(rows.map((row) => row.itemId));
    const empty = items.filter((item) => !held.has(item.id));
    return {
      slug: 'zero-stock',
      rows: empty.map((item) => ({
        itemCode: item.code,
        itemNameEn: item.nameEn,
        itemNameAr: item.nameAr,
        unit: item.unit,
      })),
      rowCount: empty.length,
      truncated: cut,
      ...(cut
        ? {
            truncatedNote:
              'كتالوج الأصناف أكبر من 5000 صنف فالقائمة ناقصة. صدّر لكل فرع على حدة. / The item catalogue is over 5000, so the list is incomplete. Export one branch at a time.',
          }
        : {}),
    };
  }

  private async lots(
    companyId: string,
    filter: ReportFilter,
    scope: WarehouseScope,
    mode: 'EXPIRING' | 'EXPIRED' | null,
    valueOnly = false,
  ) {
    const days = Math.max(filter.days ?? 90, 1);
    const today = new Date(`${await companyToday(this.prisma as never, companyId).catch(() => dayInZone(null))}T00:00:00.000Z`);
    const horizon = new Date(today.getTime() + days * 86_400_000);
    const lots = await this.prisma.itemBatch.findMany({
      where: {
        companyId,
        deletedAt: null,
        ...(filter.itemId ? { itemId: filter.itemId } : {}),
        ...(filter.warehouseIds ? { warehouseId: { in: filter.warehouseIds } } : filter.warehouseId ? { warehouseId: filter.warehouseId } : {}),
        ...(scope !== null ? { warehouse: { branchId: { in: scope } } } : {}),
        remainingQuantity: { gt: 0 },
        ...(mode === 'EXPIRED'
          ? { expiryDate: { lt: today } }
          : mode === 'EXPIRING'
            ? { expiryDate: { gte: today, lte: horizon } }
            : {}),
      },
      take: 5001,
      orderBy: { expiryDate: 'asc' },
      include: {
        item: { select: { code: true, nameEn: true, nameAr: true } },
        warehouse: { select: { code: true } },
      },
    });
    const cut = lots.length > 5000;
    if (cut) lots.pop();
    const rows = lots.map((lot) => {
      const value = lot.remainingQuantity.mul(lot.unitCost);
      const daysLeft = lot.expiryDate
        ? Math.floor((lot.expiryDate.getTime() - today.getTime()) / 86_400_000)
        : null;
      return {
        batchNumber: lot.batchNumber,
        itemCode: lot.item.code,
        itemNameEn: lot.item.nameEn,
        itemNameAr: lot.item.nameAr,
        warehouseCode: lot.warehouse.code,
        productionDate: lot.productionDate,
        expiryDate: lot.expiryDate,
        daysLeft,
        remainingQuantity: lot.remainingQuantity.toFixed(MONEY_SCALE),
        unitCost: lot.unitCost.toFixed(MONEY_SCALE),
        value: value.toFixed(MONEY_SCALE),
        status: lot.status,
      };
    });
    if (valueOnly) {
      const total = this.sum(lots.map((lot) => lot.remainingQuantity.mul(lot.unitCost)));
      return {
        slug: 'value-at-risk',
        filters: { days, horizon: horizon.toISOString().slice(0, 10) },
        rows,
        totals: { value: total.toFixed(MONEY_SCALE), lots: rows.length },
        rowCount: rows.length,
      truncated: cut,
      ...(cut
        ? {
            truncatedNote:
              'التقرير مقتطع عند 5000 صف. ضيّق الفلتر أو المدة لترى كل الدفعات. / The report is cut at 5000 rows. Narrow the filter or the period to see every lot.',
          }
        : {}),
      };
    }
    return {
      slug: mode === 'EXPIRED' ? 'expired' : mode === 'EXPIRING' ? 'expiring' : 'lots',
      truncated: cut,
      ...(cut
        ? {
            truncatedNote:
              'التقرير مقتطع عند 5000 صف. ضيّق الفلتر أو المدة لترى كل الدفعات. / The report is cut at 5000 rows. Narrow the filter or the period to see every lot.',
          }
        : {}),
      rows,
      totals: {
        value: this.sum(lots.map((lot) => lot.remainingQuantity.mul(lot.unitCost))).toFixed(
          MONEY_SCALE,
        ),
      },
      rowCount: rows.length,
    };
  }

  private async documents(
    companyId: string,
    filter: ReportFilter,
    scope: WarehouseScope,
    kind: 'WRITE_OFF' | 'TRANSFER' | 'COUNT',
  ) {
    const documents = await this.prisma.stockDocument.findMany({
      where: {
        companyId,
        // Count sessions post their variance as an ADJUSTMENT document linked to the session
        // (stockTakeSessionId); nothing writes kind COUNT, so reading COUNT showed an empty report.
        ...(kind === 'COUNT'
          ? { OR: [{ kind: 'COUNT' as never }, { kind: 'ADJUSTMENT' as never, stockTakeSessionId: { not: null } }] }
          : { kind: kind as never }),
        deletedAt: null,
        ...(scope !== null ? { branchId: { in: scope } } : {}),
        ...(filter.warehouseIds ? {
          ...(kind === 'TRANSFER'
            ? { fromWarehouseId: { in: filter.warehouseIds }, toWarehouseId: { in: filter.warehouseIds } }
            : kind === 'COUNT'
              ? { toWarehouseId: { in: filter.warehouseIds } }
              : { OR: [{ fromWarehouseId: { in: filter.warehouseIds } }, { toWarehouseId: { in: filter.warehouseIds } }] }),
        } : filter.warehouseId ? {
          ...(kind === 'TRANSFER'
            ? { fromWarehouseId: filter.warehouseId, toWarehouseId: filter.warehouseId }
            : kind === 'COUNT' ? { toWarehouseId: filter.warehouseId } : { OR: [{ fromWarehouseId: filter.warehouseId }, { toWarehouseId: filter.warehouseId }] }),
        } : {}),
        ...this.rangeWhere(filter, 'documentDate'),
      },
      orderBy: { documentDate: 'desc' },
      take: 2001,
      include: {
        lines: {
          include: {
            item: { select: { code: true, nameEn: true } },
            batch: { select: { batchNumber: true, expiryDate: true } },
          },
        },
        fromWarehouse: { select: { code: true } },
        toWarehouse: { select: { code: true } },
      },
    });
    const cut = documents.length > 2000;
    if (cut) documents.pop();
    return {
      truncated: cut,
      ...(cut
        ? {
            truncatedNote:
              'التقرير مقتطع عند 2000 مستند. ضيّق الفترة أو المخازن لترى كل المستندات. / The report is cut at 2000 documents. Narrow the period or the warehouses to see every document.',
          }
        : {}),
      slug: kind === 'WRITE_OFF' ? 'write-offs' : kind === 'TRANSFER' ? 'transfers' : 'count-variances',
      rows: documents.map((document) => ({
        documentNumber: document.documentNumber,
        documentDate: document.documentDate,
        status: document.status,
        reason: document.reason,
        // A write-off keeps its warehouse in toWarehouse; show it as the source.
        fromWarehouse: document.fromWarehouse?.code ?? (kind === 'WRITE_OFF' ? document.toWarehouse?.code ?? null : null),
        toWarehouse: document.toWarehouse?.code ?? null,
        approvedBy: document.approvedBy,
        approvedAt: document.approvedAt,
        journalEntryId: document.journalEntryId,
        lines: document.lines.map((line) => ({
          itemCode: line.item.code,
          itemNameEn: line.item.nameEn,
          quantity: line.quantity.toFixed(MONEY_SCALE),
          unitCost: line.unitCost.toFixed(MONEY_SCALE),
          totalCost: line.totalCost.toFixed(MONEY_SCALE),
          batchNumber: line.batch?.batchNumber ?? null,
          countedQuantity: line.countedQuantity?.toFixed(MONEY_SCALE) ?? null,
        })),
        value: this.sum(document.lines.map((line) => line.totalCost)).toFixed(MONEY_SCALE),
      })),
      rowCount: documents.length,
    };
  }

  /// The average each shelf actually carries, with the value behind it.
  private async costByWarehouse(companyId: string, filter: ReportFilter, scope: WarehouseScope) {
    const rows = await this.prisma.warehouseStockBalance.findMany({
      where: {
        companyId,
        ...(filter.warehouseIds ? { warehouseId: { in: filter.warehouseIds } } : filter.warehouseId ? { warehouseId: filter.warehouseId } : {}),
        ...(scope !== null ? { branchId: { in: scope } } : {}),
        quantity: { not: 0 },
      },
      take: 5000,
      include: {
        item: { select: { code: true, nameEn: true, nameAr: true, unit: true } },
        warehouse: { select: { code: true } },
      },
    });
    return {
      slug: 'cost-by-warehouse',
      rows: rows.map((row) => ({
        warehouseCode: row.warehouse.code,
        itemCode: row.item.code,
        itemNameEn: row.item.nameEn,
        itemNameAr: row.item.nameAr,
        unit: row.item.unit,
        quantity: row.quantity.toFixed(MONEY_SCALE),
        averageCost: row.value.div(row.quantity).toFixed(MONEY_SCALE),
        value: row.value.toFixed(MONEY_SCALE),
      })),
      totals: { value: this.sum(rows.map((row) => row.value)).toFixed(MONEY_SCALE) },
      rowCount: rows.length,
    };
  }

  /// Stock value against the inventory account in the general ledger.
  ///
  /// The point is not that the two totals are equal - VAT, landed cost and a
  /// period cut can make them differ by design - but that the difference is a
  /// number somebody can explain, branch by branch, instead of a surprise at
  /// year end.
  async reconciliation(companyId: string, filter: ReportFilter, scope: WarehouseScope) {
    const rows = await this.prisma.$queryRaw<
      Array<{ branchId: string; code: string; nameEn: string; nameAr: string; stock: Prisma.Decimal }>
    >(Prisma.sql`
      SELECT br."id" AS "branchId", br."code", br."nameEn", br."nameAr",
             COALESCE(SUM(b."value"), 0) AS "stock"
        FROM "branches" br
        LEFT JOIN "stock_balances" b
          ON b."branchId" = br."id" AND b."companyId" = br."companyId"
       WHERE br."companyId" = ${companyId}::uuid
         AND br."deletedAt" IS NULL
         ${filter.branchId ? Prisma.sql`AND br."id" = ${filter.branchId}::uuid` : Prisma.empty}
         ${scope !== null ? Prisma.sql`AND br."id" = ANY(${scope}::uuid[])` : Prisma.empty}
       GROUP BY br."id", br."code", br."nameEn", br."nameAr"
       ORDER BY br."code"
    `);

    const ledger = await this.prisma.$queryRaw<
      Array<{ branchId: string; balance: Prisma.Decimal }>
    >(Prisma.sql`
      -- A journal line carries an account, not a branch: the branch lives on
      -- the entry it belongs to. Reading it from the line made this report the
      -- only one of the twenty that could not answer at all.
      SELECT je."branchId",
             COALESCE(SUM(jl."debit" - jl."credit"), 0) AS "balance"
        FROM "journal_lines" jl
        JOIN "journal_entries" je ON je."id" = jl."journalEntryId"
        JOIN "accounts" a ON a."id" = jl."accountId"
       WHERE je."companyId" = ${companyId}::uuid
         AND je."status" IN ('POSTED', 'REVERSED')
         AND a."code" = ${roleCodeSql('inventory', companyId)}
       GROUP BY je."branchId"
    `);
    const byBranch = new Map(ledger.map((row) => [row.branchId, new Prisma.Decimal(row.balance)]));

    const lines = rows.map((row) => {
      const stock = new Prisma.Decimal(row.stock);
      const book = byBranch.get(row.branchId) ?? new Prisma.Decimal(0);
      return {
        // The id stays out of the row: a uuid is not a column a person reads.
        branchCode: row.code,
        branchNameEn: row.nameEn,
        branchNameAr: row.nameAr,
        stockValue: stock.toFixed(MONEY_SCALE),
        ledgerValue: book.toFixed(MONEY_SCALE),
        difference: stock.minus(book).toFixed(MONEY_SCALE),
        matched: stock.minus(book).abs().lessThan(new Prisma.Decimal('0.01')),
      };
    });
    return {
      slug: 'reconciliation',
      rows: lines,
      totals: {
        stockValue: this.sum(lines.map((line) => new Prisma.Decimal(line.stockValue))).toFixed(MONEY_SCALE),
        ledgerValue: this.sum(lines.map((line) => new Prisma.Decimal(line.ledgerValue))).toFixed(MONEY_SCALE),
      },
      rowCount: lines.length,
    };
  }

  private async auditTrail(companyId: string, filter: ReportFilter) {
    const logs = await this.prisma.auditLog.findMany({
      where: {
        companyId,
        entity: {
          in: [
            'stock_documents',
            'item_batches',
            'stock_take_sessions',
            'user_warehouse_access',
            'items',
          ],
        },
        ...this.rangeWhere(filter, 'createdAt'),
      },
      orderBy: { createdAt: 'desc' },
      take: Math.min(filter.limit ?? 500, 2000),
      include: { user: { select: { username: true } } },
    });
    return {
      slug: 'audit-trail',
      rows: logs.map((log) => ({
        at: log.createdAt,
        user: log.user?.username ?? null,
        action: log.action,
        entity: log.entity,
        entityId: log.entityId,
        details: log.afterJson ?? null,
      })),
      rowCount: logs.length,
    };
  }

  // ─────────────────────────────────────────────────────────────── helpers

  /// The date a report is about is the business date of the row, not the day
  /// it was typed in: a movement entered late still belongs to its own day.
  private rangeWhere(filter: ReportFilter, field: 'createdAt' | 'movementDate' | 'documentDate') {
    const from = this.date(filter.from);
    const to = this.date(filter.to);
    const range: { gte?: Date; lte?: Date } = {};
    // A timestamp column (the audit log) is cut at the company's local midnight,
    // not UTC midnight, or a record made after midnight in Cairo falls on the wrong day.
    if (field === 'createdAt') {
      if (from) range.gte = new Date(from.getTime() - cairoOffsetMs(from));
      if (to) {
        const nextDay = new Date(to.getTime() + 24 * 3600 * 1000);
        range.lte = new Date(nextDay.getTime() - cairoOffsetMs(nextDay) - 1);
      }
      return Object.keys(range).length > 0 ? { [field]: range } : {};
    }
    if (from) range.gte = from;
    if (to) {
      const end = new Date(to);
      end.setUTCHours(23, 59, 59, 999);
      range.lte = end;
    }
    return Object.keys(range).length > 0 ? { [field]: range } : {};
  }

  private date(value?: string): Date | null {
    if (!value) return null;
    const parsed = new Date(`${String(value).slice(0, 10)}T00:00:00.000Z`);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  private sum(values: Prisma.Decimal[]): Prisma.Decimal {
    return values.reduce((total, value) => total.plus(value), new Prisma.Decimal(0));
  }
}

/// Offset of Africa/Cairo from UTC at the given instant, in milliseconds (2h
/// in winter, 3h while Egypt observes summer time).
function cairoOffsetMs(at: Date): number {
  const part = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', timeZoneName: 'longOffset' })
    .formatToParts(at)
    .find((p) => p.type === 'timeZoneName')?.value;
  const match = /GMT([+-])(\d{2}):(\d{2})/.exec(part ?? '');
  if (!match) return 2 * 3600 * 1000;
  const sign = match[1] === '-' ? -1 : 1;
  return sign * (Number(match[2]) * 3600 + Number(match[3]) * 60) * 1000;
}
