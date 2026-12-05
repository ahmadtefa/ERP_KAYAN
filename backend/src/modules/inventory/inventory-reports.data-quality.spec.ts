import { Prisma } from '@prisma/client';
import { InventoryReportsService } from './inventory-reports.service';

/// What the shop should fix in its catalogue: the same barcode twice, no price, no category. Read-only.
describe('inventory data quality', () => {
  const serviceWith = (items: unknown[]) => {
    const prisma = { item: { findMany: jest.fn().mockResolvedValue(items) } } as never;
    return new InventoryReportsService(prisma, {} as never, {} as never);
  };
  const item = (over: Record<string, unknown>) => ({
    id: 'i1', code: 'A1', nameEn: 'Tea', nameAr: 'شاي', unit: 'قطعة', barcode: null,
    salePrice: new Prisma.Decimal(10), purchasePrice: new Prisma.Decimal(7), isStockTracked: true,
    categoryId: 'c1', isActive: true, units: [], ...over,
  });

  it('names a barcode that two items share, and one that a unit shares with another item', async () => {
    const out = await serviceWith([
      item({ id: 'i1', code: 'A1', barcode: '7001' }),
      item({ id: 'i2', code: 'A2', barcode: '7001' }),
      item({ id: 'i3', code: 'A3', barcode: null, units: [{ unit: 'كرتونة', barcode: '9009' }] }),
      item({ id: 'i4', code: 'A4', barcode: '9009' }),
    ]).dataQuality('c');
    expect(out.totals.duplicateBarcodes).toBe(2);
    expect(out.duplicateBarcodes.map((row) => row.barcode).sort()).toEqual(['7001', '9009']);
    expect(out.duplicateBarcodes.find((row) => row.barcode === '7001')!.count).toBe(2);
  });

  it('does not call an empty barcode a duplicate', async () => {
    const out = await serviceWith([item({ id: 'i1', barcode: '' }), item({ id: 'i2', barcode: null })]).dataQuality('c');
    expect(out.totals.duplicateBarcodes).toBe(0);
  });

  it('lists an active item with no price and one with no category, and leaves the inactive ones out', async () => {
    const out = await serviceWith([
      item({ id: 'i1', code: 'A1' }),
      item({ id: 'i2', code: 'A2', salePrice: new Prisma.Decimal(0) }),
      item({ id: 'i3', code: 'A3', categoryId: null }),
      item({ id: 'i4', code: 'A4', salePrice: new Prisma.Decimal(0), categoryId: null, isActive: false }),
    ]).dataQuality('c');
    expect(out.noSalePrice.map((row) => row.code)).toEqual(['A2']);
    expect(out.noCategory.map((row) => row.code)).toEqual(['A3']);
    expect(out.totals).toEqual({ duplicateBarcodes: 0, noSalePrice: 1, noCategory: 1, noCost: 0 });
    expect(out.truncated).toBe(false);
  });

  it('names a stock-tracked item with no known cost, and leaves a service line out', async () => {
    const out = await serviceWith([
      item({ id: 'i1', code: 'A1', purchasePrice: null }),
      item({ id: 'i2', code: 'A2', purchasePrice: new Prisma.Decimal(0) }),
      item({ id: 'i3', code: 'A3', purchasePrice: new Prisma.Decimal(5) }),
      item({ id: 'i4', code: 'A4', purchasePrice: null, isStockTracked: false }),
    ]).dataQuality('c');
    expect(out.noCost.map((row) => row.code)).toEqual(['A1', 'A2']);
    expect(out.totals.noCost).toBe(2);
  });

  it('a clean catalogue comes back empty, not as an error', async () => {
    const out = await serviceWith([item({ id: 'i1' }), item({ id: 'i2', code: 'A2', barcode: '7002' })]).dataQuality('c');
    expect(out).toMatchObject({ duplicateBarcodes: [], totals: { duplicateBarcodes: 0, noSalePrice: 0, noCategory: 0 } });
  });
});
