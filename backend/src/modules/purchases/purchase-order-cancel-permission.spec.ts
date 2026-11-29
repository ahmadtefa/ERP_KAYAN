import { PurchaseOrdersController } from './purchase-orders.controller';

describe('cancelling a purchase order', () => {
  const service = { cancel: jest.fn(async () => ({ id: 'o', lines: [] })) };
  const controller = new (PurchaseOrdersController as unknown as new (s: unknown) => PurchaseOrdersController)(service);
  const user = (permissions: string[]) => ({ companyId: 'c', userId: 'u', isSuperAdmin: false, permissions }) as never;

  it('tells the service whether the caller may cancel an approved order', async () => {
    await controller.cancel(user(['purchases.orders.create']), 'o', {});
    expect(service.cancel).toHaveBeenLastCalledWith('c', 'u', 'o', undefined, false, []);
    await controller.cancel(user(['purchases.orders.create', 'purchases.orders.approve']), 'o', {});
    expect(service.cancel).toHaveBeenLastCalledWith('c', 'u', 'o', undefined, true, []);
  });
});
