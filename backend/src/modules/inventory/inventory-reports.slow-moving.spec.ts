import { Prisma } from '@prisma/client';

import { InventoryReportsService } from './inventory-reports.service';

const D = (value: string) => new Prisma.Decimal(value);

/// The slow-moving cutoff day (review 456): a movement ON the cutoff day
/// means the item is not slow yet. The analysis report of the same name uses
/// the same day-string rule (`movementDate >= cutoff` keeps an item out), so
/// the two reports name the same items.
describe('the slow-moving cutoff day', () => {
  function balance(itemId: string) {
    return {
      itemId,
      warehouseId: 'w-1',
      quantity: D('3'),
      value: D('30'),
      item: { code: itemId, nameEn: itemId, nameAr: itemId, unit: 'piece' },
      warehouse: { code: 'W1' },
    };
  }

  it('keeps an item that moved on the cutoff day itself out of the list', async () => {
    const days = 90;
    const cutoffDay = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
    const dayBefore = new Date(Date.now() - (days + 1) * 86_400_000).toISOString().slice(0, 10);
    const prisma = {
      warehouseStockBalance: {
        findMany: async () => [balance('i-on-cutoff'), balance('i-before'), balance('i-never')],
      },
      stockMovement: {
        groupBy: async () => [
          { warehouseId: 'w-1', itemId: 'i-on-cutoff', _max: { movementDate: new Date(`${cutoffDay}T10:00:00.000Z`) } },
          { warehouseId: 'w-1', itemId: 'i-before', _max: { movementDate: new Date(`${dayBefore}T10:00:00.000Z`) } },
        ],
      },
    };
    const report = new InventoryReportsService(prisma as never, { record: jest.fn() } as never, { get: jest.fn() } as never);

    const result = await report.slowMoving('c-1', { days, warehouseIds: ['w-1'] });

    expect(result.rows.map((row) => row.itemId).sort()).toEqual(['i-before', 'i-never']);
  });
});
