import { InvoiceStatus, Prisma } from '@prisma/client';

import { InventoryReportsService } from './inventory-reports.service';

/// A count session creates its adjustment before it posts, so a failed post can
/// leave a draft attached to the session. The variance report must read only
/// what moved stock: a draft would report a difference that never reached the
/// ledger, and a reversed count is undone.
describe('stock take variance report reads posted documents only', () => {
  function build(prisma: Record<string, unknown>) {
    return new InventoryReportsService(
      prisma as never,
      { record: jest.fn() } as never,
      { get: jest.fn() } as never,
    );
  }

  it('asks the database for posted documents', async () => {
    const prisma = {
      stockDocument: { findMany: jest.fn(async () => []) },
      stockTakeLine: { findMany: jest.fn(async () => []) },
    };
    const report = build(prisma);
    await report.stockTakeVariance('c1', {}, true);
    const where = (prisma.stockDocument.findMany.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0].where;
    expect(where.status).toBe(InvoiceStatus.POSTED);
    expect(where.deletedAt).toBeNull();
    expect(where.companyId).toBe('c1');
  });

  it('reports the counted figure and the variance of a posted session adjustment', async () => {
    const documents = [{
      id: 'doc-1',
      documentNumber: 'ADJ-1',
      documentDate: new Date('2026-11-02T00:00:00Z'),
      kind: 'ADJUSTMENT',
      status: InvoiceStatus.POSTED,
      stockTakeSessionId: 's1',
      branch: { code: 'MAIN' },
      toWarehouse: { code: 'WH-A' },
      lines: [{
        lineNumber: 1,
        itemId: 'i-1',
        item: { code: 'SKU-1', nameEn: 'Cable', nameAr: 'كابل', unit: 'piece' },
        unitName: null,
        unitFactor: null,
        unitQuantity: null,
        quantity: new Prisma.Decimal(-2),
        countedQuantity: null,
        unitCost: new Prisma.Decimal('5'),
        notes: null,
        batchId: null,
        storageLocationId: null,
      }],
    }];
    const prisma = {
      stockDocument: { findMany: jest.fn(async () => documents) },
      stockTakeLine: {
        findMany: jest.fn(async () => [{
          sessionId: 's1',
          itemId: 'i-1',
          batchId: null,
          storageLocationId: null,
          countedQuantity: new Prisma.Decimal(8),
        }]),
      },
    };
    const report = build(prisma);
    const result = await report.stockTakeVariance('c1', {}, true);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].countedQuantity).toBe('8.0000');
    expect(result.rows[0].systemQuantity).toBe('10.0000');
    expect(result.rows[0].varianceQuantity).toBe('-2.0000');
    expect(result.rows[0].varianceValue).toBe('-10.0000');
    expect(result.totals.shortageValue).toBe('10.0000');
  });

  it('withholds the variance value from a caller who may not read costs', async () => {
    const prisma = {
      stockDocument: {
        findMany: jest.fn(async () => [{
          id: 'doc-1',
          documentNumber: 'ADJ-1',
          documentDate: new Date('2026-11-02T00:00:00Z'),
          kind: 'ADJUSTMENT',
          status: InvoiceStatus.POSTED,
          stockTakeSessionId: null,
          branch: { code: 'MAIN' },
          toWarehouse: null,
          lines: [{
            lineNumber: 1,
            itemId: 'i-1',
            item: { code: 'SKU-1', nameEn: 'Cable', nameAr: 'كابل', unit: 'piece' },
            unitName: null,
            unitFactor: null,
            unitQuantity: null,
            quantity: new Prisma.Decimal(-2),
            countedQuantity: new Prisma.Decimal(8),
            unitCost: new Prisma.Decimal('5'),
            notes: null,
            batchId: null,
            storageLocationId: null,
          }],
        }]),
      },
      stockTakeLine: { findMany: jest.fn(async () => []) },
    };
    const report = build(prisma);
    const result = await report.stockTakeVariance('c1', {}, false);
    expect(result.rows[0].varianceValue).toBeNull();
    expect(result.totals.netValue).toBeNull();
  });
});
