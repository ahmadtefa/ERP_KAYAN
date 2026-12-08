import { Prisma } from '@prisma/client';

import { WarehouseService } from './warehouse.service';

const D = (value: string) => new Prisma.Decimal(value);

function balanceRow(itemCode: string, quantity: string, value: string) {
  return {
    warehouseId: 'w-1',
    warehouseCode: 'W1',
    warehouseNameEn: 'Main',
    warehouseNameAr: 'الرئيسي',
    branchId: 'b-1',
    branchCode: 'B1',
    branchNameEn: 'Main',
    branchNameAr: 'الرئيسي',
    itemId: `i-${itemCode}`,
    itemCode,
    itemNameEn: itemCode,
    itemNameAr: itemCode,
    unit: 'piece',
    quantity: D(quantity),
    value: D(value),
  };
}

function service(rows: Array<Record<string, unknown>>) {
  // Only the report's own queries are recorded: the service also reads the
  // company row to learn the company's calendar day, and that is not what
  // these tests are about.
  const queries: string[] = [];
  const prisma = {
    $queryRaw: async (sql: { strings?: string[] }) => {
      const text = (sql?.strings ?? []).join(' ? ');
      if (text.includes('FROM companies')) return [{ timezone: 'Africa/Cairo' }];
      queries.push(text);
      return rows;
    },
    itemUnit: { findMany: async () => [] },
  };
  const svc = Object.create(WarehouseService.prototype) as WarehouseService;
  (svc as unknown as { prisma: unknown }).prisma = prisma;
  return { svc, queries };
}

/// Where the balance report reads from (review 466): the as-of-today report
/// is a current-state read off the maintained per-warehouse balances, and
/// only a historical as-of walks the movement ledger. A cut page still adds
/// up, because the totals are taken before the row cap.
describe('the warehouse balance report source', () => {
  it('reads the maintained balances when the report is as of today', async () => {
    const { svc, queries } = service([balanceRow('SKU-1', '5', '50')]);

    const report = await svc.balanceReport('c-1', {});

    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('warehouse_stock_balances');
    expect(queries[0]).not.toContain('stock_movements');
    expect(report.rowCount).toBe(1);
    expect(report.truncated).toBe(false);
    expect(report.rows[0]).toMatchObject({ itemCode: 'SKU-1', quantity: '5.0000', value: '50.0000' });
  });

  it('walks the movement ledger only for a historical as-of date', async () => {
    const { svc, queries } = service([balanceRow('SKU-1', '5', '50')]);

    await svc.balanceReport('c-1', { asOf: '2026-11-01' });

    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('stock_movements');
    expect(queries[0]).not.toContain('warehouse_stock_balances');
  });

  it('cuts the page at the cap but keeps the totals over the whole set', async () => {
    const many = [];
    for (let i = 0; i < 5001; i++) many.push(balanceRow(`SKU-${i}`, '1', '2'));
    const { svc } = service(many);

    const report = await svc.balanceReport('c-1', {});

    expect(report.truncated).toBe(true);
    expect(report.truncatedNote).toBeTruthy();
    expect(report.rows).toHaveLength(5000);
    expect(report.rowCount).toBe(5001);
    // The roll-ups cover all 5001 rows, not the 5000 shown.
    expect(report.itemTotals).toHaveLength(5001);
    const totalQuantity = report.itemTotals.reduce(
      (sum: Prisma.Decimal, entry: { quantity: string }) => sum.plus(entry.quantity),
      new Prisma.Decimal(0),
    );
    expect(totalQuantity.toFixed(4)).toBe('5001.0000');
  });
});
