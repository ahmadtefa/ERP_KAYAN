import {
  InvoiceDocumentType,
  InvoiceStatus,
  Prisma,
} from '@prisma/client';

import { ReturnsService } from './returns.service';

/// Review 404 fixes: returns never write lot-less or shelf-less stock for
/// tracked items, a lot matched by number alone still gives up its cost, a
/// return of goods the book values too low posts at book value with the
/// difference in inventory differences, and a sales-return reversal checks the
/// warehouse it drains, not only the branch total.

const D = (value: string | number) => new Prisma.Decimal(value);
const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const BRANCH_ID = '33333333-3333-4333-8333-333333333333';
const WAREHOUSE_ID = '44444444-4444-4444-8444-444444444444';
const ITEM_ID = '55555555-5555-4555-8555-555555555555';
const SOURCE_INVOICE_ID = '66666666-6666-4666-8666-666666666666';
const SOURCE_LINE_ID = '77777777-7777-4777-8777-777777777777';
const RETURN_ID = '88888888-8888-4888-8888-888888888888';
const RETURN_LINE_ID = '99999999-9999-4999-8999-999999999999';
const TODAY = new Date('2026-10-18T00:00:00.000Z');

function dependencies(prisma: Record<string, any>, posting = { assertPeriodOpen: jest.fn().mockResolvedValue(undefined), post: jest.fn(), reverse: jest.fn() }) {
  const numbers = { next: jest.fn().mockResolvedValue('RT-0001') };
  const accounts = {
    resolve: jest.fn().mockResolvedValue({
      accountsReceivable: 'ar',
      accountsPayable: 'ap',
      salesReturns: 'sales-returns',
      vatPayable: 'vat-payable',
      vatReceivable: 'vat-receivable',
      inventory: 'inventory',
      costOfGoodsSold: 'cogs',
      inventoryDifference: 'inv-diff',
    }),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined), recordRequired: jest.fn().mockResolvedValue(undefined) };
  const warehouses = {
    resolve: jest.fn().mockResolvedValue(WAREHOUSE_ID),
    resolveForReversal: jest.fn().mockResolvedValue(WAREHOUSE_ID),
    assertWarehouseAvailable: jest.fn().mockResolvedValue(undefined),
  };
  const ledger = { post: jest.fn().mockResolvedValue(undefined) };
  const service = new ReturnsService(
    prisma as never,
    numbers as never,
    posting as never,
    accounts as never,
    audit as never,
    warehouses as never,
    ledger as never,
  );
  return { service, numbers, posting, accounts, audit, warehouses, ledger };
}

function summaryFields(overrides: Record<string, unknown> = {}) {
  return {
    id: RETURN_ID,
    invoiceNumber: 'PR-0001',
    invoiceDate: TODAY,
    status: InvoiceStatus.DRAFT,
    documentType: InvoiceDocumentType.DEBIT_NOTE,
    currency: 'EGP',
    subTotal: D(10),
    taxAmount: D(1),
    landedCostAmount: D(3),
    totalAmount: D(14),
    paidAmount: D(0),
    returnReason: 'Damaged package',
    createdAt: TODAY,
    originalInvoice: { invoiceNumber: 'PI-0001' },
    supplier: { code: 'SUP-1', nameEn: 'Supplier', nameAr: 'مورد' },
    customer: null,
    lines: [],
    ...overrides,
  };
}

function transactionPrisma(tx: Record<string, any>, model: 'salesInvoice' | 'purchaseInvoice', findResults: unknown[]) {
  return {
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn(async (work: unknown) =>
      typeof work === 'function'
        ? (work as (transaction: unknown) => unknown)(tx)
        : Promise.all(work as Promise<unknown>[]),
    ),
    [model]: {
      findFirst: jest.fn().mockImplementation(async () => findResults.shift() ?? null),
    },
  };
}

/// FX and bound-movement lookups always come back empty in these fixtures;
/// every other query consumes the scripted queue in order. `shelfSum`, when
/// given, answers the shelf-stock sum wherever it appears in the order.
const scriptedQueries = (queue: unknown[][], shelfSum?: Prisma.Decimal | null) => {
  const rest = [...queue];
  return jest.fn(async (query: { sql?: string; strings?: string[] }) => {
    const text = String(query?.sql ?? query?.strings?.join('?') ?? '');
    if (text.includes('return_fx') || text.includes('_invoice_fx') || text.includes('"sourceLineId"')) return [];
    if (shelfSum !== undefined && text.includes('"storageLocationId" IS NOT NULL')) return [{ q: shelfSum }];
    return rest.length ? rest.shift() : [];
  });
};

