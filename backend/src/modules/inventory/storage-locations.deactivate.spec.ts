import { Prisma } from '@prisma/client';

import { StorageLocationsService } from './storage-locations.service';

const D = (v: string) => new Prisma.Decimal(v);

/// Switching a shelf off (review 476): refused while stock sits on it or
/// shelves under it are still active, with a message that says what to do.
/// Deleting one that carries any leftover, even a negative one, is refused too.
describe('deactivating and deleting a shelf', () => {
  function build(opts: { activeChildren?: number; balance?: string | null; isActive?: boolean }) {
    const update = jest.fn(async (args: any) => ({ id: 's1', code: 'A-1', parentId: null, ...args.data }));
    const prisma = {
      storageLocation: {
        findFirst: async () => ({ id: 's1', companyId: 'c', warehouseId: 'w', branchId: 'b', code: 'A-1', parentId: null, kind: 'SHELF', isActive: opts.isActive ?? true }),
        count: async () => opts.activeChildren ?? 0,
        update,
      },
      $queryRaw: async () => [{ quantity: opts.balance === undefined ? null : opts.balance === null ? null : D(opts.balance) }],
    };
    const svc = Object.create(StorageLocationsService.prototype) as any;
    svc.prisma = prisma;
    svc.audit = { record: async () => undefined };
    return { svc, update };
  }

  it('refuses a type change instead of saving nothing and saying it saved', async () => {
    const { svc, update } = build({ balance: '0' });
    await expect(
      svc.update('c', 'u', 's1', { kind: 'BIN' } as never, null),
    ).rejects.toMatchObject({ response: { code: 'LOCATION_KIND_LOCKED' } });
    expect(update).not.toHaveBeenCalled();
  });

  it('accepts a save that sends the type the location already has', async () => {
    const { svc, update } = build({ balance: '0' });
    await svc.update('c', 'u', 's1', { kind: 'shelf', nameEn: 'A-1' } as never, null);
    expect(update).toHaveBeenCalled();
  });

  it('refuses to switch off a shelf that holds stock', async () => {
    const { svc, update } = build({ balance: '4' });
    await expect(svc.update('c', 'u', 's1', { isActive: false }, null)).rejects.toMatchObject({
      response: { code: 'LOCATION_DEACTIVATE_HAS_STOCK' },
    });
    expect(update).not.toHaveBeenCalled();
  });

  it('refuses to switch off a shelf that has active shelves under it', async () => {
    const { svc, update } = build({ activeChildren: 2, balance: null });
    await expect(svc.update('c', 'u', 's1', { isActive: false }, null)).rejects.toMatchObject({
      response: { code: 'LOCATION_DEACTIVATE_HAS_CHILDREN', params: { count: '2' } },
    });
    expect(update).not.toHaveBeenCalled();
  });

  it('switches off an empty shelf with nothing active beneath it', async () => {
    const { svc, update } = build({ balance: '0' });
    await svc.update('c', 'u', 's1', { isActive: false }, null);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('does not run the checks when the shelf is switched on or renamed', async () => {
    const { svc, update } = build({ balance: '4', isActive: false });
    await svc.update('c', 'u', 's1', { isActive: true }, null);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('refuses to delete a shelf carrying a negative leftover', async () => {
    const { svc, update } = build({ balance: '-5' });
    await expect(svc.remove('c', 'u', 's1', null)).rejects.toMatchObject({
      response: { code: 'LOCATION_HAS_STOCK' },
    });
    expect(update).not.toHaveBeenCalled();
  });
});
