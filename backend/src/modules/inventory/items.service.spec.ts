import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { ItemsService } from './items.service';

const item = {
  id: 'item-1',
  companyId: 'company-1',
  code: 'OPEN1',
  nameEn: 'Opening item',
  nameAr: 'صنف افتتاحي',
  unit: 'piece',
  barcode: null,
  salePrice: new Prisma.Decimal(0),
  purchasePrice: new Prisma.Decimal(0),
  reorderLevel: new Prisma.Decimal(0),
  taxRate: null,
  isStockTracked: true,
  isActive: true,
  categoryId: null,
  notes: null,
  createdAt: new Date('2026-10-19T00:00:00Z'),
};

function build() {
  const tx = {
    openingBalance: { findFirst: jest.fn().mockResolvedValue(null) },
    item: {
      create: jest.fn().mockResolvedValue(item),
      findFirst: jest.fn(async () => item),
      // The claim a save makes when the editor sent expectedUpdatedAt.
      updateMany: jest.fn(async () => ({ count: 1 })),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...item, ...data })),
    },
    // Every new item gets a factor-1 base unit row in the same transaction.
    itemUnit: { create: jest.fn().mockResolvedValue({}) },
    stockMovement: { create: jest.fn().mockResolvedValue({}) },
    stockBalance: { upsert: jest.fn().mockResolvedValue({}) },
    storageLocation: { findFirst: jest.fn().mockResolvedValue(null) },
    // companyToday reads the company timezone inside the transaction.
    $queryRaw: jest.fn(async () => [{ timezone: 'Africa/Cairo' }]),
    warehouse: {
      findMany: jest.fn().mockResolvedValue([{ id: 'warehouse-1', code: 'W1', nameEn: 'Main', nameAr: 'رئيسي' }]),
      findFirst: jest.fn().mockResolvedValue({ id: 'warehouse-1' }),
    },
  };
  const prisma = {
  itemUnit: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
    item: { findFirst: jest.fn().mockResolvedValue(null) },
    stockMovement: { count: jest.fn(async () => 0) },
    stockBalance: { findFirst: jest.fn(async () => null) },
    stockDocumentLine: { count: jest.fn(async () => 0) },
    salesInvoiceLine: { count: jest.fn(async () => 0) },
    purchaseInvoiceLine: { count: jest.fn(async () => 0) },
    // Every other place a quantity is written in the base unit: the base-unit
    // guard counts them too, so the mock has to answer for them.
    stockTransferLine: { count: jest.fn(async () => 0) },
    stockTakeLine: { count: jest.fn(async () => 0) },
    openingBalanceLine: { count: jest.fn(async () => 0) },
    quotationLine: { count: jest.fn(async () => 0) },
    salesOrderLine: { count: jest.fn(async () => 0) },
    purchaseOrderLine: { count: jest.fn(async () => 0) },
    itemBatch: { count: jest.fn(async () => 0) },
    $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  const accounts = {
    resolve: jest.fn().mockResolvedValue({
      inventory: 'account-inventory',
      openingBalanceEquity: 'account-equity',
    }),
  };
  const posting = { post: jest.fn().mockResolvedValue({ id: 'entry-1' }) };
  const warehouses = { resolve: jest.fn().mockResolvedValue('warehouse-1') };
  const ledger = { post: jest.fn(async () => undefined), position: jest.fn(async () => ({ quantity: new Prisma.Decimal(0), value: new Prisma.Decimal(0), unitCost: new Prisma.Decimal(0) })) };
  const service = new ItemsService(
    prisma as any,
    { record: jest.fn().mockResolvedValue(undefined) } as any,
    accounts as any,
    posting as any,
    warehouses as any, ledger as any);
  return { service, prisma, tx, accounts, posting, warehouses, ledger };
}

