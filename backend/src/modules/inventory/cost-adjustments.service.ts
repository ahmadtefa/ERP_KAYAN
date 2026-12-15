import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, StockDirection } from '@prisma/client';

import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { StockLedgerService } from '../../common/warehouse/stock-ledger.service';
import { AccountMapService } from '../accounting/account-map.service';
import { DocumentNumberService } from '../accounting/document-number.service';
import { PostingService } from '../accounting/posting.service';

const MONEY_SCALE = 4;
const COST_SCALE = 6;
/// What a cost adjustment writes into `item_cost_history`, so the screen can
/// list the adjustments it made without a table of its own.
const SOURCE = 'INVENTORY_COST_ADJUSTMENT';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CostAdjustmentInput {
  warehouseId: string;
  itemId: string;
  /// The cost one unit should carry from now on.
  newUnitCost: string | number;
  reason: string;
  /// The day the new cost takes effect. Today when omitted.
  date?: string;
}

/// Changing what a shelf's stock is worth, without moving any of it.
///
/// A warehouse can hold 10 units worth 500 (average 50) when the truth is 40
/// each. Nothing was bought or sold, so no issue or receipt can express it:
/// the quantity is right and only the price is wrong. This is the document
/// that fixes the price alone. It writes the difference to the inventory
/// difference account, leaves every quantity untouched, and records the before
/// and after in the audit trail, because a figure that moves money with no
/// goods behind it is the one a reviewer will ask about.
@Injectable()
export class CostAdjustmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: StockLedgerService,
    private readonly posting: PostingService,
    private readonly accounts: AccountMapService,
    private readonly numbers: DocumentNumberService,
    private readonly audit: AuditService,
  ) {}

  /// What the shelf holds and what it is worth, before anything is changed.
  async preview(companyId: string, warehouseId: string, itemId: string) {
    const { warehouse, item } = await this.target(companyId, warehouseId, itemId);
    const position = await this.ledger.position(this.prisma as unknown as Prisma.TransactionClient, {
      companyId,
      branchId: warehouse.branchId,
      warehouseId: warehouse.id,
      itemId: item.id,
    });
    return {
      warehouse: { id: warehouse.id, code: warehouse.code, nameAr: warehouse.nameAr, nameEn: warehouse.nameEn },
      item: { id: item.id, code: item.code, nameAr: item.nameAr, nameEn: item.nameEn, unit: item.unit },
      quantity: position.quantity.toFixed(MONEY_SCALE),
      value: position.value.toFixed(MONEY_SCALE),
      unitCost: position.unitCost.toFixed(COST_SCALE),
      /// The same three figures under the second name the screen prints them
      /// by, so a reader does not have to map «متوسط التكلفة» onto `unitCost`.
      averageCost: position.unitCost.toFixed(COST_SCALE),
    };
  }

  /// The adjustments already made on this shelf, newest first.
  async history(companyId: string, warehouseId: string, itemId: string, take = 50) {
    await this.target(companyId, warehouseId, itemId);
    const rows = await this.prisma.itemCostHistory.findMany({
      where: { companyId, warehouseId, itemId, sourceType: SOURCE },
      orderBy: [{ occurredAt: 'desc' }, { createdAt: 'desc' }],
      take: Math.min(Math.max(take, 1), 200),
      select: {
        id: true,
        occurredAt: true,
        valueIn: true,
        quantityAfter: true,
        valueAfter: true,
        unitCostAfter: true,
        createdAt: true,
        createdBy: true,
      },
    });
    return rows.map((row) => ({
      id: row.id,
      date: row.occurredAt.toISOString().slice(0, 10),
      difference: row.valueIn.toFixed(MONEY_SCALE),
      quantityAfter: row.quantityAfter.toFixed(MONEY_SCALE),
      valueAfter: row.valueAfter.toFixed(MONEY_SCALE),
      unitCostAfter: row.unitCostAfter.toFixed(COST_SCALE),
      createdAt: row.createdAt.toISOString(),
      createdBy: row.createdBy,
    }));
  }

  async post(companyId: string, userId: string, input: CostAdjustmentInput) {
    const { warehouse, item } = await this.target(companyId, input.warehouseId, input.itemId);
    const reason = (input.reason ?? '').trim();
    if (!reason) {
      throw new BadRequestException({
        code: 'COST_ADJUST_REASON_REQUIRED',
        message: 'اكتب سبب تسوية التكلفة. / Write the reason for the cost adjustment.',
      });
    }
    let newCost: Prisma.Decimal;
    try {
      newCost = new Prisma.Decimal(input.newUnitCost ?? '');
    } catch {
      throw new BadRequestException({
        code: 'COST_ADJUST_INVALID_COST',
        message: 'التكلفة الجديدة لازم تكون رقم. / The new cost must be a number.',
      });
    }
    if (!newCost.isFinite() || newCost.isNegative()) {
      throw new BadRequestException({
        code: 'COST_ADJUST_INVALID_COST',
        message: 'التكلفة الجديدة لازم تكون رقم صفر أو أكبر. / The new cost must be zero or more.',
      });
    }
    const date = this.day(input.date);
    const target = {
      companyId,
      branchId: warehouse.branchId,
      warehouseId: warehouse.id,
      itemId: item.id,
    };

    return this.prisma.$transaction(async (tx) => {
      // The shelf is locked before it is read: a cost written against a figure
      // that moved in between would price the wrong quantity.
      const before = await this.ledger.position(tx, target, { forUpdate: true });
      if (before.quantity.isZero()) {
        throw new BadRequestException({
          code: 'COST_ADJUST_NO_STOCK',
          message: `مفيش رصيد للصنف ${item.code} في المخزن ${warehouse.code}، فمفيش تكلفة تتظبط. سجّل الرصيد الأول (إذن إضافة) وبعدها ظبط التكلفة. / There is no stock of ${item.code} in ${warehouse.code}, so there is no cost to adjust. Record the stock first, then adjust its cost.`,
          params: { itemCode: item.code, warehouseCode: warehouse.code },
        });
      }
      const newValue = before.quantity.mul(newCost).toDecimalPlaces(MONEY_SCALE);
      const difference = newValue.minus(before.value).toDecimalPlaces(MONEY_SCALE);
      if (difference.isZero()) {
        throw new BadRequestException({
          code: 'COST_ADJUST_NO_CHANGE',
          message: `التكلفة الحالية ${before.unitCost.toFixed(COST_SCALE)} بالفعل، فمفيش فرق يتسجل. / The cost is already ${before.unitCost.toFixed(COST_SCALE)}, so there is nothing to adjust.`,
          params: { unitCost: before.unitCost.toFixed(COST_SCALE) },
        });
      }

      const documentNumber = await this.numbers.next(tx, companyId, 'INVENTORY_COST_ADJUSTMENT', 'CA');
      // Quantity zero, value moved: the shelf keeps its units and changes what
      // they are worth, and the branch roll-up follows in the same statement.
      await this.ledger.post(tx, { ...target, quantity: 0, value: difference });

      // The value change gets a movement of its own, carrying no quantity. The
      // shelf balance must equal the movements that built it: a balance that
      // moved with nothing behind it is exactly what the reconciliation centre
      // reports as an inventory difference it cannot explain, and the centre
      // was right to — until this row existed, the revaluation had no history.
      await tx.stockMovement.create({
        data: {
          companyId,
          branchId: warehouse.branchId,
          warehouseId: warehouse.id,
          itemId: item.id,
          movementDate: date,
          direction: difference.greaterThan(0) ? StockDirection.IN : StockDirection.OUT,
          quantity: new Prisma.Decimal(0),
          unitCost: new Prisma.Decimal(0),
          totalCost: difference.abs().toDecimalPlaces(MONEY_SCALE),
          referenceType: SOURCE,
          referenceId: item.id,
          referenceNumber: documentNumber,
          createdBy: userId,
        },
      });

      const accounts = await this.accounts.resolve(tx, companyId, ['inventory', 'inventoryDifference']);
      const up = difference.greaterThan(0);
      const amount = difference.abs();
      const label = `${item.code} ${item.nameAr || item.nameEn} — ${warehouse.code}`;
      const journal = await this.posting.post(tx, {
        companyId,
        branchId: warehouse.branchId,
        userId,
        entryDate: date,
        description: `Cost adjustment ${documentNumber}: ${label}`,
        sourceType: SOURCE,
        sourceId: item.id,
        sourceNumber: documentNumber,
        lines: [
          {
            accountId: up ? accounts.inventory : accounts.inventoryDifference,
            debit: amount,
            description: `${up ? 'رفع' : 'تخفيض'} تكلفة ${label}`,
          },
          {
            accountId: up ? accounts.inventoryDifference : accounts.inventory,
            credit: amount,
            description: `${up ? 'رفع' : 'تخفيض'} تكلفة ${label}`,
          },
        ],
      });

      const after = await this.ledger.position(tx, target);
      await tx.itemCostHistory.create({
        data: {
          companyId,
          branchId: warehouse.branchId,
          warehouseId: warehouse.id,
          itemId: item.id,
          occurredAt: date,
          quantityIn: new Prisma.Decimal(0),
          valueIn: difference,
          quantityAfter: after.quantity,
          valueAfter: after.value,
          unitCostAfter: after.unitCost,
          sourceType: SOURCE,
          sourceId: item.id,
          createdBy: userId,
        },
      });

      await this.audit.recordRequired(
        {
          companyId,
          userId,
          action: 'ADJUST_ITEM_COST',
          entity: 'warehouse_stock_balances',
          entityId: `${warehouse.id}:${item.id}`,
          before: {
            documentNumber,
            quantity: before.quantity.toFixed(MONEY_SCALE),
            value: before.value.toFixed(MONEY_SCALE),
            unitCost: before.unitCost.toFixed(COST_SCALE),
          },
          after: {
            quantity: after.quantity.toFixed(MONEY_SCALE),
            value: after.value.toFixed(MONEY_SCALE),
            unitCost: after.unitCost.toFixed(COST_SCALE),
            difference: difference.toFixed(MONEY_SCALE),
            reason,
            journalEntryId: journal.id,
            journalEntryNumber: journal.entryNumber,
          },
        },
        tx,
      );

      return {
        documentNumber,
        journalEntryId: journal.id,
        journalEntryNumber: journal.entryNumber,
        date: date.toISOString().slice(0, 10),
        quantity: after.quantity.toFixed(MONEY_SCALE),
        valueBefore: before.value.toFixed(MONEY_SCALE),
        valueAfter: after.value.toFixed(MONEY_SCALE),
        unitCostBefore: before.unitCost.toFixed(COST_SCALE),
        unitCostAfter: after.unitCost.toFixed(COST_SCALE),
        difference: difference.toFixed(MONEY_SCALE),
        reason,
      };
    });
  }

  private day(value?: string): Date {
    if (!value) return new Date();
    const parsed = new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException({
        code: 'COST_ADJUST_INVALID_DATE',
        message: 'التاريخ غير صحيح. / The date is not valid.',
      });
    }
    return parsed;
  }

  private async target(companyId: string, warehouseId: string, itemId: string) {
    // A malformed id would reach the uuid column as a database error; it is
    // the caller's mistake and is refused as one.
    if (!UUID.test(warehouseId ?? '') || !UUID.test(itemId ?? '')) {
      throw new BadRequestException({
        code: 'COST_ADJUST_INVALID_ID',
        message: 'اختار المخزن والصنف من القوايم. / Choose the warehouse and the item from the lists.',
      });
    }
    const [warehouse, item] = await Promise.all([
      this.prisma.warehouse.findFirst({
        where: { id: warehouseId, companyId, deletedAt: null },
        select: { id: true, code: true, nameAr: true, nameEn: true, branchId: true },
      }),
      this.prisma.item.findFirst({
        where: { id: itemId, companyId, deletedAt: null },
        select: { id: true, code: true, nameAr: true, nameEn: true, unit: true },
      }),
    ]);
    if (!warehouse) {
      throw new NotFoundException({
        code: 'COST_ADJUST_WAREHOUSE_MISSING',
        message: 'المخزن غير موجود. / The warehouse does not exist.',
      });
    }
    if (!item) {
      throw new NotFoundException({
        code: 'COST_ADJUST_ITEM_MISSING',
        message: 'الصنف غير موجود. / The item does not exist.',
      });
    }
    return { warehouse, item };
  }
}
