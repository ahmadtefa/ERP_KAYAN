import { Prisma } from '@prisma/client';

import { ImportService } from './import.service';

/// The columns a file can carry, and the two rules that keep them honest: a
/// category must exist in the company, and a purchase price is written only by
/// a caller the item screen would show it to.
const company = 'company';
const user = 'user';

function fixture(options: { categories?: { id: string; code: string }[]; barcodeTaken?: boolean } = {}) {
  const creates = jest.fn(async (_args: { data: Record<string, unknown> }) => ({
    id: 'new-item',
    unit: 'piece',
  }));
  const unitCreates = jest.fn(async (_args: { data: Record<string, unknown> }) => ({}));
  const recordRequired = jest.fn(async () => {});
  const tx = {
    item: {
      create: creates,
      findFirst: jest.fn(async () => (options.barcodeTaken ? { code: 'OTHER-1' } : null)),
    },
    itemUnit: { create: unitCreates },
  };
  const prisma = {
    item: { findMany: jest.fn(async () => []) },
    itemCategory: {
      findMany: jest.fn(async () => options.categories ?? [{ id: 'cat-1', code: 'CAT-1' }]),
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
      'items',
      company,
      user,
      { originalname: 'items.csv', buffer: Buffer.from(csv) },
      { dryRun: false, mode: 'insert', ...extra } as never,
    );
  return { run, creates, recordRequired };
}

describe('item spreadsheet columns', () => {
  it('writes the category, barcode, purchase price and reorder level the file carries', async () => {
    const f = fixture();

    await f.run(
      'Code,Name (English),Name (Arabic),Category code,Barcode,Purchase price,Reorder level\n'
        + 'I1,Widget,قطعة,cat-1,6281000123456,100.50,5\n',
      { mayWritePurchasePrice: true },
    );

    const data = f.creates.mock.calls[0]![0].data;
    expect(data.categoryId).toBe('cat-1');
    expect(data.barcode).toBe('6281000123456');
    expect(String(data.purchasePrice)).toBe('100.5');
    expect(String(data.reorderLevel)).toBe('5');
  });

  it('names a category code the company does not have instead of writing no category', async () => {
    const f = fixture();

    const report = await f.run('Code,Name (English),Name (Arabic),Category code\nI1,Widget,قطعة,NOPE-9\n');

    expect(report.errors).toHaveLength(1);
    expect(report.errors[0]!.message).toContain('NOPE-9');
    expect(f.creates).not.toHaveBeenCalled();
  });

  it('refuses a purchase price from a caller who may not see what the goods cost', async () => {
    const f = fixture();

    const report = await f.run(
      'Code,Name (English),Name (Arabic),Purchase price\nI1,Widget,قطعة,100\n',
    );

    expect(report.errors).toHaveLength(1);
    expect(report.errors[0]!.message).toContain('purchases.price.read');
    expect(f.creates).not.toHaveBeenCalled();
  });

  it('refuses a barcode another item already carries, and names that item', async () => {
    const f = fixture({ barcodeTaken: true });

    await expect(
      f.run('Code,Name (English),Name (Arabic),Barcode\nI1,Widget,قطعة,6281000123456\n'),
    ).rejects.toThrow(/OTHER-1/);
    expect(f.creates).not.toHaveBeenCalled();
  });

  it('keeps the purchase price null when the file does not carry one, so no zero cost is invented', async () => {
    const f = fixture();

    await f.run('Code,Name (English),Name (Arabic)\nI1,Widget,قطعة\n', { mayWritePurchasePrice: true });

    expect(f.creates.mock.calls[0]![0].data.purchasePrice).toBeNull();
    expect(f.creates.mock.calls[0]![0].data.reorderLevel).toEqual(new Prisma.Decimal(0));
  });
});
