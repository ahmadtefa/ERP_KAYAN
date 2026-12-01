import { ConflictException, NotFoundException } from '@nestjs/common';
import { fakeLedger } from '../../testing/stock-ledger.fake';
import { Prisma } from '@prisma/client';

import { ItemsService, barcodeCandidates } from './items.service';

const baseItem = {
  id: 'item-1',
  companyId: 'company-1',
  code: 'IT-1',
  nameEn: 'Sugar',
  nameAr: 'سكر',
  unit: 'piece',
  barcode: '2000000000423',
  salePrice: new Prisma.Decimal('10.0000'),
  purchasePrice: new Prisma.Decimal('7.0000'),
  reorderLevel: new Prisma.Decimal(0),
  taxRate: null,
  isStockTracked: true,
  isActive: true,
  categoryId: null,
  notes: null,
  createdAt: new Date('2026-10-27T00:00:00Z'),
  units: [],
};

const carton = {
  id: 'unit-carton',
  unit: 'carton',
  factor: new Prisma.Decimal('24'),
  barcode: '2000000000505',
  salePrice: new Prisma.Decimal('220.0000'),
  purchasePrice: new Prisma.Decimal('160.0000'),
};

function build() {
  const prisma = {
    item: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      update: jest.fn(),
      create: jest.fn(),
    },
    itemUnit: { findFirst: jest.fn().mockResolvedValue(null), count: jest.fn().mockResolvedValue(0) },
    // The scan-ambiguity check: first call lists colliding items, second
    // colliding units. Empty by default - one row on the label, nothing else.
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn(),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new ItemsService(
    prisma as any,
    audit as any,
    {} as any,
    {} as any,
    {} as any,
    fakeLedger() as any,
  );
  return { service, prisma, audit };
}

