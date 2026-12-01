import { InventoryReportsService } from './inventory-reports.service';

/// A category code that belonged to a deleted category must refuse with the
/// coded retired message, mirroring the item-code rule - not fall through to
/// the database's unique index, which would answer a bare conflict for a code
/// that looks free.
describe('InventoryReportsService category codes', () => {
  function serviceWith(existing: { id: string; deletedAt: Date | null } | null) {
    const prisma = {
      itemCategory: {
        findFirst: jest.fn(async () => existing),
        create: jest.fn(async () => ({ id: 'new-id' })),
      },
    };
    const audit = { record: jest.fn(async () => undefined) };
    const service = new InventoryReportsService(prisma as never, audit as never, {} as never);
    return { service, prisma };
  }

  it('refuses to reuse a deleted category code with CATEGORY_CODE_RETIRED', async () => {
    const { service, prisma } = serviceWith({ id: 'old-id', deletedAt: new Date('2026-11-01') });
    await expect(service.createCategory('company', 'user', { code: 'CAT-1', nameEn: 'Cat', nameAr: 'تصنيف' })).rejects.toMatchObject({
      response: { code: 'CATEGORY_CODE_RETIRED' },
    });
    expect(prisma.itemCategory.create).not.toHaveBeenCalled();
  });

  it('still refuses a live duplicate with CATEGORY_CODE_TAKEN', async () => {
    const { service, prisma } = serviceWith({ id: 'live-id', deletedAt: null });
    await expect(service.createCategory('company', 'user', { code: 'CAT-1', nameEn: 'Cat', nameAr: 'تصنيف' })).rejects.toMatchObject({
      response: { code: 'CATEGORY_CODE_TAKEN' },
    });
    expect(prisma.itemCategory.create).not.toHaveBeenCalled();
  });

  it('creates a category whose code was never used', async () => {
    const { service, prisma } = serviceWith(null);
    await service.createCategory('company', 'user', { code: 'CAT-9', nameEn: 'Cat Nine', nameAr: 'تصنيف تسعة' });
    expect(prisma.itemCategory.create).toHaveBeenCalledTimes(1);
  });
});