const purchaseDocument = () => ({
  ...summaryFields({ originalInvoiceId: SOURCE_INVOICE_ID }),
  branchId: BRANCH_ID,
  warehouseId: WAREHOUSE_ID,
  journalEntryId: null,
  lines: [
    {
      id: RETURN_LINE_ID,
      lineNumber: 1,
      originalLineId: SOURCE_LINE_ID,
      itemId: ITEM_ID,
      description: 'Widget',
      quantity: D(1),
      unitPrice: D(10),
      taxRate: D(10),
      taxAmount: D(1),
      lineTotal: D(10),
      landedCostAmount: D(3),
      inventoryCostTotal: D(13),
    },
  ],
});

const purchaseSourceLine = {
  id: SOURCE_LINE_ID,
  quantity: D(3),
  returnedQuantity: D(0),
  unitPrice: D(10),
  lineTotal: D(30),
  returnedSubTotal: D(0),
  inventoryCostTotal: D(39),
  returnedCostTotal: D(0),
  taxAmount: D(3),
  returnedTaxTotal: D(0),
  description: 'Widget',
  itemId: ITEM_ID,
};

function purchaseTx(opts: {
  balance: { quantity: Prisma.Decimal; value: Prisma.Decimal } | null;
  item?: Record<string, unknown>;
  receipt?: Record<string, unknown> | null;
  receiptMoves?: unknown[];
  shelfSum?: Prisma.Decimal | null;
  lot?: Record<string, unknown> | null;
}) {
  const queryRaw = scriptedQueries([
    [{ status: InvoiceStatus.POSTED, documentType: InvoiceDocumentType.INVOICE }],
    [purchaseSourceLine],
    opts.balance ? [opts.balance] : [],
    opts.receiptMoves ?? [],
  ], opts.shelfSum ?? null);
  return {
    purchaseInvoice: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({}),
    },
    purchaseInvoiceLine: {
      update: jest.fn().mockResolvedValue({}),
      findUnique: jest.fn().mockResolvedValue(opts.receipt ?? null),
      findMany: jest.fn().mockResolvedValue(
        opts.receipt ? [{ lineNumber: 1, quantity: D(3), storageLocationId: null }] : [],
      ),
    },
    item: { findFirst: jest.fn().mockResolvedValue(opts.item ?? { id: ITEM_ID, isStockTracked: true }) },
    itemBatch: {
      findFirst: jest.fn().mockResolvedValue(opts.lot ?? null),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    stockMovement: { create: jest.fn().mockResolvedValue({}), findMany: jest.fn().mockResolvedValue([]) },
    stockBalance: { update: jest.fn().mockResolvedValue({}) },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: queryRaw,
  };
}

