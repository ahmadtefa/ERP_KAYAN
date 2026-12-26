import { Prisma } from '@prisma/client';

import { ItemsService } from './items.service';

const item = {
  id: 'item-1',
  companyId: 'company-1',
  code: 'FRAME1',
  nameEn: 'Machine frame',
  nameAr: 'هيكل ماكينة',
  unit: 'piece',
  barcode: null,
  salePrice: new Prisma.Decimal(300),
  purchasePrice: new Prisma.Decimal(200),
  reorderLevel: new Prisma.Decimal(0),
  taxRate: null,
  isStockTracked: true,
  requiresBatch: false,
  isActive: true,
  categoryId: null,
  notes: null,
  createdAt: new Date('2026-12-19T00:00:00Z'),
  units: [],
};

function build() {
  const tx = {
    openingBalance: { findFirst: jest.fn().mockResolvedValue(null) },
    item: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...item, ...data })),
      findFirst: jest.fn(async () => item),
      updateMany: jest.fn(async () => ({ count: 1 })),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...item, ...data })),
    },
    itemUnit: { create: jest.fn().mockResolvedValue({}) },
    stockMovement: { create: jest.fn().mockResolvedValue({}) },
    stockBalance: { upsert: jest.fn().mockResolvedValue({}) },
    storageLocation: { findFirst: jest.fn().mockResolvedValue(null) },
    $queryRaw: jest.fn(async () => [{ timezone: 'Africa/Cairo' }]),
    warehouse: {
      findMany: jest.fn().mockResolvedValue([{ id: 'warehouse-1', code: 'W1', nameEn: 'Main', nameAr: 'رئيسي' }]),
      findFirst: jest.fn().mockResolvedValue({ id: 'warehouse-1' }),
    },
  };
  const prisma = {
    itemUnit: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
    item: {
      // No item carries this code yet, so a create is not refused as a duplicate.
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([item]),
      count: jest.fn(async () => 1),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...item, ...data })),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    stockMovement: { count: jest.fn(async () => 0) },
    stockBalance: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []) },
    // The list asks for the page's on-hand totals in one grouped read; no
    // balance rows here means every item shows 0, which is what this suite
    // is not about.
    $queryRaw: jest.fn(async () => []),
    stockDocumentLine: { count: jest.fn(async () => 0) },
    salesInvoiceLine: { count: jest.fn(async () => 0) },
    purchaseInvoiceLine: { count: jest.fn(async () => 0) },
    stockTransferLine: { count: jest.fn(async () => 0) },
    stockTakeLine: { count: jest.fn(async () => 0) },
    openingBalanceLine: { count: jest.fn(async () => 0) },
    quotationLine: { count: jest.fn(async () => 0) },
    salesOrderLine: { count: jest.fn(async () => 0) },
    purchaseOrderLine: { count: jest.fn(async () => 0) },
    // The lots a batch-tracked item leaves behind. Empty here unless a test says
    // otherwise, and read by the guard that keeps tracking from being switched off
    // while stock is still sitting in a lot.
    itemBatch: { count: jest.fn(async () => 0), findMany: jest.fn(async () => []) },
    // The service uses both forms: a callback for a write, a list for a read.
    $transaction: jest.fn(async (arg: unknown) =>
      typeof arg === 'function' ? (arg as (client: typeof tx) => unknown)(tx) : Promise.all(arg as unknown[]),
    ),
  };
  const accounts = { resolve: jest.fn().mockResolvedValue({ inventory: 'a', openingBalanceEquity: 'b' }) };
  const posting = { post: jest.fn().mockResolvedValue({ id: 'entry-1' }) };
  const warehouses = { resolve: jest.fn().mockResolvedValue('warehouse-1') };
  const ledger = {
    post: jest.fn(async () => undefined),
    position: jest.fn(async () => ({ quantity: new Prisma.Decimal(0), value: new Prisma.Decimal(0), unitCost: new Prisma.Decimal(0) })),
  };
  const service = new ItemsService(
    prisma as any,
    { record: jest.fn().mockResolvedValue(undefined) } as any,
    accounts as any,
    posting as any,
    warehouses as any,
    ledger as any,
  );
  return { service, prisma, tx };
}

describe('lot tracking on the item card', () => {
  it('saves the flag when the card asks for it', async () => {
    const { service, tx } = build();
    await service.create('company-1', 'user-1', {
      code: 'FRAME1',
      nameEn: 'Machine frame',
      nameAr: 'هيكل ماكينة',
      isStockTracked: true,
      requiresBatch: true,
    });
    expect(tx.item.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ requiresBatch: true }) }),
    );
  });

  it('leaves the flag off for a caller that never heard of lots', async () => {
    const { service, tx } = build();
    await service.create('company-1', 'user-1', { code: 'PLAIN1', nameEn: 'Plain', nameAr: 'عادي' });
    expect(tx.item.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ requiresBatch: false }) }),
    );
  });

  it('refuses lot tracking on an item that is not stock-tracked', async () => {
    const { service } = build();
    await expect(
      service.create('company-1', 'user-1', {
        code: 'SERVICE1',
        nameEn: 'Service',
        nameAr: 'خدمة',
        isStockTracked: false,
        requiresBatch: true,
      }),
    ).rejects.toMatchObject({ response: { code: 'ITEM_BATCH_NEEDS_STOCK' } });
  });

  it('answers with the flag on the card and in the list', async () => {
    const { service, prisma } = build();
    prisma.item.findFirst.mockResolvedValue({ ...item, requiresBatch: true } as never);
    prisma.item.findMany.mockResolvedValue([{ ...item, requiresBatch: true }] as never);
    const one = await service.findOne('company-1', 'item-1');
    expect(one.requiresBatch).toBe(true);
    const all = await service.findAll('company-1', {});
    expect(all.items[0].requiresBatch).toBe(true);
  });

  it('turns tracking on from the card', async () => {
    const { service, prisma, tx } = build();
    prisma.item.findFirst.mockResolvedValue(item as never);
    await service.update('company-1', 'user-1', 'item-1', { requiresBatch: true });
    expect(tx.item.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ requiresBatch: true }) }),
    );
  });

  it('refuses to switch tracking off while lots still hold stock', async () => {
    const { service, prisma } = build();
    prisma.item.findFirst.mockResolvedValue({ ...item, requiresBatch: true } as never);
    prisma.itemBatch.findMany.mockResolvedValue([
      { batchNumber: 'LOT-1', remainingQuantity: new Prisma.Decimal(4) },
    ] as never);
    await expect(service.update('company-1', 'user-1', 'item-1', { requiresBatch: false }))
      .rejects.toMatchObject({ response: { code: 'ITEM_LOTS_ON_HAND' } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('switches tracking off once the lots are empty', async () => {
    const { service, prisma, tx } = build();
    prisma.item.findFirst.mockResolvedValue({ ...item, requiresBatch: true } as never);
    prisma.itemBatch.findMany.mockResolvedValue([] as never);
    await service.update('company-1', 'user-1', 'item-1', { requiresBatch: false });
    expect(tx.item.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ requiresBatch: false }) }),
    );
  });
});
