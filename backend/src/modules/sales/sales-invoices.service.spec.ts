import { InvoiceStatus, Prisma, StockDirection } from '@prisma/client';

import { SalesInvoicesService } from './sales-invoices.service';

const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const BRANCH_ID = '33333333-3333-4333-8333-333333333333';
const INVOICE_ID = '44444444-4444-4444-8444-444444444444';
const JOURNAL_ID = '55555555-5555-4555-8555-555555555555';
const WAREHOUSE_ID = '66666666-6666-4666-8666-666666666666';
const TRACKED_ITEM_ID = '77777777-7777-4777-8777-777777777777';
const SERVICE_ITEM_ID = '88888888-8888-4888-8888-888888888888';

function serviceWith(prisma: Record<string, any>, tx: Record<string, any>) {
  const numbers = { next: jest.fn().mockResolvedValue('JV-REV-1') };
  // The mirror entry itself is the central PostingService's job now;
  // this spec asserts the invoice delegates to it (and what the invoice
  // still owns: the stock coming back).
  const posting = {
    reverse: jest
      .fn()
      .mockResolvedValue({ id: 'reversal-id', entryNumber: 'JV-REV-1' }),
  };
  const warehouses = { resolveForReversal: jest.fn().mockResolvedValue(WAREHOUSE_ID) };
  const audit = { record: jest.fn().mockResolvedValue(undefined), recordRequired: jest.fn().mockResolvedValue(undefined) };
  const ledger = {
    post: jest.fn().mockResolvedValue({
      quantity: new Prisma.Decimal(0),
      value: new Prisma.Decimal(0),
      unitCost: new Prisma.Decimal(0),
    }),
  };
  const service = new SalesInvoicesService(
    prisma as never,
    numbers as never,
    posting as never,
    {} as never,
    {} as never,
    warehouses as never,
    {} as never,
    audit as never,
    {} as never,
    ledger as never, { assertCanPost: async () => undefined, assertPeriodCanPost: async () => undefined } as never,
    );
  jest.spyOn(service, 'findOne').mockResolvedValue({ id: INVOICE_ID } as never);
  return { service, numbers, posting, warehouses, audit, tx, ledger };
}

