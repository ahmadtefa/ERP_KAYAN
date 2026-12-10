import { Prisma } from '@prisma/client';

import { InventoryReportsService } from './inventory-reports.service';

/// A shelf holding goods the books say are worth nothing: selling them would
/// book the whole price as profit. The valuation report names them instead of
/// letting its total look complete.
const balance = (code: string, quantity: string, value: string) => ({
  companyId: 'company',
  branchId: 'branch',
  itemId: `item-${code}`,
  quantity: new Prisma.Decimal(quantity),
  value: new Prisma.Decimal(value),
  item: { code, nameEn: code, nameAr: code, unit: 'قطعة' },
  branch: { code: 'BR', nameEn: 'Main' },
});

function serviceWith(balances: unknown[]) {
  const prisma = {
    stockBalance: { findMany: jest.fn().mockResolvedValue(balances) },
    $queryRaw: jest.fn().mockResolvedValue([{ net: new Prisma.Decimal(0), accounts: 1 }]),
  };
  const settings = { get: jest.fn().mockResolvedValue({ inventoryValuation: 'WEIGHTED_AVERAGE' }) };
  return {
    prisma,
    service: new InventoryReportsService(prisma as never, {} as never, settings as never),
  };
}

describe('the stock valuation names the items that carry no cost', () => {
  it('lists a shelf holding quantity with no value behind it, and not a costed one', async () => {
    const { service } = serviceWith([balance('A-1', '10', '0'), balance('B-2', '5', '50')]);
    const report = await service.valuation('company');
    expect(report.zeroCostItems).toHaveLength(1);
    expect(report.zeroCostItems?.[0]).toMatchObject({ itemCode: 'A-1', quantity: '10.0000' });
    expect(report.totals.zeroCostItems).toBe(1);
    // The costed item is priced as usual and the total still counts both.
    expect(report.totals.value).toBe('50.0000');
  });

  it('counts nothing when every item on the shelf has a cost', async () => {
    const { service } = serviceWith([balance('B-2', '5', '50')]);
    const report = await service.valuation('company');
    expect(report.zeroCostItems).toHaveLength(0);
    expect(report.totals.zeroCostItems).toBe(0);
  });

  it('withholds the list from a caller who may not read cost', async () => {
    const { service } = serviceWith([balance('A-1', '10', '0')]);
    const report = await service.valuation('company', {}, false);
    expect(report.zeroCostItems).toBeNull();
    expect(report.totals.zeroCostItems).toBeNull();
  });
});
