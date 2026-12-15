import { Prisma } from '@prisma/client';

import { CostAdjustmentsService } from './cost-adjustments.service';

const D = (value: string | number) => new Prisma.Decimal(value);
const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE = '33333333-3333-4333-8333-333333333333';
const ITEM = '44444444-4444-4444-8444-444444444444';
const USER = '55555555-5555-4555-8555-555555555555';

/// A shelf that behaves like the real one: `post` moves the value, and the
/// next `position` reads what it wrote. A cost adjustment is exactly the case
/// where the quantity must not move while the value does, so a ledger that
/// answered from a frozen figure would prove nothing.
function shelfLedger(quantity: string, value: string) {
  const book = { quantity: D(quantity), value: D(value) };
  return {
    book,
    position: jest.fn(async () => ({
      quantity: book.quantity,
      value: book.value,
      unitCost: book.quantity.isZero() ? D(0) : book.value.div(book.quantity),
    })),
    post: jest.fn(async (_tx: unknown, posting: { quantity: string | number; value: string | number }) => {
      book.quantity = book.quantity.plus(D(posting.quantity));
      book.value = book.value.plus(D(posting.value));
      return {
        quantity: book.quantity,
        value: book.value,
        unitCost: book.quantity.isZero() ? D(0) : book.value.div(book.quantity),
      };
    }),
  };
}

function makeService(options: { quantity?: string; value?: string } = {}) {
  const ledger = shelfLedger(options.quantity ?? '10', options.value ?? '500');
  const tx: Record<string, any> = {
    itemCostHistory: { create: jest.fn(async () => ({})) },
    stockMovement: { create: jest.fn(async () => ({})) },
  };
  const prisma = {
    warehouse: {
      findFirst: jest.fn(async () => ({
        id: WAREHOUSE,
        code: 'WH-1',
        nameAr: 'المخزن الرئيسي',
        nameEn: 'Main warehouse',
        branchId: BRANCH,
      })),
    },
    item: {
      findFirst: jest.fn(async () => ({
        id: ITEM,
        code: 'IT-1',
        nameAr: 'صنف',
        nameEn: 'Item',
        unit: 'قطعة',
      })),
    },
    itemCostHistory: { findMany: jest.fn(async () => []) },
    $transaction: jest.fn(async (work: (client: unknown) => unknown) => work(tx)),
  };
  const posting = {
    post: jest.fn(async (..._args: unknown[]) => ({ id: 'journal-1', entryNumber: 'JE-2026-0009' })),
  };
  const accounts = {
    resolve: jest.fn(async () => ({ inventory: 'acc-inventory', inventoryDifference: 'acc-difference' })),
  };
  const numbers = { next: jest.fn(async () => 'CA-2026-0001') };
  const audit = { recordRequired: jest.fn(async (..._args: unknown[]) => undefined) };
  const service = new CostAdjustmentsService(
    prisma as never,
    ledger as never,
    posting as never,
    accounts as never,
    numbers as never,
    audit as never,
  );
  return { service, ledger, tx, prisma, posting, accounts, numbers, audit };
}

