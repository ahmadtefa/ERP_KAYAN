import { Prisma } from '@prisma/client';

import { ImportService } from './import.service';

/// The limits file: minimum, reorder point and maximum per item per warehouse.
///
/// These are the numbers the limits screen edits and the reorder report prints,
/// and an item imported without them used to be invisible on that report until
/// somebody opened the screen. An unknown code is a row error, never a skip, and
/// a pair with no settings yet is created rather than rejected.
const company = 'company';
const user = 'user';

function fixture(options: {
  reorderLevel?: number;
  existing?: boolean;
  warehouses?: { id: string; code: string }[];
} = {}) {
  const upserts = jest.fn(async (_args: unknown) => ({}));
  const recordRequired = jest.fn(async () => {});
  const tx = {
    itemWarehouseSetting: { upsert: upserts },
  };
  const prisma = {
    item: {
      findMany: jest.fn(async () => [
        {
          id: 'i1',
          code: 'IT-100',
          reorderLevel: new Prisma.Decimal(options.reorderLevel ?? 0),
        },
      ]),
    },
    warehouse: {
      findMany: jest.fn(async () => options.warehouses ?? [{ id: 'w1', code: 'W1' }]),
    },
    itemWarehouseSetting: {
      findMany: jest.fn(async () =>
        options.existing ? [{ warehouseId: 'w1', itemId: 'i1' }] : [],
      ),
    },
    $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
  };
  const service = new ImportService(
    prisma as never,
    { record: jest.fn(), recordRequired } as never,
    {} as never,
  );
  const run = (csv: string, extra: Record<string, unknown> = {}) =>
    service.run(
      'item-thresholds',
      company,
      user,
      { originalname: 'thresholds.csv', buffer: Buffer.from(csv) },
      { dryRun: false, mode: 'upsert', ...extra } as never,
    );
  return { run, upserts, recordRequired };
}

describe('item threshold spreadsheet', () => {
  it('creates the settings of a pair that has none, with the three limits from the file', async () => {
    const f = fixture();

    const report = await f.run('Item code,Warehouse code,Minimum,Reorder point,Maximum\nIT-100,W1,5,10,100\n');

    expect(report.errors).toEqual([]);
    expect(report.created).toBe(1);
    expect(report.updated).toBe(0);
    const call = f.upserts.mock.calls[0]![0] as {
      where: { warehouseId_itemId: { warehouseId: string; itemId: string } };
      create: Record<string, unknown>;
    };
    expect(call.where.warehouseId_itemId).toEqual({ warehouseId: 'w1', itemId: 'i1' });
    expect(String(call.create.minQuantity)).toBe('5');
    expect(String(call.create.reorderQuantity)).toBe('10');
    expect(String(call.create.maxQuantity)).toBe('100');
  });

  it('updates settings that already exist instead of creating a second row', async () => {
    const f = fixture({ existing: true });

    const report = await f.run('Item code,Warehouse code,Minimum,Reorder point,Maximum\nIT-100,W1,1,2,3\n');

    expect(report.created).toBe(0);
    expect(report.updated).toBe(1);
  });

  it('names an unknown warehouse code instead of skipping the row', async () => {
    const f = fixture();

    const report = await f.run('Item code,Warehouse code,Minimum,Reorder point,Maximum\nIT-100,NOPE,5,10,100\n');

    expect(report.errors).toHaveLength(1);
    expect(report.errors[0]!.message).toContain('NOPE');
    expect(f.upserts).not.toHaveBeenCalled();
  });

  it('names an unknown item code instead of skipping the row', async () => {
    const f = fixture();

    const report = await f.run('Item code,Warehouse code,Minimum,Reorder point,Maximum\nNOPE-1,W1,5,10,100\n');

    expect(report.errors).toHaveLength(1);
    expect(report.errors[0]!.message).toContain('NOPE-1');
    expect(f.upserts).not.toHaveBeenCalled();
  });

  it('refuses the limits the screen refuses: a maximum below the minimum, a reorder point above the maximum', async () => {
    const f = fixture();

    const belowMin = await f.run('Item code,Warehouse code,Minimum,Reorder point,Maximum\nIT-100,W1,10,5,5\n');
    expect(belowMin.errors).toHaveLength(1);
    expect(belowMin.errors[0]!.message).toContain('الحد الأقصى أقل');

    const aboveMax = await f.run('Item code,Warehouse code,Minimum,Reorder point,Maximum\nIT-100,W1,1,20,10\n');
    expect(aboveMax.errors).toHaveLength(1);
    expect(aboveMax.errors[0]!.message).toContain('نقطة إعادة الطلب أعلى');
    expect(f.upserts).not.toHaveBeenCalled();
  });

  it('says which company-wide reorder level the per-warehouse point replaces', async () => {
    const f = fixture({ reorderLevel: 3 });

    const report = await f.run('Item code,Warehouse code,Minimum,Reorder point,Maximum\nIT-100,W1,1,10,100\n');

    expect(report.notes).toHaveLength(1);
    expect(report.notes![0]).toContain('10.0000');
    expect(report.notes![0]).toContain('3.0000');
  });
});
