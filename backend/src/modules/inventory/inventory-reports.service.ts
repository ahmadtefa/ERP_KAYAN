import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InvoiceStatus, Prisma, StockDocumentKind } from '@prisma/client';

import { AuditService } from '../../common/audit/audit.service';
import { roleCodeSql } from '../accounting/account-map.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CompanySettingsService } from '../../common/settings/company-settings.module';
import { parseFactor } from '../../common/units/unit-math';
import { isValidEan13, randomInternalBarcode } from './barcode';

const MONEY_SCALE = 4;

/**
 * Inventory reporting, and the item catalogue that feeds it.
 *
 * Every figure here is read from the stock ledger and the balances kept in
 * step with it, or from the cost recorded on the documents - never from a
 * price list someone typed once. A valuation report that agreed with a price
 * list rather than with the purchases would be worse than no report at all.
 */
@Injectable()
export class InventoryReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly settings: CompanySettingsService,
  ) {}

  // ------------------------------------------------------------ categories

  async listCategories(companyId: string, includeInactive = false) {
    const items = await this.prisma.itemCategory.findMany({
      where: { companyId, deletedAt: null, ...(includeInactive ? {} : { isActive: true }) },
      orderBy: { code: 'asc' },
    });
    return { items, total: items.length };
  }

  async createCategory(companyId: string, userId: string, dto: Record<string, unknown>) {
    const code = String(dto.code ?? '').trim();
    const nameEn = String(dto.nameEn ?? '').trim();
    const nameAr = String(dto.nameAr ?? '').trim();
    if (!code || !nameEn || !nameAr) {
      throw new BadRequestException({ code: 'CATEGORY_FIELDS_REQUIRED', message: 'code, nameEn and nameAr are required' });
    }
    const existing = await this.prisma.itemCategory.findFirst({
      where: { companyId, code },
      select: { id: true, deletedAt: true },
    });
    if (existing?.deletedAt) {
      // Same rule as item codes: a deleted category's code stays reserved,
      // because old items and reports still print it.
      throw new ConflictException({ code: 'CATEGORY_CODE_RETIRED', message: `Category code ${code} belonged to a deleted category and stays reserved for its records`, params: { code } });
    }
    if (existing && !existing.deletedAt) {
      throw new ConflictException({ code: 'CATEGORY_CODE_TAKEN', message: `Category code ${code} is already used`, params: { code: code } });
    }
    const created = await this.prisma.itemCategory.create({
      data: { companyId, code, nameEn, nameAr, createdBy: userId, updatedBy: userId },
    });
    await this.audit.record({
      companyId,
      userId,
      action: 'CREATE',
      entity: 'item_categories',
      entityId: created.id,
      after: { code, nameEn },
    });
    return created;
  }

  // ------------------------------------------------------------ item units

  async listUnits(companyId: string, itemId: string, mayReadCost = true) {
    const item = await this.prisma.item.findFirst({
      where: { id: itemId, companyId, deletedAt: null },
      select: { id: true, code: true, unit: true },
    });
    if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND', message: 'Item not found' });

    const units = await this.prisma.itemUnit.findMany({
      where: { itemId },
      orderBy: { factor: 'asc' },
    });
    return {
      item,
      items: units.map((unit) => ({
        id: unit.id,
        unit: unit.unit,
        factor: unit.factor.toFixed(6),
        barcode: unit.barcode,
        salePrice: unit.salePrice?.toFixed(MONEY_SCALE) ?? null,
        // Unit purchase prices are costs: redact for callers without cost.read.
        purchasePrice: mayReadCost
          ? unit.purchasePrice?.toFixed(MONEY_SCALE) ?? null
          : null,
        isDefaultSale: unit.isDefaultSale,
        isDefaultPurchase: unit.isDefaultPurchase,
        isBase: unit.unit === item.unit,
        // Multi-unit: inactive units stay readable on old documents but are
        // refused on new ones (resolveUnitSelection enforces that).
        isActive: unit.isActive,
        createdAt: unit.createdAt.toISOString(),
      })),
    };
  }

  /// Changes a unit's name, factor, prices or barcode.
  ///
  /// The base unit's factor stays 1: stock is kept in base units, and a base
  /// unit whose factor changed would silently re-value everything already on
  /// the shelf. A unit that is not the base unit can be re-factored, which is
  /// an honest correction of the conversion the item was set up with - it does
  /// not rewrite history, because past documents recorded their quantities in
  /// base units.
  async updateUnit(
    companyId: string,
    userId: string,
    itemId: string,
    unitId: string,
    dto: Record<string, unknown>,
    mayReadCost = true,
  ) {
    const item = await this.prisma.item.findFirst({
      where: { id: itemId, companyId, deletedAt: null },
      select: { id: true, code: true, unit: true },
    });
    if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND', message: 'Item not found' });

    const unit = await this.prisma.itemUnit.findFirst({
      where: { id: unitId, itemId },
    });
    if (!unit) throw new NotFoundException({ code: 'UNIT_NOT_FOUND', message: 'Unit not found' });
    const isBase = unit.unit === item.unit;
    if (!unit.isActive &&
        (dto.isDefaultSale === true || dto.isDefaultPurchase === true)) {
      throw new BadRequestException({ code: 'UNIT_INACTIVE_DEFAULT', message: 'An inactive unit cannot be a default unit' });
    }

    const data: Record<string, unknown> = {};
    if (dto.unit !== undefined) {
      const name = String(dto.unit ?? '').trim();
      if (!name) throw new BadRequestException({ code: 'FIELD_REQUIRED', message: 'unit is required', field: 'unit' });
      if (isBase && name !== item.unit) {
        throw new BadRequestException({ code: 'UNIT_BASE_RENAME', message: 'The base unit of an item cannot be renamed; add the new name as another unit instead.' });
      }
      const clash = await this.prisma.itemUnit.findFirst({
        where: { itemId, unit: name, id: { not: unitId } },
        select: { id: true },
      });
      if (clash) throw new ConflictException({ code: 'ITEM_UNIT_NAME_TAKEN', message: `Item ${item.code} already has a unit called ${name}`, params: { code: item.code, unit: name } });
      data.unit = name;
    }

    if (dto.factor !== undefined) {
      const factor = this.parseFactor(dto.factor);
      if (isBase && !factor.equals(1)) {
        throw new BadRequestException({ code: 'UNIT_BASE_FACTOR', message: `factor must be 1 for the base unit of ${item.code}`, params: { code: item.code } });
      }
      data.factor = factor;
    }

    if (dto.barcode !== undefined) {
      const barcode = String(dto.barcode ?? '').trim() || null;
      if (barcode) await this.assertBarcodeFree(companyId, barcode, itemId, unitId);
      data.barcode = barcode;
    }

    for (const key of ['salePrice', 'purchasePrice'] as const) {
      if (dto[key] === undefined) continue;
      if (dto[key] === null || dto[key] === '') {
        data[key] = null;
        continue;
      }
      data[key] = this.parseUnitPrice(dto[key], key);
    }

    for (const key of ['isDefaultSale', 'isDefaultPurchase'] as const) {
      if (dto[key] === undefined) continue;
      if (typeof dto[key] !== 'boolean') {
        throw new BadRequestException({ code: 'REPORT_FLAG_INVALID', message: `${key} must be a boolean` });
      }
      data[key] = dto[key];
    }

    const changesDefault = data.isDefaultSale === true || data.isDefaultPurchase === true;
    const updated = changesDefault
      ? await this.prisma.$transaction(async (tx) => {
      for (const key of ['isDefaultSale', 'isDefaultPurchase'] as const) {
        if (data[key] === true) {
          await tx.itemUnit.updateMany({
            where: { itemId, id: { not: unitId } },
            data: { [key]: false },
          });
        }
      }
      return tx.itemUnit.update({ where: { id: unitId }, data });
      })
      : await this.prisma.itemUnit.update({ where: { id: unitId }, data });
    await this.audit.record({
      companyId,
      userId,
      action: 'UPDATE',
      entity: 'item_units',
      entityId: unitId,
      before: { item: item.code, unit: unit.unit, factor: unit.factor.toFixed(6), barcode: unit.barcode, salePrice: unit.salePrice?.toFixed(MONEY_SCALE) ?? null, purchasePrice: unit.purchasePrice?.toFixed(MONEY_SCALE) ?? null },
      after: {
        item: item.code,
        unit: updated.unit,
        factor: updated.factor.toFixed(6),
        barcode: updated.barcode,
        salePrice: updated.salePrice?.toFixed(MONEY_SCALE) ?? null,
        purchasePrice: updated.purchasePrice?.toFixed(MONEY_SCALE) ?? null,
      },
    });
    return this.listUnits(companyId, itemId, mayReadCost);
  }

  /// Removes a unit.
  ///
  /// The base unit is not removable: it is what the stock ledger counts in.
  /// A unit that a saved document already names (its frozen snapshot stores
  /// the label) is never hard-deleted - it is deactivated instead, so old
  /// documents still name a unit that exists while new documents refuse it.
  /// Only a unit referenced by no document is actually deleted.
  async removeUnit(
    companyId: string,
    userId: string,
    itemId: string,
    unitId: string,
    mayReadCost = true,
  ) {
    const item = await this.prisma.item.findFirst({
      where: { id: itemId, companyId, deletedAt: null },
      select: { id: true, code: true, unit: true },
    });
    if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND', message: 'Item not found' });

    const unit = await this.prisma.itemUnit.findFirst({ where: { id: unitId, itemId } });
    if (!unit) throw new NotFoundException({ code: 'UNIT_NOT_FOUND', message: 'Unit not found' });
    if (unit.unit === item.unit || unit.factor.equals(1)) {
      throw new BadRequestException({ code: 'UNIT_BASE_REMOVE', message: 'The base unit cannot be removed; it is the unit stock is counted in.' });
    }

    if (await this.unitIsReferenced(itemId, unit.unit)) {
      const updated = await this.prisma.itemUnit.update({
        where: { id: unitId },
        data: {
          isActive: false,
          isDefaultSale: false,
          isDefaultPurchase: false,
        },
      });
      await this.audit.record({
        companyId,
        userId,
        action: 'DEACTIVATE',
        entity: 'item_units',
        entityId: unitId,
        before: { item: item.code, unit: unit.unit, isActive: true },
        after: { item: item.code, unit: updated.unit, isActive: false },
      });
      return { ...(await this.listUnits(companyId, itemId, mayReadCost)), deactivated: true };
    }

    await this.prisma.itemUnit.delete({ where: { id: unitId } });
    await this.audit.record({
      companyId,
      userId,
      action: 'DELETE',
      entity: 'item_units',
      entityId: unitId,
      before: { item: item.code, unit: unit.unit, factor: unit.factor.toFixed(6) },
    });
    return { ...(await this.listUnits(companyId, itemId, mayReadCost)), deactivated: false };
  }

  /// Deactivates a unit without deleting it. The factor-1 base unit is always
  /// active because stock itself is counted in it.
  async deactivateUnit(
    companyId: string,
    userId: string,
    itemId: string,
    unitId: string,
    mayReadCost = true,
  ) {
    const { item, unit } = await this.requireOwnedUnit(companyId, itemId, unitId);
    if (unit.factor.equals(1) || unit.unit === item.unit) {
      throw new BadRequestException({ code: 'UNIT_BASE_DEACTIVATE', message: 'The base unit cannot be deactivated.' });
    }
    if (!unit.isActive) return this.listUnits(companyId, itemId, mayReadCost);
    await this.prisma.itemUnit.update({
      where: { id: unitId },
      data: {
        isActive: false,
        isDefaultSale: false,
        isDefaultPurchase: false,
      },
    });
    await this.audit.record({
      companyId,
      userId,
      action: 'DEACTIVATE',
      entity: 'item_units',
      entityId: unitId,
      before: { item: item.code, unit: unit.unit, isActive: true },
      after: { item: item.code, unit: unit.unit, isActive: false },
    });
    return this.listUnits(companyId, itemId, mayReadCost);
  }

  /// Reactivates a previously deactivated unit so it can be chosen again.
  async reactivateUnit(
    companyId: string,
    userId: string,
    itemId: string,
    unitId: string,
    mayReadCost = true,
  ) {
    const { item, unit } = await this.requireOwnedUnit(companyId, itemId, unitId);
    await this.prisma.itemUnit.update({ where: { id: unitId }, data: { isActive: true } });
    await this.audit.record({
      companyId,
      userId,
      action: 'REACTIVATE',
      entity: 'item_units',
      entityId: unitId,
      before: { item: item.code, unit: unit.unit, isActive: unit.isActive },
      after: { item: item.code, unit: unit.unit, isActive: true },
    });
    return this.listUnits(companyId, itemId, mayReadCost);
  }

  private async requireOwnedUnit(companyId: string, itemId: string, unitId: string) {
    const item = await this.prisma.item.findFirst({
      where: { id: itemId, companyId, deletedAt: null },
      select: { id: true, code: true, unit: true },
    });
    if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND', message: 'Item not found' });
    const unit = await this.prisma.itemUnit.findFirst({ where: { id: unitId, itemId } });
    if (!unit) throw new NotFoundException({ code: 'UNIT_NOT_FOUND', message: 'Unit not found' });
    return { item, unit };
  }

  /// True once any saved document line names this unit. Document lines keep a
  /// frozen unitName snapshot rather than a foreign key, so usage is checked
  /// by label across every document kind that carries unit snapshots.
  private async unitIsReferenced(itemId: string, unitName: string): Promise<boolean> {
    const common = { where: { itemId, unitName } };
    const [sales, purchases, stock, purchaseOrders, salesOrders] = await Promise.all([
      this.prisma.salesInvoiceLine.count(common),
      this.prisma.purchaseInvoiceLine.count(common),
      this.prisma.stockDocumentLine.count(common),
      this.prisma.purchaseOrderLine.count(common),
      this.prisma.salesOrderLine.count(common),
    ]);
    return sales + purchases + stock + purchaseOrders + salesOrders > 0;
  }

  /// A code for this unit alone, generated or supplied, unique in the company.
  async assignUnitBarcode(
    companyId: string,
    userId: string,
    itemId: string,
    unitId: string,
    requested: string | null | undefined,
    mayReadCost = true,
  ) {
    const unit = await this.prisma.itemUnit.findFirst({
      where: { id: unitId, item: { id: itemId, companyId, deletedAt: null } },
      include: { item: { select: { code: true } } },
    });
    if (!unit) throw new NotFoundException({ code: 'UNIT_NOT_FOUND', message: 'Unit not found' });

    let barcode = String(requested ?? '').trim();
    if (barcode) {
      if (barcode.length > 60) throw new BadRequestException({ code: 'BARCODE_TOO_LONG', message: 'barcode cannot be longer than 60 characters' });
      await this.assertBarcodeFree(companyId, barcode, itemId, unitId);
    } else {
      for (let attempt = 0; attempt < 20 && !barcode; attempt += 1) {
        const candidate = randomInternalBarcode();
        if (!isValidEan13(candidate)) continue;
        const taken = await this.barcodeTaken(companyId, candidate, itemId, unitId);
        if (!taken) barcode = candidate;
      }
      if (!barcode) {
        throw new ConflictException({ code: 'BARCODE_GENERATE_FAILED', message: 'Could not generate a free internal barcode; enter one by hand' });
      }
    }

    await this.prisma.itemUnit.update({ where: { id: unitId }, data: { barcode } });
    await this.audit.record({
      companyId,
      userId,
      action: 'UPDATE',
      entity: 'item_units',
      entityId: unitId,
      before: { item: unit.item.code, unit: unit.unit, barcode: unit.barcode },
      after: { item: unit.item.code, unit: unit.unit, barcode },
    });
    return this.listUnits(companyId, itemId, mayReadCost);
  }

  private parseFactor(value: unknown): Prisma.Decimal {
    return parseFactor(value ?? '0');
  }

  private async barcodeTaken(
    companyId: string,
    barcode: string,
    itemId: string | null,
    unitId: string | null,
  ) {
    const [item, unit] = await Promise.all([
      this.prisma.item.findFirst({
        where: { companyId, barcode, deletedAt: null, ...(itemId ? { id: { not: itemId } } : {}) },
        select: { id: true },
      }),
      this.prisma.itemUnit.findFirst({
        where: {
          barcode,
          ...(unitId ? { id: { not: unitId } } : {}),
          item: { companyId, deletedAt: null, ...(itemId ? { id: { not: itemId } } : {}) },
        },
        select: { id: true },
      }),
    ]);
    return Boolean(item || unit);
  }

  private async assertBarcodeFree(
    companyId: string,
    barcode: string,
    itemId: string | null,
    unitId: string | null,
  ) {
    const [item, unit] = await Promise.all([
      this.prisma.item.findFirst({
        where: { companyId, barcode, deletedAt: null, ...(itemId ? { id: { not: itemId } } : {}) },
        select: { code: true },
      }),
      this.prisma.itemUnit.findFirst({
        where: {
          barcode,
          ...(unitId ? { id: { not: unitId } } : {}),
          item: { companyId, deletedAt: null, ...(itemId ? { id: { not: itemId } } : {}) },
        },
        include: { item: { select: { code: true } } },
      }),
    ]);
    if (item) throw new ConflictException({ code: 'BARCODE_TAKEN_ITEM', message: `Barcode ${barcode} is already assigned to item ${item.code}`, params: { barcode: barcode, code: item.code } });
    if (unit) {
      throw new ConflictException({ code: 'BARCODE_TAKEN_UNIT', message: `Barcode ${barcode} is already assigned to unit ${unit.unit} of item ${unit.item.code}`, params: { barcode: barcode, unit: unit.unit, code: unit.item.code } });
    }
  }

  /// Adds a unit and the factor that converts it to the item's base unit.
  /// The base unit itself is always 1 - a conversion that contradicts that
  /// would make the stock ledger ambiguous.
  /// One rule for a unit price on add and on update: a number, not negative, within range.
  private parseUnitPrice(raw: unknown, key: string): Prisma.Decimal {
    try {
      const value = new Prisma.Decimal(String(raw)).toDecimalPlaces(MONEY_SCALE);
      if (value.isNegative() || !value.isFinite() || value.greaterThanOrEqualTo('1e12')) throw new Error('range');
      return value;
    } catch {
      throw new BadRequestException({ code: 'REPORT_AMOUNT_INVALID', message: `${key} is not a valid amount` });
    }
  }

  private optionalUnitPrice(raw: unknown, key: string): Prisma.Decimal | null {
    if (raw === undefined || raw === null || raw === '') return null;
    return this.parseUnitPrice(raw, key);
  }

  async addUnit(
    companyId: string,
    userId: string,
    itemId: string,
    dto: Record<string, unknown>,
    mayReadCost = true,
  ) {
    const item = await this.prisma.item.findFirst({
      where: { id: itemId, companyId, deletedAt: null },
      select: { id: true, unit: true, code: true },
    });
    if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND', message: 'Item not found' });

    const unit = String(dto.unit ?? '').trim();
    if (!unit) throw new BadRequestException({ code: 'FIELD_REQUIRED', message: 'unit is required', field: 'unit' });

    const factor = this.parseFactor(dto.factor);
    if (unit === item.unit && !factor.equals(1)) {
      throw new BadRequestException({ code: 'UNIT_BASE_FACTOR', message: `factor must be 1 for the base unit of ${item.code}`, params: { code: item.code } });
    }

    const barcode = String(dto.barcode ?? '').trim() || null;
    if (barcode) {
      const [itemBarcode, unitBarcode] = await Promise.all([
        this.prisma.item.findFirst({
          where: { companyId, barcode, deletedAt: null },
          select: { id: true, code: true },
        }),
        this.prisma.itemUnit.findFirst({
          where: { barcode, item: { companyId, deletedAt: null } },
          include: { item: { select: { code: true } } },
        }),
      ]);
      if (itemBarcode) {
        throw new ConflictException({ code: 'BARCODE_TAKEN_ITEM', message: `Barcode ${barcode} is already assigned to item ${itemBarcode.code}`, params: { barcode: barcode, code: itemBarcode.code } });
      }
      if (unitBarcode) {
        throw new ConflictException({ code: 'BARCODE_TAKEN_UNIT', message: `Barcode ${barcode} is already assigned to unit ${unitBarcode.unit} of item ${unitBarcode.item.code}`, params: { barcode: barcode, unit: unitBarcode.unit, code: unitBarcode.item.code } });
      }
    }

    const existing = await this.prisma.itemUnit.findFirst({ where: { itemId, unit } });
    if (existing) throw new ConflictException({ code: 'ITEM_UNIT_NAME_TAKEN', message: `Item ${item.code} already has a unit called ${unit}`, params: { code: item.code, unit: unit } });

    const created = await this.prisma.itemUnit.create({
      data: {
        itemId,
        unit,
        factor,
        barcode,
        isActive: true,
        salePrice: this.optionalUnitPrice(dto.salePrice, 'salePrice'),
        purchasePrice: this.optionalUnitPrice(dto.purchasePrice, 'purchasePrice'),
      },
    });

    await this.audit.record({
      companyId,
      userId,
      action: 'CREATE',
      entity: 'item_units',
      entityId: created.id,
      after: { item: item.code, unit, factor: factor.toFixed(6) },
    });

    return this.listUnits(companyId, itemId, mayReadCost);
  }

  // -------------------------------------------------------------- reports

  /// What the stock is worth, per item and branch, at the weighted average
  /// cost the ledger carries. This is the same number the inventory account
  /// holds - and the totals row says so.
  async valuation(
    companyId: string,
    filters: { branchId?: string; categoryId?: string; warehouseIds?: string[] } = {},
    mayReadCost = true,
  ) {
    const settings = await this.settings.get(companyId);

    const balances = filters.warehouseIds
      ? await this.prisma.warehouseStockBalance.findMany({
          where: {
            companyId,
            warehouseId: { in: filters.warehouseIds },
            ...(filters.branchId ? { branchId: filters.branchId } : {}),
            ...(filters.categoryId ? { item: { categoryId: filters.categoryId } } : {}),
          },
          include: {
            item: { select: { code: true, nameEn: true, nameAr: true, unit: true } },
            branch: { select: { code: true, nameEn: true } },
            warehouse: { select: { code: true } },
          },
          orderBy: [{ itemId: 'asc' }, { warehouseId: 'asc' }],
        })
      : await this.prisma.stockBalance.findMany({
          where: {
            companyId,
            ...(filters.branchId ? { branchId: filters.branchId } : {}),
            ...(filters.categoryId ? { item: { categoryId: filters.categoryId } } : {}),
          },
          include: {
            item: { select: { code: true, nameEn: true, nameAr: true, unit: true } },
            branch: { select: { code: true, nameEn: true } },
          },
          orderBy: { itemId: 'asc' },
        });

    const rows = balances
      .filter((balance) => !balance.quantity.isZero() || !balance.value.isZero())
      .map((balance) => ({
        itemId: balance.itemId,
        itemCode: balance.item.code,
        itemNameEn: balance.item.nameEn,
        itemNameAr: balance.item.nameAr,
        unit: balance.item.unit,
        branchCode: balance.branch.code,
        branchNameEn: balance.branch.nameEn,
        ...('warehouse' in balance ? { warehouseCode: (balance as { warehouse: { code: string } }).warehouse.code } : {}),
        quantity: balance.quantity.toFixed(MONEY_SCALE),
        // Cost fields: kept as Decimals until the totals are computed, then
        // serialized (or redacted) in the final mapping below.
        value: balance.value,
        averageCost: balance.quantity.isZero()
          ? new Prisma.Decimal(0)
          : balance.value.div(balance.quantity),
      }));

    const totalValue = rows.reduce(
      (sum, row) => sum.plus(row.value),
      new Prisma.Decimal(0),
    );

    // The ledger's own balance for the inventory account, so the report can
    // say whether the two agree instead of assuming it.
    const ledgerRows = filters.warehouseIds ? [] : await this.prisma.$queryRaw<Array<{ net: Prisma.Decimal; accounts?: number | bigint }>>(Prisma.sql`
      SELECT COALESCE(SUM(l.debit - l.credit), 0) AS net,
             (SELECT COUNT(*) FROM accounts x WHERE x."companyId" = ${companyId}::uuid AND x.code = ${roleCodeSql('inventory', companyId)}) AS accounts
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l."journalEntryId"
        JOIN accounts a ON a.id = l."accountId"
       WHERE e."companyId" = ${companyId}::uuid
         AND e.status IN ('POSTED', 'REVERSED')
         AND a.code = ${roleCodeSql('inventory', companyId)}
         AND (${filters.branchId ?? null}::uuid IS NULL OR e."branchId" = ${filters.branchId ?? null}::uuid)
    `);
    const ledgerValue = new Prisma.Decimal(ledgerRows[0]?.net ?? 0);
    // No inventory account in the chart: there is nothing to compare with. Show no
    // comparison rather than a ledger of 0 and a difference equal to all the stock.
    const noInventoryAccount = ledgerRows[0]?.accounts !== undefined && Number(ledgerRows[0].accounts) === 0;

    return {
      valuationMethod: settings.inventoryValuation,
      rows: rows.map((row) => ({
        ...row,
        value: mayReadCost ? row.value.toFixed(MONEY_SCALE) : null,
        averageCost: mayReadCost ? row.averageCost.toFixed(MONEY_SCALE) : null,
      })),
      totals: {
        value: mayReadCost ? totalValue.toFixed(MONEY_SCALE) : null,
        // The ledger comparison is itself a cost reconciliation: withhold the
        // whole block from callers who may not read costs.
        ledgerValue: mayReadCost && !filters.warehouseIds && !noInventoryAccount ? ledgerValue.toFixed(MONEY_SCALE) : null,
        difference: mayReadCost && !filters.warehouseIds && !noInventoryAccount
          ? totalValue.minus(ledgerValue).toFixed(MONEY_SCALE)
          : null,
      },
    };
  }

  /**
   * Stock-document ledger grouped by its source document's cost centre.
   * The stock movement remains the only source of quantity/value; joining its
   * reference to the document attributes it without creating a second ledger.
   * A nullable centre intentionally keeps legacy documents visible.
   */
  async costCenterMovements(
    companyId: string,
    filters: { costCenterId?: string; branchId?: string; warehouseIds?: string[] } = {},
    mayReadCost = true,
  ) {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (filters.costCenterId && !uuid.test(filters.costCenterId)) {
      throw new BadRequestException({ code: 'REPORT_ID_INVALID', message: 'costCenterId must be a UUID' });
    }
    if (filters.branchId && !uuid.test(filters.branchId)) {
      throw new BadRequestException({ code: 'REPORT_ID_INVALID', message: 'branchId must be a UUID' });
    }
    const raw = await this.prisma.$queryRaw<Array<{
      id: string; movementDate: Date; direction: string; quantity: Prisma.Decimal;
      unitCost: Prisma.Decimal; totalCost: Prisma.Decimal; referenceType: string;
      referenceNumber: string | null; warehouseId: string | null; itemId: string; itemCode: string;
      itemNameEn: string; itemNameAr: string; unit: string;
      costCenterId: string | null; costCenterCode: string | null;
      costCenterNameEn: string | null; costCenterNameAr: string | null;
    }>>(Prisma.sql`
      SELECT m.id, m."movementDate", m.direction, m.quantity, m."unitCost", m."totalCost",
             m."referenceType", m."referenceNumber", m."warehouseId", i.id AS "itemId", i.code AS "itemCode",
             i."nameEn" AS "itemNameEn", i."nameAr" AS "itemNameAr", i.unit,
             m."costCenterId", c.code AS "costCenterCode", c."nameEn" AS "costCenterNameEn",
             c."nameAr" AS "costCenterNameAr"
        FROM stock_movements m
        JOIN items i ON i.id = m."itemId"
        LEFT JOIN stock_documents d ON d.id = m."referenceId" AND d."companyId" = m."companyId"
           LEFT JOIN cost_centers c ON c.id = m."costCenterId" AND c."companyId" = m."companyId"
       WHERE m."companyId" = ${companyId}::uuid
         AND m."referenceType" IN ('STOCK_ADJUSTMENT', 'STOCK_COUNT', 'STOCK_DOCUMENT_REVERSAL')
         AND (m."referenceType" <> 'STOCK_DOCUMENT_REVERSAL' OR d.id IS NULL OR d.kind <> 'TRANSFER')
         AND (${filters.costCenterId ?? null}::uuid IS NULL OR m."costCenterId" = ${filters.costCenterId ?? null}::uuid)
         AND (${filters.branchId ?? null}::uuid IS NULL OR m."branchId" = ${filters.branchId ?? null}::uuid)
         ${filters.warehouseIds ? Prisma.sql`AND m."warehouseId" = ANY(${filters.warehouseIds}::uuid[])` : Prisma.empty}
       ORDER BY m."movementDate" DESC, m."createdAt" DESC, m.id
    `);

    const totals = new Map<string, { costCenterId: string | null; code: string | null;
      nameEn: string | null; nameAr: string | null; movementCount: number;
      quantityIn: Prisma.Decimal; quantityOut: Prisma.Decimal;
      valueIn: Prisma.Decimal; valueOut: Prisma.Decimal }>();
    const items = raw.map((row) => {
      const key = row.costCenterId ?? '';
      const total = totals.get(key) ?? {
        costCenterId: row.costCenterId, code: row.costCenterCode,
        nameEn: row.costCenterNameEn, nameAr: row.costCenterNameAr,
        movementCount: 0, quantityIn: new Prisma.Decimal(0), quantityOut: new Prisma.Decimal(0),
        valueIn: new Prisma.Decimal(0), valueOut: new Prisma.Decimal(0),
      };
      total.movementCount += 1;
      if (row.direction === 'IN') {
        total.quantityIn = total.quantityIn.plus(row.quantity);
        total.valueIn = total.valueIn.plus(row.totalCost);
      } else {
        total.quantityOut = total.quantityOut.plus(row.quantity);
        total.valueOut = total.valueOut.plus(row.totalCost);
      }
      totals.set(key, total);
      return {
        id: row.id, movementDate: row.movementDate.toISOString().slice(0, 10),
        direction: row.direction, quantity: row.quantity.toFixed(MONEY_SCALE),
        unitCost: mayReadCost ? row.unitCost.toFixed(MONEY_SCALE) : null,
        value: mayReadCost ? row.totalCost.toFixed(MONEY_SCALE) : null,
        referenceType: row.referenceType, referenceNumber: row.referenceNumber,
        warehouseId: row.warehouseId,
        itemId: row.itemId, itemCode: row.itemCode, itemNameEn: row.itemNameEn,
        itemNameAr: row.itemNameAr, unit: row.unit,
        costCenterId: row.costCenterId, costCenterCode: row.costCenterCode,
        costCenterNameEn: row.costCenterNameEn, costCenterNameAr: row.costCenterNameAr,
      };
    });
    return {
      items,
      totals: [...totals.values()].map((row) => ({
        costCenterId: row.costCenterId, costCenterCode: row.code,
        costCenterNameEn: row.nameEn, costCenterNameAr: row.nameAr,
        movementCount: row.movementCount,
        quantityIn: row.quantityIn.toFixed(MONEY_SCALE), quantityOut: row.quantityOut.toFixed(MONEY_SCALE),
        valueIn: mayReadCost ? row.valueIn.toFixed(MONEY_SCALE) : null,
        valueOut: mayReadCost ? row.valueOut.toFixed(MONEY_SCALE) : null,
        netValue: mayReadCost ? row.valueIn.minus(row.valueOut).toFixed(MONEY_SCALE) : null,
      })),
    };
  }

  /// Items nobody has bought for a while, with what they tie up in cash.
  async slowMoving(
    companyId: string,
    filters: { days?: number; branchId?: string; warehouseIds?: string[] } = {},
    mayReadCost = true,
  ) {
    const days = Math.max(filters.days ?? 90, 1);
    // Same rule as the analysis report with the same name: a movement on the
    // cutoff day itself means the item is not slow yet. Comparing the full
    // timestamp used to disagree by a day.
    const cutoffDay = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const isSlow = (lastIssuedOn: string | null) => lastIssuedOn === null || lastIssuedOn < cutoffDay;

    if (filters.warehouseIds) {
      const balances = await this.prisma.warehouseStockBalance.findMany({
        where: { companyId, warehouseId: { in: filters.warehouseIds }, quantity: { gt: 0 }, ...(filters.branchId ? { branchId: filters.branchId } : {}) },
        include: { item: { select: { code: true, nameEn: true, nameAr: true, unit: true } }, warehouse: { select: { code: true } } },
      });
      // One grouped read instead of the whole OUT history in memory: only the
      // latest movement per warehouse and item is needed.
      const lastOut = await this.prisma.stockMovement.groupBy({
        by: ['warehouseId', 'itemId'],
        where: { companyId, warehouseId: { in: filters.warehouseIds }, direction: 'OUT', ...(filters.branchId ? { branchId: filters.branchId } : {}) },
        _max: { movementDate: true },
      });
      const lastByKey = new Map<string, Date>();
      for (const movement of lastOut) if (movement.warehouseId && movement._max.movementDate) {
        lastByKey.set(`${movement.warehouseId}:${movement.itemId}`, movement._max.movementDate);
      }
      const rows = balances.map((balance) => {
        const last = lastByKey.get(`${balance.warehouseId}:${balance.itemId}`) ?? null;
        return { itemId: balance.itemId, itemCode: balance.item.code, itemNameEn: balance.item.nameEn, itemNameAr: balance.item.nameAr, unit: balance.item.unit, warehouseCode: balance.warehouse.code, quantity: balance.quantity.toFixed(MONEY_SCALE), value: balance.value, lastIssuedOn: last?.toISOString().slice(0, 10) ?? null, daysSinceLastIssue: last ? Math.floor((Date.now() - last.getTime()) / 86_400_000) : null };
      }).filter((row) => isSlow(row.lastIssuedOn));
      const totalValue = rows.reduce((sum, row) => sum.plus(row.value), new Prisma.Decimal(0));
      return { days, rows: rows.map((row) => ({ ...row, value: mayReadCost ? row.value.toFixed(MONEY_SCALE) : null })), totals: { value: mayReadCost ? totalValue.toFixed(MONEY_SCALE) : null, items: rows.length } };
    }

    const balances = await this.prisma.stockBalance.findMany({
      where: {
        companyId,
        quantity: { gt: 0 },
        ...(filters.branchId ? { branchId: filters.branchId } : {}),
      },
      include: { item: { select: { code: true, nameEn: true, nameAr: true, unit: true } } },
    });

    const lastOut = await this.prisma.stockMovement.groupBy({
      by: ['itemId'],
      where: { companyId, direction: 'OUT', ...(filters.branchId ? { branchId: filters.branchId } : {}) },
      _max: { movementDate: true },
    });
    const lastOutByItem = new Map(lastOut.map((row) => [row.itemId, row._max.movementDate]));

    const rows = balances
      .map((balance) => {
        const last = lastOutByItem.get(balance.itemId) ?? null;
        const idle = last ? Math.floor((Date.now() - last.getTime()) / (24 * 60 * 60 * 1000)) : null;
        return {
          itemId: balance.itemId,
          itemCode: balance.item.code,
          itemNameEn: balance.item.nameEn,
          itemNameAr: balance.item.nameAr,
          unit: balance.item.unit,
          quantity: balance.quantity.toFixed(MONEY_SCALE),
          value: balance.value,
          lastIssuedOn: last ? last.toISOString().slice(0, 10) : null,
          daysSinceLastIssue: idle,
        };
      })
      .filter((row) => isSlow(row.lastIssuedOn as string | null))
      .sort((a, b) => {
        const idleA = a.daysSinceLastIssue ?? Number.MAX_SAFE_INTEGER;
        const idleB = b.daysSinceLastIssue ?? Number.MAX_SAFE_INTEGER;
        return idleB - idleA;
      });

    const totalValue = rows.reduce(
      (sum, row) => sum.plus(row.value),
      new Prisma.Decimal(0),
    );

    return {
      days,
      rows: rows.map((row) => ({
        ...row,
        value: mayReadCost ? row.value.toFixed(MONEY_SCALE) : null,
      })),
      totals: {
        value: mayReadCost ? totalValue.toFixed(MONEY_SCALE) : null,
        items: rows.length,
      },
    };
  }

  /// Quantity per item that sits in lots which cannot be sold or issued (quarantine, written off,
  /// closed, or past expiry). It is still in the balance tables, but a reorder decision must not
  /// count it as available.
  private async unusableByItem(companyId: string, warehouseIds?: string[], branchId?: string): Promise<Map<string, Prisma.Decimal>> {
    const out = new Map<string, Prisma.Decimal>();
    const db = this.prisma as unknown as { $queryRaw?: unknown };
    if (typeof db.$queryRaw !== 'function') return out;
    const rows = await this.prisma.$queryRaw<Array<{ itemId: string; quantity: Prisma.Decimal }>>(Prisma.sql`
      SELECT b."itemId", SUM(b."remainingQuantity") AS quantity
        FROM "item_batches" b
        JOIN "warehouses" w ON w."id" = b."warehouseId"
       WHERE b."companyId" = ${companyId}::uuid
         AND b."remainingQuantity" > 0
         AND (b."status" IN ('QUARANTINE', 'WRITTEN_OFF', 'CLOSED', 'EXPIRED')
              OR (b."expiryDate" IS NOT NULL AND b."expiryDate" < (now() AT TIME ZONE 'Africa/Cairo')::date))
         ${warehouseIds ? Prisma.sql`AND b."warehouseId" IN (${Prisma.join(warehouseIds.map((id) => Prisma.sql`${id}::uuid`))})` : Prisma.empty}
         ${branchId ? Prisma.sql`AND w."branchId" = ${branchId}::uuid` : Prisma.empty}
       GROUP BY b."itemId"
    `);
    for (const row of rows ?? []) { if (row?.itemId && row.quantity !== undefined) out.set(row.itemId, new Prisma.Decimal(row.quantity)); }
    return out;
  }

  /// What needs ordering: on hand at or below the reorder level.
  /**
   * What a person should fix in the catalogue before the shop trades on it, named rather than counted away:
   *  - the same barcode on two different things: the till scans it and sells whichever it finds first;
   *  - an active item with no selling price at all: every margin and price report reads zero for it;
   *  - an active item with no category: it drops out of every report that groups by category.
   * Read-only. It decides nothing and changes nothing; it lists what is there so somebody can.
   */
  async dataQuality(companyId: string) {
    const items = await this.prisma.item.findMany({
      where: { companyId, deletedAt: null },
      select: {
        id: true, code: true, nameEn: true, nameAr: true, unit: true, barcode: true, salePrice: true,
        purchasePrice: true, isStockTracked: true, categoryId: true, isActive: true,
        units: { select: { unit: true, barcode: true } },
      },
      orderBy: { code: 'asc' },
    });

    const seen = new Map<string, Array<{ itemId: string; code: string; nameAr: string; nameEn: string; unit: string }>>();
    const note = (raw: string | null | undefined, row: { itemId: string; code: string; nameAr: string; nameEn: string; unit: string }) => {
      const barcode = (raw ?? '').trim();
      if (!barcode) return; // an empty barcode is not a duplicate, it is no barcode
      const list = seen.get(barcode) ?? [];
      if (!list.some((r) => r.itemId === row.itemId && r.unit === row.unit)) list.push(row);
      seen.set(barcode, list);
    };
    for (const item of items) {
      const row = { itemId: item.id, code: item.code, nameAr: item.nameAr, nameEn: item.nameEn, unit: item.unit };
      note(item.barcode, row);
      for (const unit of item.units) note(unit.barcode, { ...row, unit: unit.unit });
    }

    const duplicateBarcodes = [...seen.entries()]
      .filter(([, rows]) => rows.length > 1)
      .map(([barcode, rows]) => ({ barcode, count: rows.length, items: rows.slice(0, 20) }));

    const active = items.filter((item) => item.isActive);
    const noSalePrice = active.filter((item) => item.salePrice.isZero());
    const noCategory = active.filter((item) => !item.categoryId);
    // No known cost is not the same as a cost of zero: a stock-tracked item with no purchase price at all is valued
    // from its documents, and a report that shows nothing for it hides the gap until the valuation is read.
    const noCost = active.filter((item) => item.isStockTracked && (item.purchasePrice === null || item.purchasePrice.isZero()));
    const brief = (item: (typeof items)[number]) => ({ itemId: item.id, code: item.code, nameAr: item.nameAr, nameEn: item.nameEn, unit: item.unit });

    return {
      duplicateBarcodes: duplicateBarcodes.slice(0, 200),
      totals: { duplicateBarcodes: duplicateBarcodes.length, noSalePrice: noSalePrice.length, noCategory: noCategory.length, noCost: noCost.length },
      noSalePrice: noSalePrice.slice(0, 200).map(brief),
      noCategory: noCategory.slice(0, 200).map(brief),
      noCost: noCost.slice(0, 200).map(brief),
      truncated: duplicateBarcodes.length > 200 || noSalePrice.length > 200 || noCategory.length > 200 || noCost.length > 200,
    };
  }

  async reorder(
    companyId: string,
    filters: { branchId?: string; warehouseIds?: string[] } = {},
    mayReadCost = true,
    mayReadPurchasePrice = true,
  ) {
    const unusable = await this.unusableByItem(companyId, filters.warehouseIds, filters.branchId);
    if (filters.warehouseIds) {
      const items = await this.prisma.item.findMany({
        where: { companyId, deletedAt: null, isActive: true, isStockTracked: true },
        select: {
          id: true, code: true, nameEn: true, nameAr: true, unit: true, reorderLevel: true, purchasePrice: true,
          category: { select: { code: true, nameEn: true } },
          warehouseBalances: {
            where: { warehouseId: { in: filters.warehouseIds }, ...(filters.branchId ? { branchId: filters.branchId } : {}) },
            select: { quantity: true, value: true, warehouse: { select: { code: true } } },
          },
        },
      });
      const rows = items.map((item) => {
        const held = unusable.get(item.id) ?? new Prisma.Decimal(0);
        const onHandTotal = item.warehouseBalances.reduce((sum, row) => sum.plus(row.quantity), new Prisma.Decimal(0));
        // Available = balance minus what sits in quarantined, written-off or expired lots.
        const onHand = Prisma.Decimal.max(onHandTotal.minus(held), new Prisma.Decimal(0));
        const value = item.warehouseBalances.reduce((sum, row) => sum.plus(row.value), new Prisma.Decimal(0));
        const shortfall = item.reorderLevel.minus(onHand);
        return {
          itemId: item.id, itemCode: item.code, itemNameEn: item.nameEn, itemNameAr: item.nameAr, unit: item.unit,
          category: item.category?.code ?? null, categoryNameEn: item.category?.nameEn ?? null,
          onHand: onHand.toFixed(MONEY_SCALE), unavailable: held.toFixed(MONEY_SCALE), value, reorderLevel: item.reorderLevel.toFixed(MONEY_SCALE),
          shortfall: shortfall.greaterThan(0) ? shortfall.toFixed(MONEY_SCALE) : '0.0000',
          // The value belongs to the whole balance, so it is divided by the whole balance, not by what is left after the unusable lots are taken out.
          averageCost: onHandTotal.isZero() ? new Prisma.Decimal(0) : value.div(onHandTotal),
          estimatedOrderCost: shortfall.greaterThan(0) && item.purchasePrice !== null ? shortfall.mul(item.purchasePrice) : null,
          warehouses: item.warehouseBalances.map((row) => ({ warehouseCode: row.warehouse.code, quantity: row.quantity.toFixed(MONEY_SCALE) })),
        };
      }).filter((row) => !new Prisma.Decimal(row.reorderLevel).isZero() && new Prisma.Decimal(row.onHand).lessThanOrEqualTo(row.reorderLevel))
        .sort((a, b) => new Prisma.Decimal(b.shortfall).minus(a.shortfall).toNumber());
      const total = rows.reduce((sum, row) => row.estimatedOrderCost === null ? sum : sum.plus(row.estimatedOrderCost), new Prisma.Decimal(0));
      return {
        rows: rows.map((row) => ({ ...row, value: mayReadCost ? row.value.toFixed(MONEY_SCALE) : null, averageCost: mayReadCost ? row.averageCost.toFixed(MONEY_SCALE) : null, estimatedOrderCost: mayReadPurchasePrice && row.estimatedOrderCost !== null ? row.estimatedOrderCost.toFixed(MONEY_SCALE) : null })),
        totals: { items: rows.length, estimatedOrderCost: mayReadPurchasePrice ? total.toFixed(MONEY_SCALE) : null },
      };
    }
    const items = await this.prisma.item.findMany({
      where: { companyId, deletedAt: null, isActive: true, isStockTracked: true },
      select: {
        id: true,
        code: true,
        nameEn: true,
        nameAr: true,
        unit: true,
        reorderLevel: true,
        purchasePrice: true,
        category: { select: { code: true, nameEn: true } },
        stockBalances: {
          where: filters.branchId ? { branchId: filters.branchId } : {},
          select: { quantity: true, value: true, branch: { select: { code: true } } },
        },
      },
    });

    const unusableBranch = await this.unusableByItem(companyId, undefined, filters.branchId);
    const rows = items
      .map((item) => {
        const held = unusableBranch.get(item.id) ?? new Prisma.Decimal(0);
        const onHandTotal = item.stockBalances.reduce(
          (sum, balance) => sum.plus(balance.quantity),
          new Prisma.Decimal(0),
        );
        const onHand = Prisma.Decimal.max(onHandTotal.minus(held), new Prisma.Decimal(0));
        const value = item.stockBalances.reduce(
          (sum, balance) => sum.plus(balance.value),
          new Prisma.Decimal(0),
        );
        const shortfall = item.reorderLevel.minus(onHand);
        return {
          itemId: item.id,
          itemCode: item.code,
          itemNameEn: item.nameEn,
          itemNameAr: item.nameAr,
          unit: item.unit,
          category: item.category?.code ?? null,
          categoryNameEn: item.category?.nameEn ?? null,
          onHand: onHand.toFixed(MONEY_SCALE),
          unavailable: held.toFixed(MONEY_SCALE),
          // Cost figures stay Decimal until the redaction step at the end.
          value,
          reorderLevel: item.reorderLevel.toFixed(MONEY_SCALE),
          shortfall: shortfall.greaterThan(0) ? shortfall.toFixed(MONEY_SCALE) : '0.0000',
          // The value belongs to the whole balance, so it is divided by the whole balance, not by what is left after the unusable lots are taken out.
          averageCost: onHandTotal.isZero() ? new Prisma.Decimal(0) : value.div(onHandTotal),
          // Null means the catalogue has no purchase-price suggestion; do not
          // invent a zero estimate or mislabel it as an actual inventory cost.
          estimatedOrderCost: shortfall.greaterThan(0) && item.purchasePrice !== null
            ? shortfall.mul(item.purchasePrice)
            : null,
          branches: item.stockBalances.map((balance) => ({
            branchCode: balance.branch.code,
            quantity: balance.quantity.toFixed(MONEY_SCALE),
          })),
        };
      })
      // "At or below the level" is the rule; an item with no level set is not
      // reported at all rather than flooding the list with every item.
      .filter(
        (row) =>
          !new Prisma.Decimal(row.reorderLevel).isZero() &&
          new Prisma.Decimal(row.onHand).lessThanOrEqualTo(row.reorderLevel),
      )
      .sort((a, b) => new Prisma.Decimal(b.shortfall).minus(a.shortfall).toNumber());

    const totalEstimatedCost = rows.reduce(
      (sum, row) => row.estimatedOrderCost === null
        ? sum
        : sum.plus(row.estimatedOrderCost),
      new Prisma.Decimal(0),
    );

    return {
      rows: rows.map((row) => ({
        ...row,
        value: mayReadCost ? row.value.toFixed(MONEY_SCALE) : null,
        averageCost: mayReadCost ? row.averageCost.toFixed(MONEY_SCALE) : null,
        estimatedOrderCost: mayReadPurchasePrice && row.estimatedOrderCost !== null
          ? row.estimatedOrderCost.toFixed(MONEY_SCALE)
          : null,
      })),
      totals: {
        items: rows.length,
        estimatedOrderCost: mayReadPurchasePrice
          ? totalEstimatedCost.toFixed(MONEY_SCALE)
          : null,
      },
    };
  }

  /// What the physical counts found against what the ledger said.
  ///
  /// A count document records the figure that was counted and the movement
  /// that brings the ledger to it, so the system figure is `counted - movement`
  /// and the difference needs no second source of truth. Shortages and
  /// surpluses are kept apart rather than netted: a store that lost 100 pieces
  /// and gained 100 others has two problems, not none.
  ///
  /// The quantities are base units, and each row carries the unit that was
  /// actually counted with its factor, so a sheet read off the shelf ("4
  /// cartons") can be checked against the ledger ("48 pieces") on paper.
  async stockTakeVariance(
    companyId: string,
    filters: { from?: string; to?: string; branchId?: string; warehouseId?: string; warehouseIds?: string[] } = {},
    mayReadCost = true,
  ) {
    const dateFilter: Prisma.DateTimeFilter = {};
    if (filters.from) dateFilter.gte = new Date(filters.from);
    if (filters.to) dateFilter.lte = new Date(filters.to);

    const documents = await this.prisma.stockDocument.findMany({
      where: {
        companyId,
        // A count session posts its variance as an ADJUSTMENT linked to the session; a hand-made
        // count document is kind COUNT. Both are counts, and the on-screen variance report reads both.
        OR: [
          { kind: StockDocumentKind.COUNT },
          { kind: StockDocumentKind.ADJUSTMENT, stockTakeSessionId: { not: null } },
        ],
        // Only what actually moved stock. A count session creates its
        // adjustment before it posts, so a failed post can leave a draft
        // attached to the session: read as a variance it would report a
        // difference that never reached the ledger. A reversed count is undone
        // for the same reason.
        status: InvoiceStatus.POSTED,
        deletedAt: null,
        ...(filters.branchId ? { branchId: filters.branchId } : {}),
        // A count of one warehouse names it as the destination, the same way
        // a transfer does; the count of a branch that names no warehouse
        // belongs to the branch's default store.
        ...(filters.warehouseIds ? { toWarehouseId: { in: filters.warehouseIds } } : filters.warehouseId ? { toWarehouseId: filters.warehouseId } : {}),
        ...(Object.keys(dateFilter).length ? { documentDate: dateFilter } : {}),
      },
      orderBy: [{ documentDate: 'asc' }, { documentNumber: 'asc' }],
      include: {
        branch: { select: { code: true, nameEn: true, nameAr: true } },
        toWarehouse: { select: { code: true, nameEn: true, nameAr: true } },
        lines: {
          orderBy: { lineNumber: 'asc' },
          include: { item: { select: { code: true, nameEn: true, nameAr: true, unit: true } } },
        },
      },
    });

    // A session's document does not store what was counted; the session's own lines do.
    const sessionIds = [...new Set(documents.map((d) => (d as { stockTakeSessionId?: string | null }).stockTakeSessionId).filter((v): v is string => !!v))];
    const sessionLines = sessionIds.length === 0 ? [] : await this.prisma.stockTakeLine.findMany({
      where: { sessionId: { in: sessionIds } },
      select: { sessionId: true, itemId: true, batchId: true, storageLocationId: true, countedQuantity: true },
    });
    const countedBySession = new Map(sessionLines.map((l) => [`${l.sessionId}|${l.itemId}|${l.batchId ?? ''}|${l.storageLocationId ?? ''}`, l.countedQuantity]));

    const rows: Array<{
      documentId: string;
      documentNumber: string;
      documentDate: string;
      branchCode: string;
      warehouseCode: string | null;
      itemCode: string;
      itemNameEn: string;
      itemNameAr: string;
      unit: string;
      unitName: string | null;
      unitFactor: string | null;
      unitQuantity: string | null;
      systemQuantity: Prisma.Decimal;
      countedQuantity: Prisma.Decimal;
      varianceQuantity: Prisma.Decimal;
      unitCost: Prisma.Decimal;
      varianceValue: Prisma.Decimal;
      notes: string | null;
    }> = [];

    for (const document of documents) {
      for (const line of document.lines) {
        // `quantity` is the movement that brings the ledger to the counted
        // figure, so it *is* the variance; `countedQuantity` is what a person
        // wrote down when the count was entered.
        const variance = line.quantity;
        const sessionId = (document as { stockTakeSessionId?: string | null }).stockTakeSessionId;
        const fromSession = sessionId
          ? countedBySession.get(`${sessionId}|${line.itemId}|${(line as { batchId?: string | null }).batchId ?? ''}|${(line as { storageLocationId?: string | null }).storageLocationId ?? ''}`)
          : undefined;
        const counted = line.countedQuantity ?? fromSession ?? variance;
        const system = counted.minus(variance);
        rows.push({
          documentId: document.id,
          documentNumber: document.documentNumber,
          documentDate: document.documentDate.toISOString().slice(0, 10),
          branchCode: document.branch.code,
          warehouseCode: document.toWarehouse?.code ?? null,
          itemCode: line.item.code,
          itemNameEn: line.item.nameEn,
          itemNameAr: line.item.nameAr,
          unit: line.item.unit,
          unitName: line.unitName ?? null,
          unitFactor: line.unitFactor ? line.unitFactor.toFixed(6) : null,
          unitQuantity: line.unitQuantity ? line.unitQuantity.toFixed(4) : null,
          systemQuantity: system,
          countedQuantity: counted,
          varianceQuantity: variance,
          unitCost: line.unitCost,
          varianceValue: variance.mul(line.unitCost),
          notes: line.notes ?? null,
        });
      }
    }

    const zero = new Prisma.Decimal(0);
    let shortageQuantity = zero;
    let surplusQuantity = zero;
    let shortageValue = zero;
    let surplusValue = zero;
    for (const row of rows) {
      if (row.varianceQuantity.isNegative()) {
        shortageQuantity = shortageQuantity.plus(row.varianceQuantity.abs());
        shortageValue = shortageValue.plus(row.varianceValue.abs());
      } else if (row.varianceQuantity.greaterThan(0)) {
        surplusQuantity = surplusQuantity.plus(row.varianceQuantity);
        surplusValue = surplusValue.plus(row.varianceValue);
      }
    }

    return {
      rows: rows.map((row) => ({
        documentId: row.documentId,
        documentNumber: row.documentNumber,
        documentDate: row.documentDate,
        branchCode: row.branchCode,
        warehouseCode: row.warehouseCode,
        itemCode: row.itemCode,
        itemNameEn: row.itemNameEn,
        itemNameAr: row.itemNameAr,
        unit: row.unit,
        unitName: row.unitName,
        unitFactor: row.unitFactor,
        unitQuantity: row.unitQuantity,
        systemQuantity: row.systemQuantity.toFixed(MONEY_SCALE),
        countedQuantity: row.countedQuantity.toFixed(MONEY_SCALE),
        varianceQuantity: row.varianceQuantity.toFixed(MONEY_SCALE),
        // A variance value is a cost: withheld entirely from a caller who may
        // not read costs, so no total can be inferred from a row.
        unitCost: mayReadCost ? row.unitCost.toFixed(MONEY_SCALE) : null,
        varianceValue: mayReadCost ? row.varianceValue.toFixed(MONEY_SCALE) : null,
        notes: row.notes,
      })),
      totals: {
        documents: documents.length,
        lines: rows.length,
        shortageQuantity: shortageQuantity.toFixed(MONEY_SCALE),
        surplusQuantity: surplusQuantity.toFixed(MONEY_SCALE),
        shortageValue: mayReadCost ? shortageValue.toFixed(MONEY_SCALE) : null,
        surplusValue: mayReadCost ? surplusValue.toFixed(MONEY_SCALE) : null,
        netValue: mayReadCost ? surplusValue.minus(shortageValue).toFixed(MONEY_SCALE) : null,
      },
    };
  }
}