describe('cost adjustment on a shelf', () => {
  it('shows what the shelf holds before anything is changed', async () => {
    const { service } = makeService({ quantity: '10', value: '500' });

    const preview = await service.preview(COMPANY, WAREHOUSE, ITEM);

    expect(preview.quantity).toBe('10.0000');
    expect(preview.value).toBe('500.0000');
    expect(preview.unitCost).toBe('50.000000');
    expect(preview.averageCost).toBe('50.000000');
    expect(preview.item.code).toBe('IT-1');
  });

  it('raises the cost and puts the difference on the inventory difference account', async () => {
    const { service, ledger, tx, posting, audit } = makeService({ quantity: '10', value: '500' });

    const result = await service.post(COMPANY, USER, {
      warehouseId: WAREHOUSE,
      itemId: ITEM,
      newUnitCost: 60,
      reason: 'سعر الشراء الحقيقي 60',
    });

    // The units did not move; only what they are worth.
    expect(ledger.post).toHaveBeenCalledTimes(1);
    expect(String(ledger.post.mock.calls[0][1].quantity)).toBe('0');
    expect(String(ledger.post.mock.calls[0][1].value)).toBe('100');
    expect(result.quantity).toBe('10.0000');
    expect(result.valueBefore).toBe('500.0000');
    expect(result.valueAfter).toBe('600.0000');
    expect(result.difference).toBe('100.0000');
    expect(result.unitCostAfter).toBe('60.000000');

    const entry = (posting.post.mock.calls as unknown as Array<[unknown, any]>)[0][1];
    expect(entry.sourceType).toBe('INVENTORY_COST_ADJUSTMENT');
    expect(entry.lines[0]).toMatchObject({ accountId: 'acc-inventory' });
    expect(String(entry.lines[0].debit)).toBe('100');
    expect(entry.lines[1]).toMatchObject({ accountId: 'acc-difference' });
    expect(String(entry.lines[1].credit)).toBe('100');

    expect(tx.itemCostHistory.create).toHaveBeenCalledTimes(1);
    // The revaluation leaves a movement behind it, with no quantity: without
    // one the shelf stops equalling the movements that built it.
    expect(tx.stockMovement.create).toHaveBeenCalledTimes(1);
    expect(tx.stockMovement.create.mock.calls[0][0].data).toMatchObject({
      direction: 'IN',
      referenceType: 'INVENTORY_COST_ADJUSTMENT',
      referenceNumber: 'CA-2026-0001',
    });
    expect(String(tx.stockMovement.create.mock.calls[0][0].data.quantity)).toBe('0');
    expect(String(tx.stockMovement.create.mock.calls[0][0].data.totalCost)).toBe('100');
    expect(audit.recordRequired).toHaveBeenCalledTimes(1);
    expect((audit.recordRequired.mock.calls as unknown as Array<[any]>)[0][0]).toMatchObject({
      action: 'ADJUST_ITEM_COST',
      entity: 'warehouse_stock_balances',
    });
  });

  it('lowers the cost and reverses the two accounts', async () => {
    const { service, posting } = makeService({ quantity: '10', value: '500' });

    const result = await service.post(COMPANY, USER, {
      warehouseId: WAREHOUSE,
      itemId: ITEM,
      newUnitCost: 40,
      reason: 'تكلفة قديمة كانت غلط',
    });

    expect(result.difference).toBe('-100.0000');
    const entry = (posting.post.mock.calls as unknown as Array<[unknown, any]>)[0][1];
    expect(entry.lines[0]).toMatchObject({ accountId: 'acc-difference' });
    expect(String(entry.lines[0].debit)).toBe('100');
    expect(entry.lines[1]).toMatchObject({ accountId: 'acc-inventory' });
    expect(String(entry.lines[1].credit)).toBe('100');
  });

  it('refuses an empty shelf: there is no cost to adjust', async () => {
    const { service, ledger } = makeService({ quantity: '0', value: '0' });

    await expect(
      service.post(COMPANY, USER, { warehouseId: WAREHOUSE, itemId: ITEM, newUnitCost: 60, reason: 'x' }),
    ).rejects.toMatchObject({ response: { code: 'COST_ADJUST_NO_STOCK' } });
    expect(ledger.post).not.toHaveBeenCalled();
  });

  it('refuses a cost that is already the shelf cost', async () => {
    const { service, ledger } = makeService({ quantity: '10', value: '500' });

    await expect(
      service.post(COMPANY, USER, { warehouseId: WAREHOUSE, itemId: ITEM, newUnitCost: 50, reason: 'x' }),
    ).rejects.toMatchObject({ response: { code: 'COST_ADJUST_NO_CHANGE' } });
    expect(ledger.post).not.toHaveBeenCalled();
  });

  it('refuses a missing reason and a negative cost', async () => {
    const { service } = makeService();

    await expect(
      service.post(COMPANY, USER, { warehouseId: WAREHOUSE, itemId: ITEM, newUnitCost: 60, reason: '  ' }),
    ).rejects.toMatchObject({ response: { code: 'COST_ADJUST_REASON_REQUIRED' } });
    await expect(
      service.post(COMPANY, USER, { warehouseId: WAREHOUSE, itemId: ITEM, newUnitCost: -1, reason: 'x' }),
    ).rejects.toMatchObject({ response: { code: 'COST_ADJUST_INVALID_COST' } });
  });

  it('refuses an id that is not a uuid before it reaches the database', async () => {
    const { service, prisma } = makeService();

    await expect(service.preview(COMPANY, 'WH-1', ITEM)).rejects.toMatchObject({
      response: { code: 'COST_ADJUST_INVALID_ID' },
    });
    expect(prisma.warehouse.findFirst).not.toHaveBeenCalled();
  });

  it('lists the adjustments already made on the shelf', async () => {
    const { service, prisma } = makeService();
    (prisma.itemCostHistory.findMany as jest.Mock).mockResolvedValue([
      {
        id: 'h1',
        occurredAt: new Date('2026-12-09T00:00:00.000Z'),
        valueIn: D('100'),
        quantityAfter: D('10'),
        valueAfter: D('600'),
        unitCostAfter: D('60'),
        createdAt: new Date('2026-12-09T09:00:00.000Z'),
        createdBy: USER,
      },
    ]);

    const rows = await service.history(COMPANY, WAREHOUSE, ITEM);

    expect(rows).toEqual([
      {
        id: 'h1',
        date: '2026-12-09',
        difference: '100.0000',
        quantityAfter: '10.0000',
        valueAfter: '600.0000',
        unitCostAfter: '60.000000',
        createdAt: '2026-12-09T09:00:00.000Z',
        createdBy: USER,
      },
    ]);
  });
});