describe('returns lot, shelf and cost honesty (review 404)', () => {
  it('removes cost from a lot matched by number alone, at its own average', async () => {
    const document = purchaseDocument();
    const tx = purchaseTx({
      balance: { quantity: D(10), value: D(130) },
      receipt: { id: 'receipt-line-1', batchNumber: 'L-9', storageLocationId: null, quantity: D(3), lineNumber: 1, invoiceId: SOURCE_INVOICE_ID, itemId: ITEM_ID },
      lot: { id: 'lot-9', remainingQuantity: D(10), batchNumber: 'L-9', unitCost: D(13) },
    });
    const prisma = transactionPrisma(tx, 'purchaseInvoice', [document, document]);
    const posting = { assertPeriodOpen: jest.fn().mockResolvedValue(undefined), post: jest.fn().mockResolvedValue({ id: 'journal-2', entryNumber: 'JE-0002' }), reverse: jest.fn() };
    const { service } = dependencies(prisma, posting);

    await service.postPurchaseReturn(COMPANY_ID, USER_ID, RETURN_ID);

    // The lot gave up 1 of its 10 units at its average of 13: quantity falls
    // and the average is untouched - before the fix the cost never moved and
    // the average rose with every return.
    const costWrite = tx.itemBatch.update.mock.calls.map((c: any[]) => c[0]).find((u: any) => u.data?.unitCost !== undefined);
    expect(costWrite).toBeTruthy();
    expect(costWrite.where).toEqual({ id: 'lot-9' });
    expect(costWrite.data.unitCost.toFixed(4)).toBe('13.0000');
    expect(tx.itemBatch.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 'lot-9' }), data: { remainingQuantity: { decrement: D(1) } } }),
    );
  });

  it('refuses a purchase return of a batch-required item whose receipt records no lot', async () => {
    const document = purchaseDocument();
    const tx = purchaseTx({
      balance: { quantity: D(10), value: D(130) },
      item: { id: ITEM_ID, isStockTracked: true, requiresBatch: true },
      receipt: { id: 'receipt-line-1', batchNumber: null, storageLocationId: null, quantity: D(3), lineNumber: 1, invoiceId: SOURCE_INVOICE_ID, itemId: ITEM_ID },
    });
    const prisma = transactionPrisma(tx, 'purchaseInvoice', [document, document]);
    const posting = { assertPeriodOpen: jest.fn().mockResolvedValue(undefined), post: jest.fn().mockResolvedValue({ id: 'journal-2' }), reverse: jest.fn() };
    const { service } = dependencies(prisma, posting);

    await expect(service.postPurchaseReturn(COMPANY_ID, USER_ID, RETURN_ID)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PURCHASE_RETURN_LOT_UNTRACKED' }),
    });
    expect(tx.stockMovement.create).not.toHaveBeenCalled();
  });

  it('refuses a purchase return with no recorded location when the item sits on shelves', async () => {
    const document = purchaseDocument();
    const tx = purchaseTx({
      balance: { quantity: D(10), value: D(130) },
      shelfSum: D(4),
    });
    const prisma = transactionPrisma(tx, 'purchaseInvoice', [document, document]);
    const posting = { assertPeriodOpen: jest.fn().mockResolvedValue(undefined), post: jest.fn().mockResolvedValue({ id: 'journal-2' }), reverse: jest.fn() };
    const { service } = dependencies(prisma, posting);

    await expect(service.postPurchaseReturn(COMPANY_ID, USER_ID, RETURN_ID)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PURCHASE_RETURN_SHELF_UNTRACKED' }),
    });
    expect(tx.stockMovement.create).not.toHaveBeenCalled();
  });

  it('refuses a sales return remainder the original lots cannot cover for a batch-required item', async () => {
    const document = {
      ...summaryFields({
        invoiceNumber: 'SR-0001',
        documentType: InvoiceDocumentType.CREDIT_NOTE,
        originalInvoiceId: SOURCE_INVOICE_ID,
        originalInvoice: { invoiceNumber: 'SI-0001' },
      }),
      branchId: BRANCH_ID,
      warehouseId: WAREHOUSE_ID,
      journalEntryId: null,
      lines: [
        {
          id: RETURN_LINE_ID,
          lineNumber: 1,
          originalLineId: SOURCE_LINE_ID,
          itemId: ITEM_ID,
          description: 'Widget',
          quantity: D(2),
          unitPrice: D(10),
          taxRate: D(10),
          taxAmount: D(2),
          lineTotal: D(20),
          unitCost: D(5),
          costTotal: D(10),
          item: null,
        },
      ],
    };
    const sourceLine = {
      id: SOURCE_LINE_ID,
      quantity: D(2),
      returnedQuantity: D(0),
      unitPrice: D(10),
      lineTotal: D(20),
      returnedSubTotal: D(0),
      costTotal: D(10),
      returnedCostTotal: D(0),
      taxAmount: D(2),
      returnedTaxTotal: D(0),
      description: 'Widget',
      itemId: ITEM_ID,
    };
    // invoice status lock, then the locked source line, then the branch balance
    const queryRaw = scriptedQueries([
      [{ status: InvoiceStatus.POSTED, documentType: InvoiceDocumentType.INVOICE }],
      [sourceLine],
      [{ quantity: D(5), value: D(25) }],
    ]);
    const tx = {
      salesInvoice: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), update: jest.fn().mockResolvedValue({}) },
      salesInvoiceLine: { update: jest.fn().mockResolvedValue({}) },
      item: { findFirst: jest.fn().mockResolvedValue({ id: ITEM_ID, isStockTracked: true, requiresBatch: true }) },
      itemBatch: {
        findFirst: jest.fn().mockResolvedValue({ id: 'lot-1', unitCost: D(5), status: 'OPEN' }),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      stockMovement: {
        create: jest.fn().mockResolvedValue({ id: 'mv-1', totalCost: D(5) }),
        // One unbound unit left in lot-1; the second returned unit has no lot.
        findMany: jest.fn().mockResolvedValue([
          { batchId: 'lot-1', storageLocationId: null, quantity: D(1), unitCost: D(5), sourceLineId: null },
        ]),
      },
      stockBalance: { upsert: jest.fn().mockResolvedValue({}) },
      $executeRaw: jest.fn().mockResolvedValue(0),
      $queryRaw: queryRaw,
    };
    const prisma = transactionPrisma(tx, 'salesInvoice', [document, document]);
    const posting = { assertPeriodOpen: jest.fn().mockResolvedValue(undefined), post: jest.fn().mockResolvedValue({ id: 'journal-1' }), reverse: jest.fn() };
    const { service } = dependencies(prisma, posting);

    await expect(service.postSalesReturn(COMPANY_ID, USER_ID, RETURN_ID)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'SALES_RETURN_LOT_UNTRACKED' }),
    });
  });

  it('refuses a sales return remainder the original locations cannot cover for a shelf-stocked item', async () => {
    const document = {
      ...summaryFields({
        invoiceNumber: 'SR-0002',
        documentType: InvoiceDocumentType.CREDIT_NOTE,
        originalInvoiceId: SOURCE_INVOICE_ID,
        originalInvoice: { invoiceNumber: 'SI-0001' },
      }),
      branchId: BRANCH_ID,
      warehouseId: WAREHOUSE_ID,
      journalEntryId: null,
      lines: [
        {
          id: RETURN_LINE_ID,
          lineNumber: 1,
          originalLineId: SOURCE_LINE_ID,
          itemId: ITEM_ID,
          description: 'Widget',
          quantity: D(2),
          unitPrice: D(10),
          taxRate: D(10),
          taxAmount: D(2),
          lineTotal: D(20),
          unitCost: D(5),
          costTotal: D(10),
          item: null,
        },
      ],
    };
    const sourceLine = {
      id: SOURCE_LINE_ID,
      quantity: D(2),
      returnedQuantity: D(0),
      unitPrice: D(10),
      lineTotal: D(20),
      returnedSubTotal: D(0),
      costTotal: D(10),
      returnedCostTotal: D(0),
      taxAmount: D(2),
      returnedTaxTotal: D(0),
      description: 'Widget',
      itemId: ITEM_ID,
    };
    // The item needs no lot, but it SITS on a location in this warehouse: the
    // second returned unit has no documented shelf, and writing it bare would
    // split the shelf book from the ledger.
    const queryRaw = scriptedQueries(
      [
        [{ status: InvoiceStatus.POSTED, documentType: InvoiceDocumentType.INVOICE }],
        [sourceLine],
        [{ quantity: D(5), value: D(25) }],
      ],
      D(1),
    );
    const tx = {
      salesInvoice: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), update: jest.fn().mockResolvedValue({}) },
      salesInvoiceLine: { update: jest.fn().mockResolvedValue({}) },
      item: { findFirst: jest.fn().mockResolvedValue({ id: ITEM_ID, isStockTracked: true, requiresBatch: false }) },
      itemBatch: {
        findFirst: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      stockMovement: {
        create: jest.fn().mockResolvedValue({ id: 'mv-1', totalCost: D(5) }),
        // One unit documented on shelf loc-1; the second has no location.
        findMany: jest.fn().mockResolvedValue([
          { batchId: null, storageLocationId: 'loc-1', quantity: D(1), unitCost: D(5), sourceLineId: null },
        ]),
      },
      stockBalance: { upsert: jest.fn().mockResolvedValue({}) },
      $executeRaw: jest.fn().mockResolvedValue(0),
      $queryRaw: queryRaw,
    };
    const prisma = transactionPrisma(tx, 'salesInvoice', [document, document]);
    const posting = { assertPeriodOpen: jest.fn().mockResolvedValue(undefined), post: jest.fn().mockResolvedValue({ id: 'journal-1' }), reverse: jest.fn() };
    const { service } = dependencies(prisma, posting);

    await expect(service.postSalesReturn(COMPANY_ID, USER_ID, RETURN_ID)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'SALES_RETURN_SHELF_UNTRACKED' }),
    });
  });

  it('posts a partial purchase return at the on-hand average, not the whole branch value', async () => {
    const document = purchaseDocument();
    // 5 units on hand at a total value of 5 (average 1 each); the return is 1
    // unit whose original cost is 13. The cap must be the average for the ONE
    // unit leaving (1.0000): draining the whole 5.0000 would leave the 4
    // remaining units on the book at zero value, and every later issue of
    // them would price from nothing.
    const tx = purchaseTx({ balance: { quantity: D(5), value: D(5) } });
    const prisma = transactionPrisma(tx, 'purchaseInvoice', [document, document]);
    const posting = { assertPeriodOpen: jest.fn().mockResolvedValue(undefined), post: jest.fn().mockResolvedValue({ id: 'journal-2', entryNumber: 'JE-0002' }), reverse: jest.fn() };
    const { service, accounts, ledger } = dependencies(prisma, posting);

    await service.postPurchaseReturn(COMPANY_ID, USER_ID, RETURN_ID);

    expect(accounts.resolve).toHaveBeenCalledWith(expect.anything(), COMPANY_ID, ['inventoryDifference']);
    const updates = tx.purchaseInvoiceLine.update.mock.calls.map((c: any[]) => c[0]);
    expect(updates[0].data.returnedCostTotal.increment.toFixed(4)).toBe('1.0000');
    expect(updates[1].data.inventoryCostTotal.toFixed(4)).toBe('1.0000');
    expect(tx.stockMovement.create.mock.calls[0]![0].data.totalCost.toFixed(4)).toBe('1.0000');
    // The branch book gives up 1.0000 with the unit that left; the other 4
    // units keep their 4.0000.
    expect(ledger.post).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ value: D(-1) }));

    const journalLines = posting.post.mock.calls[0]![1].lines;
    const diffLine = journalLines.find((line: any) => line.accountId === 'inv-diff');
    expect(diffLine.credit.toFixed(4)).toBe('12.0000');
    const debit = journalLines.reduce((sum: Prisma.Decimal, line: any) => sum.plus(line.debit ?? 0), D(0));
    const credit = journalLines.reduce((sum: Prisma.Decimal, line: any) => sum.plus(line.credit ?? 0), D(0));
    expect(debit.toFixed(4)).toBe('14.0000');
    expect(credit.toFixed(4)).toBe('14.0000');
  });

  it('checks the drained warehouse, not only the branch total, when a sales return is reversed', async () => {
    const document = {
      ...summaryFields({
        invoiceNumber: 'SR-0001',
        status: InvoiceStatus.POSTED,
        documentType: InvoiceDocumentType.CREDIT_NOTE,
        originalInvoice: { invoiceNumber: 'SI-0001' },
        landedCostAmount: undefined,
      }),
      branchId: BRANCH_ID,
      warehouseId: WAREHOUSE_ID,
      journalEntryId: 'journal-sales-return',
      lines: [
        {
          id: RETURN_LINE_ID,
          originalLineId: SOURCE_LINE_ID,
          itemId: ITEM_ID,
          description: 'Widget',
          quantity: D(1),
          unitPrice: D('0.3334'),
          taxRate: D(10),
          taxAmount: D('0.0001'),
          lineTotal: D('0.3334'),
          unitCost: D('0.1000'),
          costTotal: D('0.1000'),
        },
      ],
    };
    const tx = {
      salesInvoice: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), update: jest.fn().mockResolvedValue({}) },
      salesInvoiceLine: { findUnique: jest.fn().mockResolvedValue({ id: SOURCE_LINE_ID }), update: jest.fn().mockResolvedValue({}) },
      item: { findFirst: jest.fn().mockResolvedValue({ id: ITEM_ID, isStockTracked: true }) },
      stockMovement: { create: jest.fn().mockResolvedValue({}), findMany: jest.fn().mockResolvedValue([]) },
      stockBalance: { update: jest.fn().mockResolvedValue({}) },
      $executeRaw: jest.fn().mockResolvedValue(0),
      $queryRaw: scriptedQueries([[{ quantity: D(5), value: D(1) }]]),
    };
    const prisma = transactionPrisma(tx, 'salesInvoice', [document, document]);
    const posting = { assertPeriodOpen: jest.fn().mockResolvedValue(undefined), post: jest.fn(), reverse: jest.fn().mockResolvedValue(undefined) };
    const { service, warehouses } = dependencies(prisma, posting);

    await service.reverse(COMPANY_ID, USER_ID, 'sales', RETURN_ID);

    expect(warehouses.assertWarehouseAvailable).toHaveBeenCalledWith(expect.objectContaining({
      warehouseId: WAREHOUSE_ID,
      itemId: ITEM_ID,
      quantity: D(1),
      allowNegative: false,
    }));
  });
});
