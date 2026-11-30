import { SalesInvoicesController } from './sales-invoices.controller';

describe('editing a draft invoice checks the warehouse the draft sits in', () => {
  it('checks the stored document even when the edit omits the warehouse', async () => {
    const service = { updateDraft: jest.fn().mockResolvedValue({}) };
    const warehouses = { assertDocumentAccess: jest.fn().mockResolvedValue(undefined), assertAccessForNewDocument: jest.fn().mockResolvedValue(undefined) };
    const controller = new SalesInvoicesController(service as never, undefined, warehouses as never);
    const user = { userId: 'u', companyId: 'c', branchId: 'b', username: 't', isSuperAdmin: false, permissions: ['sales.price.read'] };
    await controller.updateDraft(user as never, 'inv-1', { lines: [] } as never);
    expect(warehouses.assertDocumentAccess).toHaveBeenCalledWith(user, 'sales', 'c', 'inv-1', 'post');
    expect(service.updateDraft).toHaveBeenCalled();
  });

  it('does not save when the warehouse check refuses', async () => {
    const service = { updateDraft: jest.fn() };
    const warehouses = { assertDocumentAccess: jest.fn().mockRejectedValue(new Error('denied')), assertAccessForNewDocument: jest.fn() };
    const controller = new SalesInvoicesController(service as never, undefined, warehouses as never);
    const user = { userId: 'u', companyId: 'c', branchId: 'b', username: 't', isSuperAdmin: false, permissions: ['sales.price.read'] };
    await expect(controller.updateDraft(user as never, 'inv-1', { lines: [] } as never)).rejects.toThrow('denied');
    expect(service.updateDraft).not.toHaveBeenCalled();
  });
});
