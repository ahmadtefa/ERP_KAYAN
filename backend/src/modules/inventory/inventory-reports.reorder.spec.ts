import { Prisma } from '@prisma/client';

import { InventoryReportsService } from './inventory-reports.service';

/// The reorder report's average cost. The value column belongs to the whole
/// balance, including what sits in quarantined or expired lots, so the average
/// is divided by the whole balance too - never by what is left after the
/// unusable lots are taken out.
describe('the reorder report average cost', () => {
  const D = (value: string) => new Prisma.Decimal(value);

  function service(unusableRows: unknown[] = []) {
    const prisma = {
      $queryRaw: jest.fn(async () => unusableRows),
      item: {
        findMany: jest.fn(async () => [
          {
            id: 'i-1',
            code: 'SKU-1',
            nameEn: 'Cable',
            nameAr: 'كابل',
            unit: 'piece',
            reorderLevel: D('200'),
            purchasePrice: null,
            category: null,
            warehouseBalances: [
              { quantity: D('100'), value: D('1000'), warehouse: { code: 'WH-A' } },
            ],
          },
        ]),
      },
    };
    const settings = { get: jest.fn() };
    const audit = { record: jest.fn() };
    return {
      prisma,
      report: new InventoryReportsService(prisma as never, audit as never, settings as never),
    };
  }

  it('divides the balance value by the whole balance, not by the available part', async () => {
    const { report } = service([{ itemId: 'i-1', quantity: D('40') }]);
    const result = await report.reorder('c-1', { warehouseIds: ['w-1'] }, true, true);
    expect(result.rows).toHaveLength(1);
    // 60 of the 100 are available; the average is 1000 / 100, not 1000 / 60.
    expect(result.rows[0]).toMatchObject({
      onHand: '60.0000',
      unavailable: '40.0000',
      averageCost: '10.0000',
    });
  });

  it('is unchanged when nothing is unusable', async () => {
    const { report } = service([]);
    const result = await report.reorder('c-1', { warehouseIds: ['w-1'] }, true, true);
    expect(result.rows[0].averageCost).toBe('10.0000');
    expect(result.rows[0].onHand).toBe('100.0000');
  });
});