describe('SalesInvoicesService.reverse', () => {
  const invoice = (lines: any[] = []) => ({
    id: INVOICE_ID,
    companyId: COMPANY_ID,
    branchId: BRANCH_ID,
    warehouseId: WAREHOUSE_ID,
    invoiceNumber: 'SI-0001',
    status: InvoiceStatus.POSTED,
    journalEntryId: JOURNAL_ID,
    lines,
  });
  const originalJournal = {
    id: JOURNAL_ID,
    branchId: BRANCH_ID,
    currency: 'EGP',
    totalDebit: new Prisma.Decimal(0),
    totalCredit: new Prisma.Decimal(0),
    lines: [],
  };

  it('refuses to reverse a source invoice while a posted sales return is active', async () => {
    const tx = {
      salesInvoice: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        count: jest.fn().mockResolvedValue(1),
      },
      journalEntry: { updateMany: jest.fn(), create: jest.fn() },
      stockMovement: { create: jest.fn() },
      stockBalance: { upsert: jest.fn() },
    };
    const prisma = {
      salesInvoice: { findFirst: jest.fn().mockResolvedValue(invoice()) },
      journalEntry: { findFirst: jest.fn().mockResolvedValue(originalJournal) },
      $transaction: jest.fn(async (work: (client: unknown) => unknown) => work(tx)),
    };
    const { service } = serviceWith(prisma, tx);

    await expect(service.reverse(COMPANY_ID, USER_ID, INVOICE_ID)).rejects.toThrow(
      /reverse the posted sales returns/i,
    );

    expect(tx.salesInvoice.count).toHaveBeenCalledWith({
      where: {
        companyId: COMPANY_ID,
        originalInvoiceId: INVOICE_ID,
        documentType: 'CREDIT_NOTE',
        status: InvoiceStatus.POSTED,
        deletedAt: null,
      },
    });
    expect(tx.journalEntry.updateMany).not.toHaveBeenCalled();
    expect(tx.stockMovement.create).not.toHaveBeenCalled();
  });

  it('reverses zero-cost tracked stock into its historical warehouse, but not a non-stock line', async () => {
    const lines = [
      {
        lineNumber: 1,
        itemId: TRACKED_ITEM_ID,
        quantity: new Prisma.Decimal(2),
        unitCost: new Prisma.Decimal(0),
        costTotal: new Prisma.Decimal(0),
      },
      {
        lineNumber: 2,
        itemId: SERVICE_ITEM_ID,
        quantity: new Prisma.Decimal(1),
        unitCost: new Prisma.Decimal(0),
        costTotal: new Prisma.Decimal(0),
      },
    ];
    const tx = {
      salesInvoice: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        count: jest.fn().mockResolvedValue(0),
      },
      journalEntry: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockResolvedValue({ id: 'reversal-id', entryNumber: 'JV-REV-1' }),
      },
      item: {
        findFirst: jest.fn(async ({ where }: { where: { id: string } }) => ({
          id: where.id,
          isStockTracked: where.id === TRACKED_ITEM_ID,
        })),
      },
      // The reversal reads back what the sale actually took, so it can put the
      // goods in the lots they came from. This invoice kept no lots (a zero-cost
      // legacy line), which must fall back to the plain shelf credit.
      stockMovement: {
        create: jest.fn().mockResolvedValue({}),
        findMany: jest.fn().mockResolvedValue([]),
      },
      // Serial units sold on the invoice are released by two raw statements.
      $executeRaw: jest.fn().mockResolvedValue(0),
    };
    const prisma = {
      salesInvoice: { findFirst: jest.fn().mockResolvedValue(invoice(lines)) },
      journalEntry: { findFirst: jest.fn().mockResolvedValue(originalJournal) },
      $transaction: jest.fn(async (work: (client: unknown) => unknown) => work(tx)),
    };
    const { service, numbers, posting, warehouses, audit, ledger } = serviceWith(prisma, tx);

    await service.reverse(COMPANY_ID, USER_ID, INVOICE_ID);
    // Sold serial units go back to the register in the same transaction (event row, then status).
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);

    expect(warehouses.resolveForReversal).toHaveBeenCalledWith(
      tx,
      COMPANY_ID,
      BRANCH_ID,
      WAREHOUSE_ID,
    );
    expect(tx.stockMovement.create).toHaveBeenCalledTimes(1);
    expect(tx.stockMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        companyId: COMPANY_ID,
        branchId: BRANCH_ID,
        warehouseId: WAREHOUSE_ID,
        itemId: TRACKED_ITEM_ID,
        direction: StockDirection.IN,
        quantity: new Prisma.Decimal(2),
        unitCost: new Prisma.Decimal(0),
        totalCost: new Prisma.Decimal(0),
        referenceType: 'SALES_INVOICE_REVERSAL',
      }),
    });
    // The books are moved once by the ledger for the whole line, not per lot.
    expect(ledger.post).toHaveBeenCalledTimes(1);
    expect(ledger.post).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        companyId: COMPANY_ID,
        branchId: BRANCH_ID,
        warehouseId: WAREHOUSE_ID,
        itemId: TRACKED_ITEM_ID,
        quantity: new Prisma.Decimal(2),
        value: new Prisma.Decimal(0),
      }),
    );
    // The mirror goes through the one central reversal path — the
    // invoice no longer claims/creates journal rows itself.
    expect(posting.reverse).toHaveBeenCalledWith(
      tx,
      COMPANY_ID,
      USER_ID,
      JOURNAL_ID,
      'Reversal of sales invoice SI-0001',
    );
    expect(numbers.next).not.toHaveBeenCalledWith(tx, COMPANY_ID, 'JOURNAL', 'JV');
    expect(tx.journalEntry.create).not.toHaveBeenCalled();
    expect(audit.recordRequired).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'REVERSE', entity: 'sales_invoices' }), tx,
    );
  });
});

