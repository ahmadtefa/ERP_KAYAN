import { SalesInvoicesService } from './sales-invoices.service';

describe('sales invoice list paging', () => {
  const make = () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const count = jest.fn().mockResolvedValue(0);
    const prisma = {
      salesInvoice: { findMany, count },
      $transaction: async (ops: Promise<unknown>[]) => Promise.all(ops),
    };
    const service = new (SalesInvoicesService as any)(prisma, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {});
    jest.spyOn(service, 'withReturns' as never).mockResolvedValue([] as never);
    return { service, findMany };
  };

  it('defaults to the first 50 and clamps page size to 1..200', async () => {
    const { service, findMany } = make();
    await service.findAll('c', {});
    expect(findMany.mock.calls[0][0]).toMatchObject({ skip: 0, take: 50 });
    await service.findAll('c', { page: 3, pageSize: 1000 });
    expect(findMany.mock.calls[1][0]).toMatchObject({ skip: 400, take: 200 });
    await service.findAll('c', { page: 0, pageSize: 0 });
    expect(findMany.mock.calls[2][0]).toMatchObject({ skip: 0, take: 1 });
  });

  it('the status filter stays in the where clause on every page', async () => {
    const { service, findMany } = make();
    await service.findAll('c', { page: 2, pageSize: 50, status: 'draft' });
    expect(findMany.mock.calls[0][0].where).toMatchObject({ status: 'DRAFT' });
    expect(findMany.mock.calls[0][0]).toMatchObject({ skip: 50, take: 50 });
  });
});
