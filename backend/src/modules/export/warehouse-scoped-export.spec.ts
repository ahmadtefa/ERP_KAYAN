import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DocumentsService } from './documents.service';
import { ListTablesService } from './list-tables.service';

const grant = (warehouseId: string) => ({ warehouseId, canView: true, canReceive: false, canIssue: false, canTransfer: false, canCount: false, canApprove: false, canSeeCost: false });

describe('warehouse-limited accounts and exports', () => {
  it('refuses a single stock voucher of a warehouse the account was not granted', async () => {
    const doc = { id: 'd', documentNumber: 'SA-1', voucherKind: 'ISSUE', documentDate: new Date('2026-11-04'), status: 'POSTED', toWarehouseId: 'w2', fromWarehouseId: null,
      branch: { nameAr: 'ف', nameEn: 'B' }, toWarehouse: { nameAr: 'م', nameEn: 'W' }, costCenter: null, lines: [] };
    const service = new DocumentsService({ stockDocument: { findFirst: jest.fn().mockResolvedValue(doc) } } as never);
    const user = { userId: 'u', warehouseAccess: [grant('w1')] };
    await expect(service.build('stock-voucher', 'c', 'd', 'en', null, user)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.build('stock-voucher', 'c', 'd', 'en', null, { userId: 'u', warehouseAccess: [grant('w2')] })).resolves.toBeDefined();
    await expect(service.build('stock-voucher', 'c', 'd', 'en', null, null)).resolves.toBeDefined();
  });

  it('narrows the item ledger to the account\'s warehouses and totals only those', async () => {
    const mv = (q: string) => ({ direction: 'IN', quantity: new Prisma.Decimal(q), totalCost: new Prisma.Decimal(q), unitCost: new Prisma.Decimal(1), movementDate: new Date('2026-03-01'),
      createdAt: new Date('2026-03-01'), referenceType: 'X', referenceNumber: 'R', warehouse: { code: 'W1', nameEn: 'W1', nameAr: 'W1' }, batch: null });
    const findMany = jest.fn().mockResolvedValue([mv('5')]);
    const prisma = { item: { findFirst: jest.fn().mockResolvedValue({ code: 'I', nameEn: 'I', nameAr: 'I', unit: 'pc' }) },
      stockBalance: { findMany: jest.fn().mockResolvedValue([{ quantity: new Prisma.Decimal('999'), value: new Prisma.Decimal('999') }]) },
      stockMovement: { findMany } };
    const service = new ListTablesService(prisma as never);
    const table = await service.stockLedger('c', { itemId: 'i', warehouseIds: ['w1'] });
    expect(findMany.mock.calls[0][0].where.warehouseId).toEqual({ in: ['w1'] });
    expect(JSON.stringify(table)).not.toContain('999');
  });
});