describe('SalesInvoicesService.prepareLines tax-price options', () => {
  it('taxes each additional charge once and applies the invoice discount to the sale', async () => {
    const settings = { get: jest.fn().mockResolvedValue({ pricesIncludeTax: true, maxDiscountPercent: '100' }) };
    const service = new SalesInvoicesService(
      {} as never, {} as never, {} as never, {} as never, settings as never,
      {} as never, {} as never, {} as never, {} as never, {} as never, { assertCanPost: async () => undefined, assertPeriodCanPost: async () => undefined } as never,
    );
    const input = [
      { description: 'Sale', quantity: '1', unitPrice: '114', taxRate: '14' },
      { isAdditionalCharge: true, description: 'Freight', quantity: '1', unitPrice: '20', taxRate: '14' },
      { isAdditionalCharge: true, description: 'Handling', quantity: '1', unitPrice: '5', taxRate: '0' },
      { isAdditionalCharge: true, description: 'Insurance', quantity: '1', unitPrice: '10', taxRate: '7' },
    ];
    const prepared = await (service as any).prepareLines(COMPANY_ID, input, null, { type: 'PERCENT', percent: '10' });
    expect(prepared.lines.map((line: any) => [line.lineTotal.toFixed(4), line.taxAmount.toFixed(4)])).toEqual([
      ['90.0000', '12.6000'], ['20.0000', '2.8000'], ['5.0000', '0.0000'], ['10.0000', '0.7000'],
    ]);
    expect((service as any).totalsOf(prepared.lines).totalAmount.toFixed(4)).toBe('141.1000');
    await expect((service as any).prepareLines(COMPANY_ID, [
      { ...input[1], itemId: TRACKED_ITEM_ID },
    ], null, {})).rejects.toThrow('Additional charges cannot be linked');
  });

  it('can preserve tax-exclusive quotation prices when the company includes tax in invoice prices', async () => {
    const settings = {
      get: jest.fn().mockResolvedValue({ pricesIncludeTax: true, maxDiscountPercent: '100' }),
    };
    const service = new SalesInvoicesService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      settings as never,
      {} as never,
      {} as never,
      {} as never,
          {} as never,
          {} as never, { assertCanPost: async () => undefined, assertPeriodCanPost: async () => undefined } as never,
    );
    const lines = [{ description: 'Taxable service', quantity: '1', unitPrice: '120', taxRate: '20' }];
    const inclusive = await (service as any).prepareLines(
      COMPANY_ID, lines, null, {}, undefined, {} as never,
    );
    const exclusive = await (service as any).prepareLines(
      COMPANY_ID, lines, null, {}, undefined, {} as never, { pricesExcludeTax: true },
    );

    expect(inclusive.lines[0].lineTotal).toEqual(new Prisma.Decimal('100'));
    expect(inclusive.lines[0].taxAmount).toEqual(new Prisma.Decimal('20'));
    expect(exclusive.lines[0].lineTotal).toEqual(new Prisma.Decimal('120'));
    expect(exclusive.lines[0].taxAmount).toEqual(new Prisma.Decimal('24'));
  });
});
 