describe('ItemsService barcode lookup', () => {
  it('resolves an item barcode to the item itself, one base unit per scan', async () => {
    const { service, prisma } = build();
    prisma.item.findFirst.mockResolvedValue({ ...baseItem, units: [carton] });

    const result = await service.findByBarcode('company-1', '2000000000423');

    expect(result.matched).toBe('item');
    expect(result.unit).toBe('piece');
    expect(result.factor).toBe('1.000000');
    // A whole base unit per scan is exact at both the ledger scale and the
    // six-decimal unit factor, so it never needs rounding to be tellable.
    expect(result.quantityPerScan).toBe('1.000000');
    expect(result.quantityPerScanFitsLedgerScale).toBe(true);
    expect(result.item.code).toBe('IT-1');
    expect(result.units.map((unit: { unit: string }) => unit.unit)).toEqual(['carton']);
  });

  it('resolves a unit barcode to that unit and its saved factor', async () => {
    const { service, prisma } = build();
    prisma.item.findFirst.mockResolvedValue(null);
    prisma.itemUnit.findFirst.mockResolvedValue({ ...carton, item: { ...baseItem, units: [carton] } });

    const result = await service.findByBarcode('company-1', '2000000000505');

    expect(result.matched).toBe('unit');
    expect(result.unit).toBe('carton');
    expect(result.factor).toBe('24.000000');
    // One scan of a carton is 24 base units, taken from the saved factor.
    // The exact factor is returned unrounded: a 1.000000-factor scale (three
    // decimal places) could not hold e.g. a 1/3 case, and the caller has to
    // know that before it posts a document rather than lose stock silently.
    expect(result.quantityPerScan).toBe('24.000000');
    expect(result.quantityPerScanFitsLedgerScale).toBe(true);
    // The unit's own price wins over the item's.
    expect(result.salePrice).toBe('220.0000');
  });

  it('flags a scanned unit whose factor cannot be held by the ledger scale', async () => {
    const { service, prisma } = build();
    const thirdOfCarton = {
      ...carton,
      id: 'unit-third',
      unit: 'third',
      barcode: '2000000000777',
      // 1/3 of a base unit per scan: cannot be expressed at 4 decimal places.
      factor: new Prisma.Decimal('0.333333'),
    };
    prisma.item.findFirst.mockResolvedValue(null);
    prisma.itemUnit.findFirst.mockResolvedValue({
      ...thirdOfCarton,
      item: { ...baseItem, units: [thirdOfCarton] },
    });

    const result = await service.findByBarcode('company-1', '2000000000777');

    // The exact factor is still reported, so nothing is silently rounded...
    expect(result.factor).toBe('0.333333');
    expect(result.quantityPerScan).toBe('0.333333');
    // ...and the flag tells the caller one scan cannot be posted exactly.
    expect(result.quantityPerScanFitsLedgerScale).toBe(false);
  });

  it('says so when no item or unit carries the code', async () => {
    const { service, prisma } = build();
    prisma.item.findFirst.mockResolvedValue(null);
    prisma.itemUnit.findFirst.mockResolvedValue(null);

    await expect(service.findByBarcode('company-1', '999')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('withholds the cost from a caller who may not read it', async () => {
    const { service, prisma } = build();
    prisma.item.findFirst.mockResolvedValue({ ...baseItem, units: [carton] });

    const result = await service.findByBarcode('company-1', '2000000000423', false);

    expect(result.purchasePrice).toBeNull();
    expect((result.item as { purchasePrice: unknown }).purchasePrice).toBeNull();
    // The selling price is a different figure and stays.
    expect(result.salePrice).toBe('10.0000');
  });

  it('finds an item whose label lost or gained a leading zero', async () => {
    const { service, prisma } = build();
    prisma.item.findFirst.mockImplementation(async (args: { where: { barcode: string } }) =>
      args.where.barcode === '0036000291452' ? { ...baseItem, barcode: '0036000291452' } : null);
    prisma.$queryRaw
      .mockResolvedValueOnce([{ id: 'item-1', code: 'IT-1' }])
      .mockResolvedValueOnce([]);

    const result = await service.findByBarcode('company-1', '036000291452');

    expect(result.matched).toBe('item');
    expect(barcodeCandidates('abc123')).toEqual(['abc123']);
    expect(barcodeCandidates('0012')).toContain('12');
  });

  it('refuses to guess when one code sits on two items', async () => {
    const { service, prisma } = build();
    prisma.item.findFirst.mockResolvedValue(baseItem);
    prisma.$queryRaw
      .mockResolvedValueOnce([
        { id: 'item-1', code: 'IT-1' },
        { id: 'item-2', code: 'IT-2' },
      ])
      .mockResolvedValueOnce([]);

    await expect(service.findByBarcode('company-1', '2000000000423')).rejects.toMatchObject({
      response: { code: 'BARCODE_DUPLICATE_ON_SCAN' },
    });
  });

  it('refuses to guess when an item and a carton unit carry the same label', async () => {
    const { service, prisma } = build();
    // The item carries "123" and its carton unit carries "0123": one label,
    // two rows. The item match must not win silently, because picking it
    // counts one piece where the operator held one carton of 24.
    prisma.item.findFirst.mockImplementation(async (args: { where: { barcode: string } }) =>
      args.where.barcode === '123' ? { ...baseItem, barcode: '123' } : null);
    prisma.$queryRaw
      .mockResolvedValueOnce([{ id: 'item-1', code: 'IT-1' }])
      .mockResolvedValueOnce([{ id: 'unit-carton', unit: 'carton', code: 'IT-1' }]);

    await expect(service.findByBarcode('company-1', '0123')).rejects.toMatchObject({
      response: { code: 'BARCODE_DUPLICATE_ON_SCAN' },
    });
  });

  it('refuses a code the item own unit already carries, as the trigger does', async () => {
    const { service, prisma } = build();
    prisma.item.findFirst
      .mockResolvedValueOnce({ id: 'item-1', code: 'IT-1', barcode: null })
      .mockResolvedValueOnce(null);
    // The clashing unit belongs to item-1 itself: the service used to wave
    // this through and let the database trigger answer with an uncoded error.
    prisma.itemUnit.findFirst.mockResolvedValue({
      id: 'unit-carton',
      unit: 'carton',
      item: { code: 'IT-1' },
    });

    await expect(
      service.assignBarcode('company-1', 'user-1', 'item-1', '2000000000505'),
    ).rejects.toMatchObject({
      response: { code: 'BARCODE_TAKEN_UNIT' },
    });
  });

  it('requires a code', async () => {
    const { service } = build();
    await expect(service.findByBarcode('company-1', '   ')).rejects.toThrow(/required/);
  });
});

describe('ItemsService barcode assignment', () => {
  it('refuses a manual code another item already uses', async () => {
    const { service, prisma } = build();
    prisma.item.findFirst
      .mockResolvedValueOnce({ id: 'item-1', code: 'IT-1', barcode: null })
      .mockResolvedValueOnce({ code: 'IT-2' });
    prisma.itemUnit.findFirst.mockResolvedValue(null);

    await expect(
      service.assignBarcode('company-1', 'user-1', 'item-1', '123456'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses a manual code that belongs to a unit of the same item', async () => {
    const { service, prisma } = build();
    prisma.item.findFirst
      .mockResolvedValueOnce({ id: 'item-1', code: 'IT-1', barcode: null })
      .mockResolvedValueOnce(null);
    prisma.itemUnit.findFirst.mockResolvedValue({
      id: 'unit-carton',
      unit: 'carton',
      item: { code: 'IT-1' },
    });

    await expect(
      service.assignBarcode('company-1', 'user-1', 'item-1', '2000000000505'),
    ).rejects.toThrow(/already assigned to unit carton/);
  });

  it('generates an internal code when none is supplied, and audits the change', async () => {
    const { service, prisma, audit } = build();
    prisma.item.findFirst
      .mockResolvedValueOnce({ id: 'item-1', code: 'IT-1', barcode: null })
      .mockResolvedValue(null);
    prisma.itemUnit.findFirst.mockResolvedValue(null);
    prisma.item.update.mockImplementation(async ({ data }: any) => ({
      ...baseItem,
      barcode: data.barcode,
      units: [],
    }));

    const result = await service.assignBarcode('company-1', 'user-1', 'item-1', null);

    const assigned = (result as { barcode: string }).barcode;
    expect(assigned).toMatch(/^200\d{10}$/);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ entity: 'items', entityId: 'item-1' }),
    );
  });
});

describe('ItemsService default units', () => {
  /// The invoice editor chooses its starting unit from these two flags. They
  /// were on the item-unit settings screen and in the database, but never in
  /// the items payload the editor reads - so every item defaulted to its base
  /// unit however the catalogue was configured, and a scan had to be corrected
  /// by hand on every line.
  const itemWithDefaults = {
    ...baseItem,
    units: [
      { ...carton, id: 'unit-piece', unit: 'piece', factor: new Prisma.Decimal('1'), barcode: null, isActive: true, isDefaultSale: false, isDefaultPurchase: false },
      { ...carton, isActive: true, isDefaultSale: true, isDefaultPurchase: false },
      { ...carton, id: 'unit-pallet', unit: 'pallet', factor: new Prisma.Decimal('2400'), barcode: null, isActive: true, isDefaultSale: false, isDefaultPurchase: true },
    ],
  };

  it('sends the default selling and purchasing unit with the item', async () => {
    const { service, prisma } = build();
    prisma.$transaction.mockResolvedValue([[itemWithDefaults], 1]);

    const result = await service.findAll('company-1', {});

    const units = (result.items[0] as { units: Array<Record<string, any>> }).units ?? [];
    const byName = Object.fromEntries(units.map((unit) => [unit.unit, unit]));
    expect(byName['carton'].isDefaultSale).toBe(true);
    expect(byName['carton'].isDefaultPurchase).toBe(false);
    expect(byName['pallet'].isDefaultPurchase).toBe(true);
    expect(byName['piece'].isDefaultSale).toBe(false);
  });

  it('sends them on a single item read too, which the picker uses', async () => {
    const { service, prisma } = build();
    prisma.item.findFirst.mockResolvedValue(itemWithDefaults);

    const result = await service.findOne('company-1', 'item-1');

    const cartonUnit = (result.units ?? []).find((unit) => unit.unit === 'carton')!;
    expect(cartonUnit.isDefaultSale).toBe(true);
  });

  it('sends them with a barcode lookup, so a scan knows the default', async () => {
    const { service, prisma } = build();
    prisma.item.findFirst.mockResolvedValue(itemWithDefaults);

    const result = await service.findByBarcode('company-1', '2000000000423');

    const cartonUnit = (result.units ?? []).find((unit) => unit.unit === 'carton')!;
    expect(cartonUnit.isDefaultSale).toBe(true);
    expect(cartonUnit.isDefaultPurchase).toBe(false);
  });
});

describe('ItemsService cost exposure', () => {
  it('lists items without the cost for a caller without the cost permission', async () => {
    const { service, prisma } = build();
    prisma.$transaction.mockResolvedValue([[baseItem], 1]);

    const result = await service.findAll('company-1', {}, false);

    expect((result.items[0] as { purchasePrice: unknown }).purchasePrice).toBeNull();
    expect(result.items[0].salePrice).toBe('10.0000');
  });

  it('keeps the cost for a caller who may read it', async () => {
    const { service, prisma } = build();
    prisma.$transaction.mockResolvedValue([[baseItem], 1]);

    const result = await service.findAll('company-1', {});

    expect(result.items[0].purchasePrice).toBe('7.0000');
  });
});
