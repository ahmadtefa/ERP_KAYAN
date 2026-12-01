import { Prisma } from '@prisma/client';

import { StockLedgerService } from './stock-ledger.service';

const D = (v: number | string) => new Prisma.Decimal(v);

/// The warehouse non-negative backstop (migration
/// 20261201020000_warehouse_stock_balances_nonnegative) fires at the statement
/// level when a company setting permits negative stock and the shelf's own
/// check is skipped. The ledger must turn that raw violation into the coded
/// refusal the client renders bilingually, never a 500 - and must leave every
/// unrelated failure untouched.
describe('StockLedgerService warehouse non-negative backstop', () => {
  const service = new StockLedgerService();
  const posting = {
    companyId: 'company-1',
    branchId: 'branch-1',
    warehouseId: 'warehouse-1',
    itemId: 'item-1',
    quantity: D(-10),
    value: D(-75),
  };

  function makeTx(updateError: unknown) {
    return {
      // No stockTakeSession on the transaction: the count-freeze check
      // returns immediately.
      stockBalance: {
        createMany: jest.fn(async () => ({ count: 0 })),
        update: jest.fn(async () => ({})),
      },
      warehouseStockBalance: {
        createMany: jest.fn(async () => ({ count: 0 })),
        update: jest.fn(async () => {
          throw updateError;
        }),
      },
      $queryRaw: jest.fn(async (query: Prisma.Sql) => {
        const text = query.sql.replace(/"/g, '');
        if (text.includes('FROM warehouse_stock_balances')) {
          return [{ quantity: D(3), value: D(22.5) }];
        }
        if (text.includes('FROM stock_balances')) {
          return [{ quantity: D(100), value: D(750) }];
        }
        throw new Error(`unexpected raw query: ${text}`);
      }),
    } as unknown as Prisma.TransactionClient;
  }

  it('translates a SQLSTATE 23514 violation into STOCK_SHORT_IN_WAREHOUSE when allowNegative skipped the shelf check', async () => {
    const violation = Object.assign(
      new Error(
        'new row for relation "warehouse_stock_balances" violates check constraint "warehouse_stock_balances_quantity_nonnegative"',
      ),
      { code: '23514' },
    );
    await expect(service.post(makeTx(violation), posting, { allowNegative: true })).rejects.toMatchObject({
      response: { code: 'STOCK_SHORT_IN_WAREHOUSE' },
    });
  });

  it('translates a violation that only names the constraint in its message text', async () => {
    const violation = new Error(
      'Raw query failed. Code: 23514. Message: new row for relation "warehouse_stock_balances" violates check constraint "warehouse_stock_balances_quantity_nonnegative"',
    );
    await expect(service.post(makeTx(violation), posting, { allowNegative: true })).rejects.toMatchObject({
      response: { code: 'STOCK_SHORT_IN_WAREHOUSE' },
    });
  });

  it('rethrows an unrelated database failure unchanged', async () => {
    const failure = new Error('connection reset by peer');
    await expect(service.post(makeTx(failure), posting, { allowNegative: true })).rejects.toBe(failure);
  });

  it('rethrows a generic constraint error that does not name the backstop', async () => {
    const failure = Object.assign(new Error('some other constraint failed'), { code: 'P2004' });
    await expect(service.post(makeTx(failure), posting, { allowNegative: true })).rejects.toBe(failure);
  });
});
