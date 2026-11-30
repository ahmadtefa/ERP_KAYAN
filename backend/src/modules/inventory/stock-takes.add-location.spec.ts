import { StockTakesService } from './stock-takes.service';

/// Goods found on a shelf sometimes belong to a lot the book says is empty.
/// The count sheet lists only lots with stock on the book, so that lot has no
/// row. addLocation must accept a real lot of the counted item in the counted
/// warehouse and open its row on a frozen figure of zero; only a lot that does
/// not exist here is refused.
function build(siblings: Array<{ id: string; batchId: string | null; storageLocationId: string | null; unitCost: number }>, lot: unknown) {
  const tx = {
    $queryRaw: jest.fn(async () => undefined),
    stockTakeSession: { findFirst: jest.fn(async () => ({ status: 'COUNTING' })) },
    stockTakeLine: {
      findMany: jest.fn(async () => siblings),
      create: jest.fn(async (args: unknown) => args),
    },
    storageLocation: {
      findFirst: jest.fn(async () => ({ id: 'shelf-1', code: 'A1', isActive: true, warehouseId: 'w1' })),
    },
    itemBatch: { findFirst: jest.fn(async () => lot) },
  };
  const prisma = {
    stockTakeSession: { findFirst: jest.fn(async () => ({ id: 's1', warehouseId: 'w1' })) },
    $transaction: jest.fn(async (work: (client: unknown) => unknown) => work(tx)),
  };
  const settings = { get: jest.fn(async () => ({ segregationOfDuties: true })) };
  const service = new StockTakesService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { record: jest.fn(async () => undefined) } as never,
    settings as never,
  );
  jest.spyOn(service, 'findOne').mockResolvedValue({ id: 's1' } as never);
  return { service, tx };
}

describe('adding a location for a lot that is not on the count sheet', () => {
  it('opens a zero-frozen row for a real lot of the item, using the lot cost', async () => {
    const { service, tx } = build(
      [{ id: 'l1', batchId: 'lot-a', storageLocationId: null, unitCost: 12 }],
      { id: 'lot-empty', unitCost: 9.5 },
    );
    await service.addLocation('c1', 'u1', 's1', { itemId: 'i1', batchId: 'lot-empty', storageLocationId: 'shelf-1' });
    expect(tx.itemBatch.findFirst).toHaveBeenCalledWith({
      where: { id: 'lot-empty', companyId: 'c1', itemId: 'i1', deletedAt: null, warehouseId: 'w1' },
      select: { id: true, unitCost: true },
    });
    expect(tx.stockTakeLine.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sessionId: 's1',
        itemId: 'i1',
        batchId: 'lot-empty',
        systemQuantity: 0,
        storageLocationId: 'shelf-1',
      }),
    });
    const created = tx.stockTakeLine.create.mock.calls[0][0] as { data: { unitCost: unknown } };
    expect(Number(created.data.unitCost)).toBe(9.5);
  });

  it('still refuses a lot that does not exist for the item in this warehouse', async () => {
    const { service, tx } = build(
      [{ id: 'l1', batchId: 'lot-a', storageLocationId: null, unitCost: 12 }],
      null,
    );
    await expect(
      service.addLocation('c1', 'u1', 's1', { itemId: 'i1', batchId: 'lot-elsewhere', storageLocationId: 'shelf-1' }),
    ).rejects.toMatchObject({ response: { code: 'STOCK_TAKE_LOT_NOT_IN_SESSION' } });
    expect(tx.stockTakeLine.create).not.toHaveBeenCalled();
  });
});
