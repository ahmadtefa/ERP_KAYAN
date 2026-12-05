import { Prisma } from '@prisma/client';
import { StockTakesService } from './stock-takes.service';

/// A partial count is allowed. Finishing with lines nobody counted is refused
/// once so the counter sees how many, then accepted when they confirm; those
/// lines keep their quantity and post no difference.
function build(uncounted: number) {
  const tx = {
    $queryRaw: jest.fn(async () => []),
    stockTakeSession: {
      findFirst: jest.fn(async () => ({ status: 'COUNTING' })),
      update: jest.fn(async () => ({})),
    },
    stockTakeLine: {
      findFirst: jest.fn(async () => ({
        id: 'l1',
        systemQuantity: new Prisma.Decimal('5'),
        unitCost: new Prisma.Decimal('2'),
        countedQuantity: null,
        countedBy: null,
        item: { unit: 'قطعة', units: [] },
      })),
      update: jest.fn(async () => ({})),
      count: jest.fn(async () => uncounted),
    },
    auditLog: { create: jest.fn(async () => ({})) },
  };
  const prisma = {
    stockTakeSession: { findFirst: jest.fn(async () => ({ id: 's1', status: 'COUNTING', warehouseId: 'w1' })) },
    $transaction: jest.fn(),
  };
  (prisma.$transaction as jest.Mock).mockImplementation(async (fn: (t: unknown) => unknown) => fn(tx));
  const service = new StockTakesService(
    prisma as never,
    { record: jest.fn() } as never,
    {} as never,
    {} as never,
    {} as never,
    { record: jest.fn() } as never,
    { get: jest.fn(async () => ({ segregationOfDuties: true })) } as never,
  );
  jest.spyOn(service, 'findOne').mockResolvedValue({ id: 's1' } as never);
  jest.spyOn(service as never, 'announce' as never).mockResolvedValue(undefined as never);
  return { service, prisma, tx };
}

const body = (extra: Record<string, unknown>) => ({
  lines: [{ lineId: 'l1', countedQuantity: 4 }],
  finish: true,
  ...extra,
});

describe('finishing a partial count', () => {
  it('refuses to finish while lines are uncounted, and says how many', async () => {
    const { service } = build(3);
    await expect(service.record('c1', 'u1', 's1', body({}))).rejects.toMatchObject({
      response: { code: 'STOCKTAKE_UNCOUNTED_LINES', params: { uncounted: 3 } },
    });
  });

  it('finishes when the counter confirmed the uncounted lines, and sends it for review', async () => {
    const { service, tx } = build(3);
    await expect(service.record('c1', 'u1', 's1', body({ confirmUncounted: true }))).resolves.toMatchObject({ id: 's1' });
    expect(tx.stockTakeSession.update).toHaveBeenCalledWith({ where: { id: 's1' }, data: { status: 'REVIEW' } });
  });

  it('finishes without a confirmation when every line was counted', async () => {
    const { service, tx } = build(0);
    await expect(service.record('c1', 'u1', 's1', body({}))).resolves.toMatchObject({ id: 's1' });
    expect(tx.stockTakeSession.update).toHaveBeenCalled();
  });
});
