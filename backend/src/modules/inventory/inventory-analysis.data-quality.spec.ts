import { Prisma } from '@prisma/client';
import { InventoryAnalysisService } from './inventory-analysis.service';

/// What the shop should fix in its catalogue: the same barcode twice, no price,
/// no category, no known cost. Read-only, and it is reached through the same
/// slug route the reports screen and its CSV export use.
describe('inventory data quality', () => {
  const serviceWith = (items: unknown[]) => {
    const prisma = { item: { findMany: jest.fn().mockResolvedValue(items) } } as never;
    return new InventoryAnalysisService(prisma);
  };
  const run = async (items: unknown[]) =>
    (await serviceWith(items).run('data-quality', 'c', {}, null)) as any;
  const item = (over: Record<string, unknown>) => ({
    id: 'i1', code: 'A1', nameEn: 'Tea', nameAr: 'شاي', unit: 'قطعة', barcode: null,
    salePrice: new Prisma.Decimal(10), purchasePrice: new Prisma.Decimal(7), isStockTracked: true,
    categoryId: 'c1', isActive: true, units: [], ...over,
  });

  it('names a barcode that two items share, and one that a unit shares with another item', async () => {
    const out = await run([
      item({ id: 'i1', code: 'A1', barcode: '7001' }),
      item({ id: 'i2', code: 'A2', barcode: '7001' }),
      item({ id: 'i3', code: 'A3', barcode: null, units: [{ unit: 'كرتونة', barcode: '9009' }] }),
      item({ id: 'i4', code: 'A4', barcode: '9009' }),
    ]);
    expect(out.totals.duplicateBarcodes).toBe(2);
    expect(out.duplicateBarcodes.map((row: any) => row.barcode).sort()).toEqual(['7001', '9009']);
    expect(out.duplicateBarcodes.find((row: any) => row.barcode === '7001').count).toBe(2);
  });

  it('does not call an empty barcode a duplicate', async () => {
    const out = await run([item({ id: 'i1', barcode: '' }), item({ id: 'i2', barcode: null })]);
    expect(out.totals.duplicateBarcodes).toBe(0);
  });

  it('lists an active item with no price and one with no category, and leaves the inactive ones out', async () => {
    const out = await run([
      item({ id: 'i1', code: 'A1' }),
      item({ id: 'i2', code: 'A2', salePrice: new Prisma.Decimal(0) }),
      item({ id: 'i3', code: 'A3', categoryId: null }),
      item({ id: 'i4', code: 'A4', salePrice: new Prisma.Decimal(0), categoryId: null, isActive: false }),
    ]);
    expect(out.noSalePrice.map((row: any) => row.code)).toEqual(['A2']);
    expect(out.noCategory.map((row: any) => row.code)).toEqual(['A3']);
    expect(out.totals).toEqual({ duplicateBarcodes: 0, noSalePrice: 1, noCategory: 1, noCost: 0 });
    expect(out.truncated).toBe(false);
  });

  it('names a stock-tracked item with no known cost, and leaves a service line out', async () => {
    const out = await run([
      item({ id: 'i1', code: 'A1', purchasePrice: null }),
      item({ id: 'i2', code: 'A2', purchasePrice: new Prisma.Decimal(0) }),
      item({ id: 'i3', code: 'A3', purchasePrice: new Prisma.Decimal(5) }),
      item({ id: 'i4', code: 'A4', purchasePrice: null, isStockTracked: false }),
    ]);
    expect(out.noCost.map((row: any) => row.code)).toEqual(['A1', 'A2']);
    expect(out.totals.noCost).toBe(2);
  });

  it('a clean catalogue comes back empty, not as an error', async () => {
    const out = await run([item({ id: 'i1' }), item({ id: 'i2', code: 'A2', barcode: '7002' })]);
    expect(out).toMatchObject({ duplicateBarcodes: [], totals: { duplicateBarcodes: 0, noSalePrice: 0, noCategory: 0 } });
    expect(out.rows).toEqual([]);
  });

  it('gives the screen one row per thing to fix, carrying the shop name and the barcode', async () => {
    const out = await run([
      item({ id: 'i1', code: 'A1', nameAr: 'شاي', barcode: '7001' }),
      item({ id: 'i2', code: 'A2', nameAr: '', nameEn: 'Tea box', barcode: '7001' }),
      item({ id: 'i3', code: 'A3', salePrice: new Prisma.Decimal(0) }),
      item({ id: 'i4', code: 'A4', categoryId: null }),
      item({ id: 'i5', code: 'A5', purchasePrice: null }),
    ]);
    const kinds = out.rows.map((row: any) => row.kind);
    expect(kinds.filter((kind: string) => kind === 'duplicateBarcode')).toHaveLength(2);
    expect(kinds).toContain('noSalePrice');
    expect(kinds).toContain('noCategory');
    expect(kinds).toContain('noCost');
    const duplicate = out.rows.find((row: any) => row.kind === 'duplicateBarcode' && row.itemCode === 'A2');
    expect(duplicate).toMatchObject({ itemName: 'Tea box', barcode: '7001', copies: 2 });
    expect(out.slug).toBe('data-quality');
  });
});
