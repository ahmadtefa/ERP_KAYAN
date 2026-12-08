import { SearchController } from './search.controller';

describe('search price visibility', () => {
  it('keeps purchase prices, selling prices and valuation costs on independent grants', async () => {
    const service = { search: jest.fn().mockResolvedValue({ results: [], total: 0 }) };
    const controller = new SearchController(service as never, { read: jest.fn() } as never);
    const principal = (permissions: string[]) => ({
      userId: 'u', username: 'operator', companyId: 'c', branchId: null,
      isSuperAdmin: false, permissions,
    });

    await controller.search(principal(['inventory.cost.read']) as never, 'item');
    expect(service.search.mock.calls.at(-1)?.[3]).toEqual({ sale: false, purchase: false });

    await controller.search(principal(['purchases.price.read']) as never, 'item');
    expect(service.search.mock.calls.at(-1)?.[3]).toEqual({ sale: false, purchase: true });

    await controller.search(principal(['sales.price.read']) as never, 'item');
    expect(service.search.mock.calls.at(-1)?.[3]).toEqual({ sale: true, purchase: false });
  });

  it('offers only the kinds of record the caller may read, and survives a bad limit', async () => {
    const service = { search: jest.fn().mockResolvedValue({ results: [], total: 0 }) };
    const controller = new SearchController(service as never, { read: jest.fn() } as never);
    const principal = (permissions: string[], isSuperAdmin = false) => ({
      userId: 'u', username: 'operator', companyId: 'c', branchId: null, isSuperAdmin, permissions,
    });
    await controller.search(principal(['reports.read']) as never, 'abc', 'abc');
    expect([...(service.search.mock.calls.at(-1)?.[5] as Set<string>)]).toEqual([]);
    expect(service.search.mock.calls.at(-1)?.[2]).toBe(8);
    await controller.search(principal(['parties.customers.read', 'inventory.items.read']) as never, 'abc');
    expect([...(service.search.mock.calls.at(-1)?.[5] as Set<string>)].sort()).toEqual(['CUSTOMER', 'ITEM']);
    await controller.search(principal([], true) as never, 'abc');
    expect((service.search.mock.calls.at(-1)?.[5] as Set<string>).size).toBe(7);
  });
});
