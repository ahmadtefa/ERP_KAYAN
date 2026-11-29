import { SalesOrdersService } from './sales-orders.service';

function build(status: string) {
  const tx = {
    $queryRaw: jest.fn(async () => [{ id: 'o1' }]),
    salesOrder: { findFirst: jest.fn(async () => ({ id: 'o1', status, notes: null })), update: jest.fn() },
    salesInvoice: { count: jest.fn(async () => 0) },
  };
  const prisma = { $transaction: async (fn: (t: unknown) => unknown) => fn(tx) };
  const service = new SalesOrdersService(prisma as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
  return { service, tx };
}

describe('cancelling a sales order', () => {
  it('an approved order needs the approver permission', async () => {
    const { service, tx } = build('APPROVED');
    await expect(service.cancel('c1', 'u1', 'o1', undefined, false)).rejects.toMatchObject({ response: { code: 'SALES_ORDER_CANCEL_NEEDS_APPROVER' } });
    expect(tx.salesOrder.update).not.toHaveBeenCalled();
  });
});
