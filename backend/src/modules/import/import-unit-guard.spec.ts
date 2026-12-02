import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { ImportService } from './import.service';

/// The spreadsheet must refuse exactly what the item screen refuses.
///
/// It did not. The screen counts every document that carries a quantity - a
/// stock document, a sale, a transfer, a counted line, an opening balance - and
/// the import counted only stock movements, so a file could rename the base
/// unit of an item that already had a saved document line, and re-read those
/// quantities in a different unit. The base row of the units table was left
/// under the old name as well, so the units screen and the scan resolver kept
/// reading a unit the item no longer had.
const company = 'company';
const user = 'user';

interface ItemRow {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  unit: string;
  salePrice: Prisma.Decimal | null;
  taxRate: Prisma.Decimal | null;
  isStockTracked: boolean;
  notes: string | null;
}

function fixture(options: {
  items: ItemRow[];
  documentLines?: number;
  movements?: number;
  balance?: boolean;
}) {
  const documentLines = options.documentLines ?? 0;
  const movements = options.movements ?? 0;
  const itemUpdate = jest.fn(async (_args: unknown) => ({}));
  const unitUpdateMany = jest.fn(async (_args: unknown) => ({ count: 1 }));
  const recordRequired = jest.fn(async (_input: unknown, _tx: unknown) => {});
  const counted = () => documentLines;

  const tx = {
    item: {
      findFirst: jest.fn(async ({ where }: { where: { id?: string } }) =>
        options.items.find((row) => row.id === where.id) ?? null,
      ),
      update: itemUpdate,
    },
    itemUnit: { updateMany: unitUpdateMany },
    stockMovement: { count: jest.fn(async () => movements) },
    stockBalance: { findFirst: jest.fn(async () => (options.balance ? { quantity: new Prisma.Decimal(3) } : null)) },
    stockDocumentLine: { count: jest.fn(async () => counted()) },
    salesInvoiceLine: { count: jest.fn(async () => 0) },
    purchaseInvoiceLine: { count: jest.fn(async () => 0) },
    stockTransferLine: { count: jest.fn(async () => 0) },
    stockTakeLine: { count: jest.fn(async () => 0) },
    openingBalanceLine: { count: jest.fn(async () => 0) },
    quotationLine: { count: jest.fn(async () => 0) },
    salesOrderLine: { count: jest.fn(async () => 0) },
    purchaseOrderLine: { count: jest.fn(async () => 0) },
    itemBatch: { count: jest.fn(async () => 0) },
  };

  const prisma = {
    item: {
      findMany: jest.fn(async () => options.items.map((row) => ({ id: row.id, code: row.code }))),
    },
    itemCategory: { findMany: jest.fn(async () => []) },
    $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
  };
  const audit = { record: jest.fn(async () => {}), recordRequired };
  const service = new ImportService(prisma as never, audit as never, {} as never);
  const run = (csv: string) =>
    service.run(
      'items',
      company,
      user,
      { originalname: 'items.csv', buffer: Buffer.from(csv) },
      { dryRun: false, mode: 'upsert' } as never,
    );
  return { run, itemUpdate, unitUpdateMany, recordRequired, audit };
}

function item(overrides: Partial<ItemRow> = {}): ItemRow {
  return {
    id: 'i1',
    code: 'I1',
    nameEn: 'Widget',
    nameAr: 'قطعة',
    unit: 'piece',
    salePrice: new Prisma.Decimal(10),
    taxRate: null,
    isStockTracked: true,
    notes: null,
    ...overrides,
  };
}

describe('item spreadsheet against the item screen', () => {
  it('refuses a base-unit change on an item that has a saved document line but no movement', async () => {
    const f = fixture({ items: [item()], documentLines: 2 });

    await expect(f.run('Code,Name (English),Name (Arabic),Unit\nI1,Widget,قطعة,carton\n')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(f.itemUpdate).not.toHaveBeenCalled();
    expect(f.unitUpdateMany).not.toHaveBeenCalled();
  });

  it('names the item and what stands in the way, rather than saying "has stock movements"', async () => {
    const f = fixture({ items: [item()], documentLines: 2 });

    await expect(f.run('Code,Name (English),Name (Arabic),Unit\nI1,Widget,قطعة,carton\n')).rejects.toThrow(
      /I1[\s\S]*وحدة الأساس/,
    );
  });

  it('refuses switching stock tracking off once the item has a balance row', async () => {
    const f = fixture({ items: [item()], balance: true });

    await expect(
      f.run('Code,Name (English),Name (Arabic),Tracked in stock\nI1,Widget,قطعة,no\n'),
    ).rejects.toThrow(/متابعة المخزون/);
    expect(f.itemUpdate).not.toHaveBeenCalled();
  });

  it('renames the base unit row along with the item when the item has no history', async () => {
    const f = fixture({ items: [item()] });

    await f.run('Code,Name (English),Name (Arabic),Unit\nI1,Widget,قطعة,carton\n');

    expect(f.itemUpdate).toHaveBeenCalledWith({ where: { id: 'i1' }, data: expect.objectContaining({ unit: 'carton' }) });
    expect(f.unitUpdateMany).toHaveBeenCalledWith({
      where: { itemId: 'i1', factor: new Prisma.Decimal(1) },
      data: { unit: 'carton' },
    });
  });

  it('leaves the trail able to say which record changed, and from what', async () => {
    const f = fixture({ items: [item()] });

    await f.run('Code,Name (English),Name (Arabic),Sale price\nI1,Widget,قطعة,12\n');

    const [input, tx] = f.recordRequired.mock.calls[0] as [Record<string, unknown>, unknown];
    const after = input.after as Record<string, unknown>;
    expect(after.changedTotal).toBe(1);
    expect(after.changed).toEqual([
      { code: 'I1', fields: { salePrice: { before: '10', after: '12' } } },
    ]);
    // Written inside the import's own transaction: a record that cannot be
    // written takes the rows with it.
    expect(tx).toBeDefined();
  });

  it('keeps the trail out of the write when nothing actually changed', async () => {
    const f = fixture({ items: [item()] });

    await f.run('Code,Name (English),Name (Arabic),Sale price\nI1,Widget,قطعة,10\n');

    const [input] = f.recordRequired.mock.calls[0] as unknown as [Record<string, unknown>];
    const after = input.after as Record<string, unknown>;
    expect(after.changedTotal).toBe(0);
    expect(after.changed).toEqual([]);
  });
});
