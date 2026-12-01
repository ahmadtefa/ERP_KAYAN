import { StockTakesService } from './stock-takes.service';

function build(open: Array<{ id: string; code: string; scope: string }>, sharedItems = 0, ownCounts = 0, session: Record<string, unknown> = {}, segregationOfDuties = true) {
  const prisma = {
    warehouse: { findFirst: jest.fn(async () => ({ id: 'w1', branchId: 'b1' })) },
    item: { findMany: jest.fn(async () => [{ id: 'i1' }]) },
    stockTakeSession: {
      findMany: jest.fn(async () => open),
      findFirst: jest.fn(async () => ({ id: 's1', status: 'REVIEW', code: 'STK-1', createdBy: 'opener', ...session })),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    stockTakeLine: { count: jest.fn(async (args: { where: { countedBy?: string } }) => (args.where.countedBy ? ownCounts : sharedItems)) },
    $transaction: jest.fn(),
  };
  // approve and cancel now claim and audit in one transaction: run the callback on the same fake.
  prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(prisma));
  const settings = { get: jest.fn(async () => ({ segregationOfDuties })) };
  const service = new StockTakesService(prisma as never, {} as never, {} as never, {} as never, {} as never, { record: jest.fn() } as never, settings as never);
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

  it('lets the counter approve their own count when segregation of duties is off', async () => {
    // A one-person company turns the setting off; otherwise the warehouse
    // would stay frozen until the count is cancelled.
    const { service, prisma } = build([], 0, 3, { createdBy: 'counter' }, false);
    jest.spyOn(service, 'findOne').mockResolvedValue({ id: 's1' } as never);
    await expect(service.approve('c1', 'counter', 's1')).resolves.toMatchObject({ id: 's1' });
    expect(prisma.stockTakeLine.count).not.toHaveBeenCalled();
    expect(prisma.stockTakeSession.updateMany).toHaveBeenCalledWith({
      where: { id: 's1', companyId: 'c1', status: 'REVIEW' },
      data: expect.objectContaining({ status: 'APPROVED', approvedBy: 'counter' }),
    });
  });
});