describe('ItemsService opening stock', () => {
  it('stores an omitted catalogue purchase price as unknown, not zero', async () => {
    const { service, tx } = build();
    await service.create('company-1', 'user-1', {
      code: 'NO-PRICE',
      nameEn: 'Unpriced item',
      nameAr: 'صنف بلا سعر',
    });
    expect(tx.item.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ purchasePrice: null }),
      }),
    );
  });

  it('writes stock, balance and a balanced opening entry with the item', async () => {
    const { service, prisma, tx, posting, ledger } = build();

    const created = await service.create(
      'company-1',
      'user-1',
      {
        code: 'OPEN1',
        nameEn: 'Opening item',
        nameAr: 'صنف افتتاحي',
        openingQuantity: '5',
        openingUnitCost: '10',
      },
      'branch-1',
    );

    expect(created.code).toBe('OPEN1');
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.stockMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        companyId: 'company-1',
        branchId: 'branch-1',
        itemId: 'item-1',
        direction: 'IN',
        quantity: expect.any(Prisma.Decimal),
        unitCost: expect.any(Prisma.Decimal),
        totalCost: expect.any(Prisma.Decimal),
        referenceType: 'ITEM_OPENING_STOCK',
      }),
    });
    const quantity = (
      tx.stockMovement.create.mock.calls[0][0].data.quantity as Prisma.Decimal
    ).toFixed(4);
    const total = (
      tx.stockMovement.create.mock.calls[0][0].data.totalCost as Prisma.Decimal
    ).toFixed(4);
    expect(quantity).toBe('5.0000');
    expect(total).toBe('50.0000');
    // The branch balance and the warehouse book are written by the ledger.
    expect(ledger.post).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        companyId: 'company-1',
        branchId: 'branch-1',
        itemId: 'item-1',
        quantity: expect.any(Prisma.Decimal),
        value: expect.any(Prisma.Decimal),
      }),
    );
    expect(((ledger.post.mock.calls[0] as unknown[])[1] as { quantity: Prisma.Decimal }).quantity.toFixed(4)).toBe('5.0000');
    expect(((ledger.post.mock.calls[0] as unknown[])[1] as { value: Prisma.Decimal }).value.toFixed(4)).toBe('50.0000');
    expect(posting.post).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        branchId: 'branch-1',
        sourceType: 'OPENING_BALANCE',
        lines: [
          expect.objectContaining({
            accountId: 'account-inventory',
            debit: expect.any(Prisma.Decimal),
          }),
          expect.objectContaining({
            accountId: 'account-equity',
            credit: expect.any(Prisma.Decimal),
          }),
        ],
      }),
    );
  });

  it('puts item opening stock on the chosen shelf of the branch warehouse', async () => {
    const { service, tx } = build();
    tx.storageLocation.findFirst.mockResolvedValue({ code: 'A-01', isActive: true, warehouseId: 'warehouse-1' });
    await service.create('company-1', 'user-1', {
      code: 'SHELF1', nameEn: 'Shelf item', nameAr: 'صنف', openingQuantity: '5', openingUnitCost: '10',
      openingStorageLocationId: 'loc-1',
    }, 'branch-1');
    expect(tx.stockMovement.create.mock.calls[0][0].data.storageLocationId).toBe('loc-1');
  });

  it('refuses an opening shelf of another warehouse', async () => {
    const { service, tx } = build();
    tx.storageLocation.findFirst.mockResolvedValue({ code: 'A-01', isActive: true, warehouseId: 'other' });
    await expect(service.create('company-1', 'user-1', {
      code: 'SHELF3', nameEn: 'Shelf item', nameAr: 'صنف', openingQuantity: '5', openingUnitCost: '10',
      openingStorageLocationId: 'loc-1',
    }, 'branch-1')).rejects.toThrow(/A-01.*مخزنًا آخر/s);
    expect(tx.stockMovement.create).not.toHaveBeenCalled();
  });

  it('refuses an inactive opening shelf with the location, the fix, and writes nothing', async () => {
    const { service, tx } = build();
    tx.storageLocation.findFirst.mockResolvedValue({ code: 'A-01', isActive: false, warehouseId: 'w' });
    await expect(
      service.create('company-1', 'user-1', {
        code: 'SHELF2', nameEn: 'Shelf item', nameAr: 'صنف', openingQuantity: '5', openingUnitCost: '10',
        openingStorageLocationId: 'loc-1',
      }, 'branch-1'),
    ).rejects.toThrow(/A-01.*غير مفعّل/s);
    expect(tx.stockMovement.create).not.toHaveBeenCalled();
  });

  it('refuses half an opening stock pair before writing anything', async () => {
    const { service, prisma } = build();

    await expect(
      service.create(
        'company-1',
        'user-1',
        {
          code: 'OPEN1',
          nameEn: 'Opening item',
          nameAr: 'صنف',
          openingQuantity: '5',
        },
        'branch-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses an opening quantity on a non-stock item', async () => {
    const { service, prisma } = build();

    await expect(
      service.create(
        'company-1',
        'user-1',
        {
          code: 'SERVICE1',
          nameEn: 'Service',
          nameAr: 'خدمة',
          isStockTracked: false,
          openingQuantity: '1',
          openingUnitCost: '10',
        },
        'branch-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses to add item opening stock when the branch already has an opening document', async () => {
    const { service, tx } = build();
    tx.openingBalance.findFirst.mockResolvedValue({ documentNumber: 'OB-000001' });

    await expect(
      service.create(
        'company-1',
        'user-1',
        {
          code: 'OPEN1',
          nameEn: 'Opening item',
          nameAr: 'صنف',
          openingQuantity: '5',
          openingUnitCost: '10',
        },
        'branch-1',
      ),
    ).rejects.toThrow(/already has an opening balance \(OB-000001\)/);
    expect(tx.item.create).not.toHaveBeenCalled();
  });
});


describe('base unit preservation', () => {
  it('rejects renaming the base unit of an item that has already moved, before any write', async () => {
    const { service, prisma } = build();
    prisma.item.findFirst.mockResolvedValue(item as never);
    // A single recorded movement is enough: every stored quantity was counted
    // in the old unit, so the rename would re-read them as something else.
    prisma.stockMovement.count.mockResolvedValue(1 as never);
    await expect(service.update('company-1', 'user-1', 'item-1', { unit: 'carton' }))
      .rejects.toThrow(/cannot be renamed/);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('item edit guards', () => {
  it('refuses to deactivate through the edit form while stock is on hand', async () => {
    const { service, prisma } = build();
    prisma.item.findFirst.mockResolvedValue(item as never);
    (prisma.stockBalance as any).findMany = jest.fn(async () => [{ quantity: new Prisma.Decimal(3) }]);
    await expect(service.update('company-1', 'user-1', 'item-1', { isActive: false }))
      .rejects.toMatchObject({ response: { code: 'ITEM_HAS_STOCK' } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses a category from another company', async () => {
    const { service, prisma } = build();
    prisma.item.findFirst.mockResolvedValue(item as never);
    (prisma as any).itemCategory = { findFirst: jest.fn(async () => null) };
    await expect(service.update('company-1', 'user-1', 'item-1', { categoryId: 'other' }))
      .rejects.toMatchObject({ response: { code: 'ITEM_CATEGORY_INVALID' } });
  });

  it('refuses changing stock tracking when stock records exist', async () => {
    const { service, prisma } = build();
    prisma.item.findFirst.mockResolvedValue(item as never);
    (prisma.stockBalance.findFirst as any).mockResolvedValue({ quantity: new Prisma.Decimal(0) });
    await expect(service.update('company-1', 'user-1', 'item-1', { isStockTracked: false }))
      .rejects.toMatchObject({ response: { code: 'ITEM_TRACKING_LOCKED' } });
  });
});

describe('item edit against a newer edit', () => {
  it('refuses a save whose loaded updatedAt no longer matches, and writes nothing', async () => {
    const { service, prisma, tx } = build();
    prisma.item.findFirst.mockResolvedValue(item as never);
    (tx.item.updateMany as jest.Mock).mockResolvedValueOnce({ count: 0 });
    await expect(
      service.update('company-1', 'user-1', 'item-1', { nameEn: 'New', expectedUpdatedAt: '2026-10-19T00:00:00.000Z' }),
    ).rejects.toMatchObject({ response: { code: 'ITEM_CHANGED_RELOAD' } });
    expect(tx.item.update).not.toHaveBeenCalled();
  });

  it('claims the row on the loaded updatedAt and saves when it matches', async () => {
    const { service, prisma, tx } = build();
    prisma.item.findFirst.mockResolvedValue(item as never);
    await service.update('company-1', 'user-1', 'item-1', { nameEn: 'New', expectedUpdatedAt: '2026-10-19T00:00:00.000Z' });
    const where = (tx.item.updateMany as jest.Mock).mock.calls[0][0].where;
    expect(where.updatedAt.toISOString()).toBe('2026-10-19T00:00:00.000Z');
    expect(tx.item.update).toHaveBeenCalled();
  });

  it('still saves for an older client that sends no token', async () => {
    const { service, prisma, tx } = build();
    prisma.item.findFirst.mockResolvedValue(item as never);
    await service.update('company-1', 'user-1', 'item-1', { nameEn: 'New' });
    expect(tx.item.updateMany).not.toHaveBeenCalled();
    expect(tx.item.update).toHaveBeenCalled();
  });

  it('rejects a malformed token with a field error', async () => {
    const { service, prisma } = build();
    prisma.item.findFirst.mockResolvedValue(item as never);
    await expect(
      service.update('company-1', 'user-1', 'item-1', { nameEn: 'New', expectedUpdatedAt: 'not-a-date' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('ItemsService item type', () => {
  it('stores an item that does not say what it is as GENERAL', async () => {
    const { service, tx } = build();
    await service.create('company-1', 'user-1', {
      code: 'NO-TYPE',
      nameEn: 'Untyped item',
      nameAr: 'صنف بلا نوع',
    });
    expect(tx.item.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ type: 'GENERAL' }),
      }),
    );
  });

  it('stores the type the form chose, in the same words a store is described with', async () => {
    const { service, tx } = build();
    await service.create('company-1', 'user-1', {
      code: 'RAW-1',
      nameEn: 'Raw item',
      nameAr: 'مادة خام',
      type: 'raw',
    });
    expect(tx.item.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ type: 'RAW' }),
      }),
    );
  });

  it('refuses a type it does not know, and says which three it does', async () => {
    const { service, tx } = build();
    await expect(
      service.create('company-1', 'user-1', {
        code: 'BAD-TYPE',
        nameEn: 'Bad item',
        nameAr: 'صنف',
        type: 'SPARE',
      }),
    ).rejects.toMatchObject({ response: { code: 'ITEM_TYPE_INVALID' } });
    expect(tx.item.create).not.toHaveBeenCalled();
  });

  it('returns the type with the item, so a list can show it', () => {
    const { service } = build();
    const view = (service as any).toResponse({ ...item, type: 'FINISHED' });
    expect(view.type).toBe('FINISHED');
  });
});
