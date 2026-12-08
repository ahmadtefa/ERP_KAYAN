import { Prisma, StockDocumentKind } from '@prisma/client';

import { fakeLedger } from '../../testing/stock-ledger.fake';
import { StockDocumentsService } from './stock-documents.service';

const D = (value: string | number) => new Prisma.Decimal(value);
const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE = '33333333-3333-4333-8333-333333333333';
const ITEM = '44444444-4444-4444-8444-444444444444';
const USER = 'user-storekeeper';

/// A manual adjustment that puts goods on an item the books carry nothing for:
/// no balance, no cost history, nothing ever paid. The catalogue price stands
/// in so the goods do not enter at zero - and the movement says the figure is
/// an estimate, so no report presents it as a real cost. When there is not even
/// a catalogue price the line is refused: zero is not an honest answer.
function makeService(options: { catalogue?: string | null; shelf?: { quantity: string; value: string } } = {}) {
  const catalogue = options.catalogue === undefined ? '12' : options.catalogue;
  const document: Record<string, any> = {
    id: 'doc-adj',
    documentNumber: 'ADJ-2026-0001',
    companyId: COMPANY,
    branchId: BRANCH,
    fromBranchId: null,
    toBranchId: null,
    toWarehouseId: WAREHOUSE,
    fromWarehouseId: null,
    kind: StockDocumentKind.ADJUSTMENT,
    status: 'DRAFT',
    documentDate: new Date('2026-12-08T00:00:00.000Z'),
    reason: 'opening count',
    notes: null,
    costCenterId: null,
    createdBy: USER,
    approvedAt: null,
    approvedBy: null,
    lines: [
      {
        id: 'line-1',
        itemId: ITEM,
        quantity: D('5'),
        unitCost: D('0'),
        totalCost: D('0'),
        countedQuantity: null,
        batchId: null,
        lineNumber: 1,
        unitName: null,
        unitQuantity: null,
        unitFactor: null,
        storageLocationId: null,
        notes: null,
      },
    ],
  };

  const tx: Record<string, any> = {
    stockDocument: {
      updateMany: jest.fn(async () => ({ count: 1 })),
      findFirst: jest.fn(async () => document),
      update: jest.fn(async () => ({})),
    },
    stockDocumentLine: { update: jest.fn(async () => ({})) },
    item: {
      findFirst: jest.fn(async () => ({ purchasePrice: catalogue === null ? null : D(catalogue) })),
    },
    itemCostHistory: { findFirst: jest.fn(async () => null) },
    itemBatch: { findFirst: jest.fn(async () => null), updateMany: jest.fn(async () => ({ count: 1 })) },
    fiscalPeriod: { findFirst: jest.fn(async () => null) },
    $queryRaw: jest.fn(async () => []),
    $executeRaw: jest.fn(async () => 1),
  };
  const prisma = {
    item: { findFirst: jest.fn(async () => ({ purchasePrice: catalogue === null ? null : D(catalogue) })) },
    stockDocument: { findFirst: jest.fn(async () => document) },
    $transaction: jest.fn(async (work: (client: unknown) => unknown) => work(tx)),
  };
  const posting = { post: jest.fn(async () => ({ id: 'journal-1', entryNumber: 'JE-2026-0001' })) };
  const accounts = { resolve: jest.fn(async () => ({ inventory: 'acc-inventory', inventoryDifference: 'acc-difference' })) };
  const service = new StockDocumentsService(
    prisma as never,
    { next: jest.fn(async () => 'ADJ-2026-0001') } as never,
    posting as never,
    accounts as never,
    { recordRequired: jest.fn(async () => undefined), record: jest.fn(async () => undefined) } as never,
    { get: jest.fn(async () => ({ allowNegativeStock: false, segregationOfDuties: true })) } as never,
    {
      resolve: jest.fn(async () => WAREHOUSE),
      assertWarehouseAvailable: jest.fn(async () => undefined),
      lockForPosting: jest.fn(async () => undefined),
      availableQuantity: jest.fn(async () => D('0')),
    } as never,
    { assertPostable: jest.fn(async () => undefined) } as never,
    fakeLedger(options.shelf ? { position: options.shelf } : {}) as never,
  );
  // The branch book is stubbed: what is under test is the costing decision, not
  // the SQL that reads it.
  (service as any).balance = jest.fn(async () => ({
    quantity: D(options.shelf?.quantity ?? '0'),
    value: D(options.shelf?.value ?? '0'),
  }));
  const move = jest.fn(async () => undefined);
  (service as any).move = move;
  jest.spyOn(service, 'findOne').mockResolvedValue({ id: 'doc-adj' } as never);

  return { service, prisma, tx, move, document };
}

describe('a manual adjustment over a zero balance', () => {
  it('values the goods at the catalogue price and marks the movement as estimated', async () => {
    const { service, move } = makeService({ catalogue: '12' });

    await service.post(COMPANY, USER, 'doc-adj');

    expect(move).toHaveBeenCalledTimes(1);
    const written = (move.mock.calls[0] as any[])[1] as any;
    expect(written.unitCost.toFixed(4)).toBe('12.0000');
    expect(written.totalCost.toFixed(4)).toBe('60.0000');
    expect(written.costEstimated).toBe(true);
  });

  it('refuses the line when not even a catalogue price exists, instead of entering goods at zero', async () => {
    const { service, move } = makeService({ catalogue: null });

    await expect(service.post(COMPANY, USER, 'doc-adj')).rejects.toMatchObject({
      response: { code: 'STOCK_DOC_UNIT_COST_REQUIRED' },
    });
    expect(move).not.toHaveBeenCalled();
  });

  it('does not mark the cost estimated when the books know what the goods are worth', async () => {
    // The shelf already carries 5 units worth 100, so the pile average of 20 is
    // a real figure the books hold, not a stand-in.
    const { service, move } = makeService({ shelf: { quantity: '5', value: '100' } });

    await service.post(COMPANY, USER, 'doc-adj');

    const written = (move.mock.calls[0] as any[])[1] as any;
    expect(written.unitCost.toFixed(4)).toBe('20.0000');
    expect(written.costEstimated).toBe(false);
  });

  it('keeps a cost the person actually entered, unmarked', async () => {
    const { service, move, document } = makeService({ catalogue: '12' });
    document.lines[0].unitCost = D('30');

    await service.post(COMPANY, USER, 'doc-adj');

    const written = (move.mock.calls[0] as any[])[1] as any;
    expect(written.unitCost.toFixed(4)).toBe('30.0000');
    expect(written.costEstimated).toBe(false);
  });
});
