import { StockTakesService } from './stock-takes.service';

function build(open: Array<{ id: string; code: string; scope: string }>, sharedItems = 0, ownCounts = 0, session: Record<string, unknown> = {}) {
  const prisma = {
    warehouse: { findFirst: jest.fn(async () => ({ id: 'w1', branchId: 'b1' })) },
    item: { findMany: jest.fn(async () => [{ id: 'i1' }]) },
    stockTakeSession: {
      findMany: jest.fn(async () => open),
      findFirst: jest.fn(async () => ({ id: 's1', status: 'REVIEW', code: 'STK-1', createdBy: 'opener', ...session })),
    },
    stockTakeLine: { count: jest.fn(async (args: { where: { countedBy?: string } }) => (args.where.countedBy ? ownCounts : sharedItems)) },
    $transaction: jest.fn(),
  };
  const service = new StockTakesService(prisma as never, {} as never, {} as never, {} as never, {} as never, { record: jest.fn() } as never);
  return { service, prisma };
}

describe('one open count per stock, and no self-approval by the counter', () => {
  it('refuses a full count while another count is open on the warehouse', async () => {
    const { service, prisma } = build([{ id: 's0', code: 'STK-0', scope: 'PARTIAL' }]);
    await expect(service.start('c1', 'u1', { warehouseId: 'w1', scope: 'FULL' })).rejects.toMatchObject({ response: { code: 'STOCKTAKE_ALREADY_OPEN', params: { code: 'STK-0' } } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses a partial count that shares an item with an open partial count', async () => {
    const { service } = build([{ id: 's0', code: 'STK-0', scope: 'PARTIAL' }], 1);
    await expect(service.start('c1', 'u1', { warehouseId: 'w1', scope: 'PARTIAL', itemIds: ['i1'] })).rejects.toMatchObject({ response: { code: 'STOCKTAKE_ALREADY_OPEN' } });
  });

  it('refuses a partial count while a full count is open', async () => {
    const { service } = build([{ id: 's0', code: 'STK-0', scope: 'FULL' }]);
    await expect(service.start('c1', 'u1', { warehouseId: 'w1', scope: 'PARTIAL', itemIds: ['i1'] })).rejects.toMatchObject({ response: { code: 'STOCKTAKE_ALREADY_OPEN' } });
  });

  it('refuses approval by someone who entered counts in the session', async () => {
    const { service, prisma } = build([], 0, 3);
    await expect(service.approve('c1', 'counter', 's1')).rejects.toMatchObject({ response: { code: 'STOCKTAKE_OWN_COUNT_APPROVE' } });
    expect(prisma.stockTakeLine.count).toHaveBeenCalledWith({ where: { sessionId: 's1', countedBy: 'counter' } });
  });
});
