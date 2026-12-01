import { WarehouseService } from './warehouse.service';

/// A warehouse that is the source or destination of an unfinished transfer
/// cannot be switched off (review 476): the receipt would be refused and the
/// goods in transit would stay on the road with nobody able to land them.
describe('deactivating a warehouse with open transfers', () => {
  function service(openTransfers: number) {
    const stockTransferCount = jest.fn(async () => openTransfers);
    const prisma = {
      warehouseStockBalance: { count: async () => 0 },
      stockDocument: { count: async () => 0 },
      stockTakeSession: { count: async () => 0 },
      stockTransfer: { count: stockTransferCount },
    };
    const svc = Object.create(WarehouseService.prototype) as any;
    svc.prisma = prisma;
    return { svc, stockTransferCount };
  }

  it('refuses with its own code and the count', async () => {
    const { svc } = service(2);
    await expect(svc.assertEmptyBeforeDeactivation('c', 'w', 'W1')).rejects.toMatchObject({
      response: { code: 'WAREHOUSE_HAS_OPEN_TRANSFERS', params: { code: 'W1', count: 2 } },
    });
  });

  it('asks only about transfers that are not finished, on either side of the warehouse', async () => {
    const { svc, stockTransferCount } = service(0);
    await expect(svc.assertEmptyBeforeDeactivation('c', 'w', 'W1')).resolves.toBeUndefined();
    const where = (stockTransferCount.mock.calls[0] as any)[0].where;
    expect(where.OR).toEqual([{ sourceWarehouseId: 'w' }, { destinationWarehouseId: 'w' }]);
    expect(where.status.notIn).toEqual(expect.arrayContaining(['RECEIVED', 'SETTLED', 'REJECTED', 'CANCELLED', 'CLOSED']));
    expect(where.status.notIn).not.toContain('DISPATCHED');
  });
});