describe('SalesInvoicesService tax rule from the caller', () => {
  it('takes the VAT out of a till price instead of adding it, even when the company screen says prices are exclusive', async () => {
    const settings = {
      get: jest.fn().mockResolvedValue({ pricesIncludeTax: false, maxDiscountPercent: '100' }),
    };
    const service = new SalesInvoicesService(
      {} as never, {} as never, {} as never, {} as never, settings as never,
      {} as never, {} as never, {} as never, {} as never, {} as never,
      { assertCanPost: async () => undefined, assertPeriodCanPost: async () => undefined } as never,
    );
    // The receipt the customer holds: 145.00 paid, of which 127.19 goods and 17.81 VAT.
    const lines = [{ description: 'Sale', quantity: '1', unitPrice: '145', taxRate: '14' }];
    const fromTill = await (service as any).prepareLines(COMPANY_ID, lines, null, {}, undefined, {} as never, {
      pricesIncludeTax: true,
    });
    expect(fromTill.lines[0].lineTotal.toFixed(4)).toBe('127.1930');
    expect(fromTill.lines[0].taxAmount.toFixed(4)).toBe('17.8070');
    expect((service as any).totalsOf(fromTill.lines).totalAmount.toFixed(2)).toBe('145.00');

    // The same line without the till's word: the company's setting adds the tax
    // on top, which is the 20.30 a till price must never pick up.
    const onTop = await (service as any).prepareLines(COMPANY_ID, lines, null, {}, undefined, {} as never);
    expect(onTop.lines[0].lineTotal.toFixed(4)).toBe('145.0000');
    expect((service as any).totalsOf(onTop.lines).totalAmount.toFixed(2)).toBe('165.30');

    // A bill split over lines: the till takes the tax out of the whole total,
    // KAYAN takes it out line by line, so the two totals can differ by a
    // fraction of a piaster. The printed figure is the same.
    const split = [
      { description: 'A', quantity: '1', unitPrice: '100', taxRate: '14' },
      { description: 'B', quantity: '1', unitPrice: '45', taxRate: '14' },
    ];
    const many = await (service as any).prepareLines(COMPANY_ID, split, null, {}, undefined, {} as never, { pricesIncludeTax: true });
    expect((service as any).totalsOf(many.lines).totalAmount.toFixed(2)).toBe('145.00');
  });
});

describe('SalesInvoicesService line tax defaults', () => {
  it('treats omitted, null, blank and whitespace tax as zero without inheriting item or company tax', async () => {
    const item = {
      code: 'TAX-1', nameEn: 'Tax test item', taxRate: new Prisma.Decimal('14'),
      salePrice: new Prisma.Decimal('100'), unit: 'piece', isActive: true, units: [],
    };
    const prisma = { item: { findFirst: jest.fn().mockResolvedValue(item) } };
    const settings = { get: jest.fn().mockResolvedValue({ pricesIncludeTax: false, maxDiscountPercent: '100', taxRate: '14' }) };
    const service = new SalesInvoicesService(
      prisma as never, {} as never, {} as never, {} as never, settings as never,
      {} as never, { resolvePrice: jest.fn() } as never, {} as never,
          {} as never,
          {} as never, { assertCanPost: async () => undefined, assertPeriodCanPost: async () => undefined } as never,
    );
    const lines = await (service as any).prepareLines(COMPANY_ID, [
      { itemId: TRACKED_ITEM_ID, quantity: '1', unitPrice: '100' },
      { itemId: TRACKED_ITEM_ID, quantity: '1', unitPrice: '100', taxRate: null },
      { itemId: TRACKED_ITEM_ID, quantity: '1', unitPrice: '100', taxRate: '' },
      { itemId: TRACKED_ITEM_ID, quantity: '1', unitPrice: '100', taxRate: '   ' },
      { itemId: TRACKED_ITEM_ID, quantity: '1', unitPrice: '100', taxRate: 0 },
      { itemId: TRACKED_ITEM_ID, quantity: '1', unitPrice: '100', taxRate: '7' },
    ], null, {});
    expect(lines.lines.map((line: any) => line.taxRate.toFixed(4))).toEqual([
      '0.0000', '0.0000', '0.0000', '0.0000', '0.0000', '7.0000',
    ]);
    expect(lines.lines.map((line: any) => line.taxAmount.toFixed(4))).toEqual([
      '0.0000', '0.0000', '0.0000', '0.0000', '0.0000', '7.0000',
    ]);
  });
});
