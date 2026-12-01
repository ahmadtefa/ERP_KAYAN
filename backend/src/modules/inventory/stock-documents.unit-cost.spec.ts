import { InvoiceStatus, Prisma, StockDocumentKind } from '@prisma/client';

import { StockDocumentsService } from './stock-documents.service';

const D = (value: string | number) => new Prisma.Decimal(value);
const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE = '55555555-5555-4555-8555-555555555555';
const MILK = '33333333-3333-4333-8333-333333333333';

/// 25 cartons of 24 pieces at 24.00 a carton is 600.00. Read as a base-unit
/// price the same line would be 14400.00, which overvalues the goods 24 times.
const cartonsOf24 = {
  id: MILK,
  code: 'MILK',
  isStockTracked: true,
  unit: 'علبة',
  purchasePrice: D('2.5'),
  requiresBatch: false,
  units: [
    { id: 'u-piece', unit: 'علبة', factor: D(1), isActive: true },
    { id: 'u-carton', unit: 'كرتونة', factor: D(24), isActive: true },
  ],
};

function makeService(item: unknown = cartonsOf24) {
  const tx = {
    $queryRaw: jest.fn(async () => []),
    $executeRaw: jest.fn(async () => 1),
    branch: { findFirst: jest.fn(async () => ({ id: BRANCH })) },
    item: { findFirst: jest.fn(async () => item) },
    itemBatch: { findFirst: jest.fn() },
    storageLocation: { findFirst: jest.fn() },
    stockDocument: {
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }: { data: { documentNumber: string } }) => ({
        id: 'doc-1',
        documentNumber: data.documentNumber,
      })),
    },
  };
  const prisma = {
    warehouse: { findFirst: jest.fn(async () => ({ id: WAREHOUSE })) },
    item: { findFirst: jest.fn(async () => item) },
    stockDocument: { findFirst: jest.fn() },
    fiscalPeriod: { findMany: jest.fn(async () => []) },
    $transaction: jest.fn(async (work: (client: unknown) => unknown) => work(tx)),
  };
  const service = new StockDocumentsService(
    prisma as never,
    { next: jest.fn(async () => 'RV-0001') } as never,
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

const receipt = (line: Record<string, unknown>, key = 'unit-cost-key-00001') => ({
  kind: StockDocumentKind.ADJUSTMENT,
  voucherKind: 'RECEIPT',
  idempotencyKey: key,
  branchId: BRANCH,
  toWarehouseId: WAREHOUSE,
  documentDate: '2026-10-27',
  reason: 'شراء',
  counterpartyName: 'مورد',
  lines: [line],
});

describe('receipt cost follows the unit entered', () => {
  it('25 cartons of 24 at 24.00 a carton is 600.00, kept as 600 base pieces at 1.00', async () => {
    const { service, tx } = makeService();
    await service.create(COMPANY, BRANCH, 'user-1', receipt({
      itemId: MILK,
      quantity: '25',
      unitName: 'كرتونة',
      unitCost: '24',
    }) as never);

    const line = (tx.stockDocument.create.mock.calls[0] as unknown as [{ data: { lines: { create: Array<Record<string, Prisma.Decimal>> } } }])[0]
      .data.lines.create[0];
    expect(line.quantity.toFixed(4)).toBe('600.0000');
    expect(line.unitQuantity?.toFixed(4)).toBe('25.0000');
    expect(line.unitFactor?.toFixed(6)).toBe('24.000000');
    expect(line.unitCost.toFixed(4)).toBe('1.0000');
    expect(line.unitCost.mul(line.quantity).toFixed(4)).toBe('600.0000');
  });

  it('a line entered in the base unit keeps the typed cost as it stands', async () => {
    const { service, tx } = makeService();
    await service.create(COMPANY, BRANCH, 'user-1', receipt({
      itemId: MILK,
      quantity: '600',
      unitCost: '1',
    }, 'unit-cost-key-00002') as never);

    const line = (tx.stockDocument.create.mock.calls[0] as unknown as [{ data: { lines: { create: Array<Record<string, Prisma.Decimal>> } } }])[0]
      .data.lines.create[0];
    expect(line.unitCost.toFixed(4)).toBe('1.0000');
    expect(line.quantity.toFixed(4)).toBe('600.0000');
  });

  it('a keeper receipt keeps the catalogue price, which is already per base unit', async () => {
    const { service, tx } = makeService();
    await service.create(COMPANY, BRANCH, 'user-1', receipt({
      itemId: MILK,
      quantity: '25',
      unitName: 'كرتونة',
    }, 'unit-cost-key-00003') as never, false);

    const line = (tx.stockDocument.create.mock.calls[0] as unknown as [{ data: { lines: { create: Array<Record<string, Prisma.Decimal>> } } }])[0]
      .data.lines.create[0];
    // 2.5 per base piece, 600 pieces: 1500.00. Dividing by 24 would read the
    // catalogue price as a carton price and quarter the value.
    expect(line.unitCost.toFixed(4)).toBe('2.5000');
    expect(line.unitCost.mul(line.quantity).toFixed(4)).toBe('1500.0000');
  });

  it('the voucher detail reports the cost per entered unit next to the base-unit cost', async () => {
    const document = {
      id: 'doc-1',
      documentNumber: 'RV-1',
      kind: 'ADJUSTMENT',
      voucherKind: 'RECEIPT',
      documentDate: new Date('2026-10-27T00:00:00Z'),
      status: InvoiceStatus.DRAFT,
      reason: 'شراء',
      notes: null,
      journalEntryId: null,
      postedAt: null,
      createdAt: new Date('2026-10-27T00:00:00Z'),
      branch: { code: 'MAIN', nameEn: 'Main', nameAr: 'الرئيسي' },
      costCenterId: null,
      lines: [{
        id: 'l1',
        lineNumber: 1,
        itemId: MILK,
        item: { code: 'MILK', nameEn: 'Milk', nameAr: 'لبن', unit: 'علبة' },
        unitName: 'كرتونة',
        unitFactor: D(24),
        unitQuantity: D(25),
        quantity: D(600),
        unitCost: D(1),
        totalCost: D(600),
        countedQuantity: null,
        notes: null,
      }],
    };
    const prisma = { stockDocument: { findFirst: jest.fn(async () => document) }, fiscalPeriod: { findMany: jest.fn(async () => []) } };
    const service = new StockDocumentsService(
      prisma as never, {} as never, {} as never, {} as never, {} as never,
      {} as never, {} as never, {} as never, {} as never,
    );
    const allowed = await service.findOne(COMPANY, 'doc-1', true);
    expect(allowed.lines[0].unitCost).toBe('1.0000');
    expect(allowed.lines[0].unitCostEntered).toBe('24.0000');
    const hidden = await service.findOne(COMPANY, 'doc-1', false);
    expect(hidden.lines[0].unitCostEntered).toBeNull();
  });
});

describe('editing a receipt keeps the cost per entered unit', () => {
  const saved = () => ({
    id: 'doc',
    voucherKind: 'RECEIPT',
    status: InvoiceStatus.DRAFT,
    editVersion: 2,
    reviewedAt: new Date(),
    approvedAt: new Date(),
    documentDate: new Date('2026-10-27'),
    toWarehouseId: WAREHOUSE,
    counterpartyName: 'مورد',
    reason: 'شراء',
    notes: null,
    costCenterId: null,
    lines: [{
      id: 'line',
      itemId: MILK,
      quantity: D(600),
      unitCost: D(1),
      unitName: 'كرتونة',
      unitFactor: D(24),
      unitQuantity: D(25),
      notes: null,
    }],
  });

  function harness() {
    const original = saved();
    const tx = {
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: 'doc' }])
        .mockResolvedValueOnce([]),
      $executeRaw: jest.fn(),
      stockDocument: {
        findUniqueOrThrow: jest.fn(async () => original),
        update: jest.fn(async (_arg: unknown) => { void _arg; }),
      },
      stockDocumentLine: { deleteMany: jest.fn(), createMany: jest.fn(async (_arg: unknown) => { void _arg; }) },
      warehouse: { findFirst: jest.fn(async () => ({ id: WAREHOUSE })) },
      costCenter: { findMany: jest.fn(async () => []) },
      item: { findFirst: jest.fn(async () => cartonsOf24) },
    };
    const prisma = { $transaction: jest.fn(async (work: (client: unknown) => unknown) => work(tx)) };
    const service = new StockDocumentsService(
      prisma as never, {} as never, {} as never, {} as never,
      { recordRequired: jest.fn() } as never, {} as never, {} as never,
      { assertPostable: jest.fn() } as never, {} as never,
    );
    jest.spyOn(service, 'findOne').mockResolvedValue({ id: 'doc' } as never);
    return { service, tx };
  }

  it('a re-saved cost of 24.00 a carton is stored again as 1.00 a piece', async () => {
    const { service, tx } = harness();
    await service.updateVoucher(COMPANY, BRANCH, 'user-1', 'doc', {
      idempotencyKey: 'stock-voucher-edit-key-00002',
      expectedVersion: 2,
      documentDate: '2026-10-27',
      toWarehouseId: WAREHOUSE,
      counterpartyName: 'مورد',
      reason: 'شراء',
      lines: [{ id: 'line', itemId: MILK, unitName: 'كرتونة', quantity: '25', unitCost: '24' }],
    } as never, true);

    const line = (tx.stockDocumentLine.createMany.mock.calls[0] as unknown as [{ data: Array<Record<string, Prisma.Decimal>> }])[0].data[0];
    expect(line.quantity.toFixed(4)).toBe('600.0000');
    expect(line.unitCost.toFixed(4)).toBe('1.0000');
  });
});
