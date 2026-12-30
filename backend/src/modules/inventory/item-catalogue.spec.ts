import { BadRequestException } from '@nestjs/common';

import { ItemsService } from './items.service';
import { ITEM_CATALOGUES } from './item-catalogues';

/// A catalogue is loaded once. The second press must add nothing: a shop that
/// edited a price after loading must not have its price overwritten, and a
/// shelf must not end up with two of every item.
function build() {
  const rows: Array<Record<string, any>> = [];
  const units: Array<Record<string, any>> = [];
  const tx = {
    item: {
      create: jest.fn(async ({ data }: { data: Record<string, any> }) => {
        const row = { id: `item-${rows.length + 1}`, ...data };
        rows.push(row);
        return row;
      }),
    },
    itemUnit: {
      create: jest.fn(async ({ data }: { data: Record<string, any> }) => {
        units.push(data);
        return data;
      }),
    },
  };
  const prisma = {
    item: {
      findMany: jest.fn(async ({ where }: { where: { code: { in: string[] } } }) =>
        rows.filter((row) => where.code.in.includes(row.code)).map((row) => ({ code: row.code })),
      ),
    },
    $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
  };
  const service = new ItemsService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { service, rows, units, prisma };
}

describe('a ready catalogue of items', () => {
  it('loads the activity’s items with their own price and cost', async () => {
    const { service, rows, units } = build();
    const result = await service.loadCatalogue('company-1', 'user-1', 'GROCERY');

    const catalogue = ITEM_CATALOGUES.GROCERY;
    expect(result.created).toBe(catalogue.items.length);
    expect(result.skipped).toBe(0);
    expect(rows).toHaveLength(catalogue.items.length);

    const rice = rows.find((row) => row.code === 'GRC001');
    expect(rice).toBeDefined();
    expect(rice!.nameAr).toBe('أرز مصري ١ كجم');
    expect(rice!.unit).toBe('كيس');
    expect(Number(rice!.salePrice)).toBe(32);
    expect(Number(rice!.purchasePrice)).toBe(26);
    expect(rice!.companyId).toBe('company-1');
    expect(rice!.createdBy).toBe('user-1');

    // Every loaded item carries the same factor-1 base unit row a typed item
    // gets, so nothing downstream treats it as a half-made item.
    expect(units).toHaveLength(catalogue.items.length);
    expect(units.every((row) => Number(row.factor) === 1)).toBe(true);
    expect(units.every((row) => row.isDefaultSale && row.isDefaultPurchase)).toBe(true);
  });

  it('adds nothing the second time, and leaves the first load as it was', async () => {
    const { service, rows } = build();
    await service.loadCatalogue('company-1', 'user-1', 'GROCERY');
    const afterFirst = rows.length;

    const second = await service.loadCatalogue('company-1', 'user-1', 'GROCERY');
    expect(second.created).toBe(0);
    expect(second.skipped).toBe(afterFirst);
    expect(rows).toHaveLength(afterFirst);
  });

  it('names the activities it knows when asked for one it does not', async () => {
    const { service, rows } = build();
    await expect(service.loadCatalogue('company-1', 'user-1', 'BAKERY')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(rows).toHaveLength(0);
  });
});
