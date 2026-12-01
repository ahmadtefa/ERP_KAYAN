import { Prisma, StockDocumentKind } from '@prisma/client';

import { StockDocumentsService } from './stock-documents.service';

const D = (value: string | number) => new Prisma.Decimal(value);
const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE = '33333333-3333-4333-8333-333333333333';
const ITEM = '44444444-4444-4444-8444-444444444444';

/// An issue line that names no lot still leaves a lot: the draft is split over
/// the warehouse lots, earliest expiry first, and the query itself keeps
/// expired, quarantined, closed and written-off lots out of an issue.
/// Whatever the lots cannot cover stays on a line with no lot, as before.
describe('issue auto-pick from warehouse lots', () => {
  function makeService(lots: Array<{ id: string; remainingQuantity: Prisma.Decimal }>) {
    const tx = {
      $queryRaw: jest.fn(async () => []),
      $executeRaw: jest.fn(async () => 1),
      branch: { findFirst: jest.fn(async () => ({ id: BRANCH })) },
      item: {
        findFirst: jest.fn(async () => ({
          id: ITEM, isStockTracked: true, unit: 'piece', purchasePrice: D('4'),
          units: [{ id: 'u-piece', unit: 'piece', factor: D(1), isActive: true }],
        })),
      },
      itemBatch: {
        findFirst: jest.fn(async () => null),
        findMany: jest.fn(async (_args: {
          where: { status: { notIn: string[] }; OR: [{ expiryDate: null }, { expiryDate: { gte: Date } }] };
          orderBy: [{ expiryDate: { sort: string; nulls: string } }, { createdAt: string }];
        }) => lots),
      },
      storageLocation: { findFirst: jest.fn(async () => null) },
      stockDocument: {
        findFirst: jest.fn(async () => null),
        create: jest.fn(async ({ data }: { data: { documentNumber: string } }) => ({
          id: 'doc-1',
          documentNumber: data.documentNumber,
        })),
      },
      stockDocumentLine: { createMany: jest.fn(async (_args: { data: unknown[] }) => ({})) },
    };
    const prisma = {
      warehouse: { findFirst: jest.fn(async () => ({ id: WAREHOUSE })) },
      item: { findFirst: jest.fn(async () => null) },
      stockDocument: { findFirst: jest.fn() },
      fiscalPeriod: { findMany: jest.fn(async () => []) },
      $transaction: jest.fn(async (work: (client: unknown) => unknown) => work(tx)),
    };
    const service = new StockDocumentsService(
      prisma as never,
      { next: jest.fn(async () => 'IV-0001') } as never,
      {} as never,
      {} as never,
      { recordRequired: jest.fn(async () => undefined) } as never,
      { get: jest.fn() } as never,
      {} as never,
      { assertPostable: jest.fn() } as never,
      {} as never,
    );
    jest.spyOn(service, 'findOne').mockResolvedValue({ id: 'doc-1' } as never);
    return { service, tx };
  }

  const issue = (quantity: string) => ({
    kind: StockDocumentKind.ADJUSTMENT,
    voucherKind: 'ISSUE',
    idempotencyKey: `auto-pick-key-${quantity.replace('-', 'neg')}`,
    branchId: BRANCH,
    toWarehouseId: WAREHOUSE,
    documentDate: '2026-12-01',
    reason: 'صرف تشغيلي',
    counterpartyName: 'مستفيد',
    costCenterId: '77777777-7777-4777-8777-777777777777',
    lines: [{ itemId: ITEM, quantity }],
  });

  it('asks the lots query to keep expired, quarantined, closed and written-off lots out, earliest expiry first', async () => {
    const { service, tx } = makeService([{ id: 'lot-a', remainingQuantity: D('3') }]);
    await service.create(COMPANY, BRANCH, 'user-1', issue('-2') as never);
    const where = tx.itemBatch.findMany.mock.calls[0]![0].where;
    expect(where.status.notIn).toEqual(['CLOSED', 'WRITTEN_OFF', 'QUARANTINE']);
    expect(where.OR[0]).toEqual({ expiryDate: null });
    expect(where.OR[1].expiryDate.gte).toBeInstanceOf(Date);
    const orderBy = tx.itemBatch.findMany.mock.calls[0]![0].orderBy;
    expect(orderBy[0]).toEqual({ expiryDate: { sort: 'asc', nulls: 'last' } });
  });

  it('splits a line over the lots earliest-expiry first and leaves the uncovered rest unassigned', async () => {
    const { service, tx } = makeService([
      { id: 'lot-soon', remainingQuantity: D('3') },
      { id: 'lot-late', remainingQuantity: D('5') },
    ]);
    await service.create(COMPANY, BRANCH, 'user-1', issue('-10') as never);
    const created = tx.stockDocument.create.mock.calls[0]![0].data as unknown as { lines: { create: Array<{ batchId: string | null; quantity: Prisma.Decimal }> } };
    const lines = created.lines.create;
    expect(lines.map((line) => [line.batchId, line.quantity.toString()])).toEqual([
      ['lot-soon', '-3'],
      ['lot-late', '-5'],
      [null, '-2'],
    ]);
  });
});
