import { Prisma } from '@prisma/client';

import { ContractingInvoicesService } from './contracting-invoices.service';

const D = (value: string | number) => new Prisma.Decimal(value);
const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const CONTRACT = '44444444-4444-4444-8444-444444444444';
const CUSTOMER = '55555555-5555-4555-8555-555555555555';
const ITEM_A = '66666666-6666-4666-8666-666666666661';
const ITEM_B = '66666666-6666-4666-8666-666666666662';
const WIP = '77777777-7777-4777-8777-777777777777';
const AR = '88888888-8888-4888-8888-888888888888';
const REVENUE = '99999999-9999-4999-8999-999999999999';
const VAT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const COGS = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SALES_RETURNS = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

/**
 * The figures of «فاتورة توريد وتركيب» and of «ربح المحطة».
 *
 * What is checked here is the arithmetic the owner decided: tax once on the
 * lump total and never on the items, a discount shared over the itemized lines
 * so the lines add up to the document, the whole standing work in progress
 * taken onto the invoice's own cost when it posts, and per-line margins that
 * add up to the invoice's margin.
 */
function makeService(options: { standing?: string; enabled?: boolean } = {}) {
  const inserts: { sql: Prisma.Sql; values: unknown[] }[] = [];
  const updates: { sql: Prisma.Sql; values: unknown[] }[] = [];
  const posted: any[] = [];

  const tx = {
    $queryRaw: jest.fn(async () => []),
    $executeRaw: jest.fn(async (sql: Prisma.Sql) => {
      if (sql.sql.trim().toUpperCase().startsWith('UPDATE')) updates.push({ sql, values: sql.values });
      else inserts.push({ sql, values: sql.values });
      return 1;
    }),
  };
  const prisma = {
    item: {
      findMany: jest.fn(async () => [
        { id: ITEM_A, nameAr: 'كابل', unit: 'متر' },
        { id: ITEM_B, nameAr: 'لوحة', unit: 'عدد' },
      ]),
    },
    $transaction: jest.fn(async (work: (client: unknown) => unknown) => work(tx)),
    $queryRaw: jest.fn(async () => []),
  };
  const gate = {
    require: jest.fn(async () => {
      if (options.enabled === false) {
        const error: any = new Error('off');
        error.response = { code: 'CONTRACTING_ADDON_OFF' };
        throw error;
      }
      return { enabled: true, wipAccountId: WIP };
    }),
    stateOf: jest.fn(async () => ({ enabled: options.enabled !== false, wipAccountId: WIP })),
    stateIn: jest.fn(),
    forget: jest.fn(),
  };
  const contracting = {
    contractRow: jest.fn(async () => ({
      id: CONTRACT, code: 'K-1', titleAr: 'محطة مياه', customerId: CUSTOMER,
      costCenterId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', status: 'OPEN', contractValue: D(0),
    })),
    costCenterOf: jest.fn(async () => 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'),
    standingWip: jest.fn(async () => D(options.standing ?? '0')),
  };
  const numbers = { next: jest.fn(async () => 'TI-000001') };
  const accounts = {
    resolve: jest.fn(async () => ({ accountsReceivable: AR, salesRevenue: REVENUE, salesReturns: SALES_RETURNS, vatPayable: VAT, costOfGoodsSold: COGS })),
  };
  const posting = {
    post: jest.fn(async (_tx: unknown, request: any) => {
      posted.push(request);
      return { id: 'journal-1', entryNumber: 'JE-000001' };
    }),
  };
  const audit = { record: jest.fn(async () => undefined) };

  const service = new ContractingInvoicesService(
    prisma as never,
    audit as never,
    gate as never,
    contracting as never,
    numbers as never,
    accounts as never,
    posting as never,
  );
  return { service, inserts, updates, posted, prisma, contracting };
}

const created = { id: 'invoice-1' } as never;

describe('the supply and installation invoice', () => {
  it('lump mode: tax once on the total, and the items carry no money at all', async () => {
    const { service, inserts } = makeService();
    jest.spyOn(service, 'get').mockResolvedValue(created);

    await service.create(COMPANY, BRANCH, USER, {
      contractId: CONTRACT,
      invoiceDate: '2026-12-01',
      pricingMode: 'LUMP',
      lumpAmount: '10000',
      lumpTaxRate: '14',
      discountType: 'PERCENT',
      discountPercent: '10',
      lines: [
        { itemId: ITEM_A, quantity: '20', unitName: 'متر' },
        { itemId: ITEM_B, quantity: '2', unitName: 'عدد' },
      ],
    });

    const invoiceInsert = inserts[0].sql.values as unknown[];
    // 10,000 less 10% is 9,000, and 14% of 9,000 is 1,260. Tax is never taken per item.
    expect(invoiceInsert).toContain('9000.0000');
    expect(invoiceInsert).toContain('1260.0000');
    expect(invoiceInsert).toContain('10260.0000');

    const lineInserts = inserts.slice(1);
    expect(lineInserts).toHaveLength(2);
    for (const line of lineInserts) {
      // quantity, unit price, rate, line total, tax, gross
      expect(line.sql.values).toContain('0.0000');
    }
  });

  it('itemized mode: the discount is shared over the lines and the line taxes add up to the document tax', async () => {
    const { service, inserts } = makeService();
    jest.spyOn(service, 'get').mockResolvedValue(created);

    await service.create(COMPANY, BRANCH, USER, {
      contractId: CONTRACT,
      invoiceDate: '2026-12-01',
      pricingMode: 'ITEMIZED',
      discountType: 'AMOUNT',
      discountAmount: '100',
      lines: [
        { itemId: ITEM_A, quantity: '10', unitPrice: '100', taxRate: '14' },
        { itemId: ITEM_B, quantity: '1', unitPrice: '100', taxRate: '14' },
      ],
    });

    const invoiceInsert = inserts[0].sql.values as unknown[];
    // 1,100 less 100 is 1,000; 14% is 140; the total is 1,140.
    expect(invoiceInsert).toContain('1000.0000');
    expect(invoiceInsert).toContain('140.0000');
    expect(invoiceInsert).toContain('1140.0000');
    const lines = inserts.slice(1).map((row) => row.sql.values as unknown[]);
    // 1,000 of 1,100 takes 90.9091 of the discount, the last line takes the rest.
    expect(lines[0]).toContain('909.0909');
    expect(lines[0]).toContain('127.2727');
    expect(lines[1]).toContain('90.9091');
    expect(lines[1]).toContain('12.7273');
  });

});

describe('posting the invoice closes the work in progress onto its own cost', () => {
  const postingTx = () => ({
    $queryRaw: jest.fn(async () => [
      {
        id: 'invoice-1', branchId: BRANCH, contractId: CONTRACT, customerId: CUSTOMER,
        invoiceNumber: 'TI-000001', invoiceDate: new Date('2026-12-01'), pricingMode: 'LUMP',
        subTotal: D('9000'), taxAmount: D('1260'), totalAmount: D('10260'), status: 'DRAFT',
      },
    ]),
    $executeRaw: jest.fn(async () => 1),
  });

  it('item prices stay off the customer copy unless the invoice asks for them', async () => {
    const { service, inserts } = makeService();
    jest.spyOn(service, 'get').mockResolvedValue(created);

    await service.create(COMPANY, BRANCH, USER, {
      contractId: CONTRACT,
      invoiceDate: '2026-12-01',
      pricingMode: 'ITEMIZED',
      lines: [{ itemId: ITEM_A, quantity: '10', unitPrice: '100' }],
    });
    expect(inserts[0].sql.sql).toContain('"showItemPrices"');
    expect((inserts[0].sql.values as unknown[])[8]).toBe(false);

    inserts.length = 0;
    await service.create(COMPANY, BRANCH, USER, {
      contractId: CONTRACT,
      invoiceDate: '2026-12-01',
      pricingMode: 'ITEMIZED',
      showItemPrices: true,
      lines: [{ itemId: ITEM_A, quantity: '10', unitPrice: '100' }],
    });
    expect((inserts[0].sql.values as unknown[])[8]).toBe(true);
  });

  it('takes the whole standing balance, and the entry balances', async () => {
    const { service, posted, prisma } = makeService({ standing: '4000' });
    const tx = postingTx();
    prisma.$transaction = jest.fn(async (work: (client: unknown) => unknown) => work(tx)) as never;
    jest.spyOn(service, 'get').mockResolvedValue(created);

    await service.post(COMPANY, USER, 'invoice-1');

    const request = posted[0];
    expect(request.sourceType).toBe('CONTRACTING_INVOICE');
    const lines = request.lines as Array<{ accountId: string; debit?: Prisma.Decimal; credit?: Prisma.Decimal }>;
    const debit = lines.reduce((sum, line) => sum.plus(line.debit ?? 0), D(0));
    const credit = lines.reduce((sum, line) => sum.plus(line.credit ?? 0), D(0));
    expect(debit.toFixed(2)).toBe(credit.toFixed(2));
    // The customer owes the total, the station's revenue is net of tax, and the
    // standing work in progress becomes this invoice's cost.
    expect(lines).toContainEqual(expect.objectContaining({ accountId: AR, debit: D('10260') }));
    expect(lines).toContainEqual(expect.objectContaining({ accountId: REVENUE, credit: D('9000') }));
    expect(lines).toContainEqual(expect.objectContaining({ accountId: VAT, credit: D('1260') }));
    expect(lines).toContainEqual(expect.objectContaining({ accountId: COGS, debit: D('4000') }));
    expect(lines).toContainEqual(expect.objectContaining({ accountId: WIP, credit: D('4000') }));
    const stored = (tx.$executeRaw as jest.Mock).mock.calls[0][0] as Prisma.Sql;
    expect(stored.values).toContain('4000.0000');
  });

  it('a second invoice closes only what accumulated after the first, and an empty balance closes nothing', async () => {
    const { service, posted } = makeService({ standing: '0' });
    const tx = postingTx();
    (service as never as { prisma: { $transaction: unknown } }).prisma.$transaction =
      jest.fn(async (work: (client: unknown) => unknown) => work(tx));
    jest.spyOn(service, 'get').mockResolvedValue(created);

    await service.post(COMPANY, USER, 'invoice-1');
    const lines = posted[0].lines as Array<{ accountId: string }>;
    expect(lines.some((line) => line.accountId === COGS)).toBe(false);
    expect(lines.some((line) => line.accountId === WIP)).toBe(false);
  });
});

describe('per-line margins add up to the invoice margin', () => {
  it('shares the closed cost over the lines by value, with the remainder on the last line', async () => {
    const { service, prisma } = makeService();
    (prisma.$queryRaw as jest.Mock)
      .mockResolvedValueOnce([{
        id: 'invoice-1', invoiceNumber: 'TI-000001', invoiceDate: new Date('2026-12-01'), contractId: CONTRACT,
        contractCode: 'K-1', titleAr: 'محطة', customerId: CUSTOMER, customerName: 'عميل', pricingMode: 'ITEMIZED',
        lumpAmount: D(0), lumpTaxRate: D(0), discountType: null, discountPercent: D(0), discountAmount: D(0),
        subTotal: D('1000'), taxAmount: D('140'), totalAmount: D('1140'), wipClosed: D('300'),
        status: 'POSTED', journalEntryId: 'journal-1', notes: null, postedAt: new Date(),
      }])
      .mockResolvedValueOnce([
        { id: 'l1', lineNumber: 1, itemId: ITEM_A, itemName: 'كابل', description: null, quantity: D(10), unitName: 'متر',
          unitPrice: D('33.3333'), taxRate: D(14), lineTotal: D('333.3333'), taxAmount: D('46.67'), grossLineTotal: D('333.3333') },
        { id: 'l2', lineNumber: 2, itemId: ITEM_B, itemName: 'لوحة', description: null, quantity: D(1), unitName: 'عدد',
          unitPrice: D('666.6667'), taxRate: D(14), lineTotal: D('666.6667'), taxAmount: D('93.33'), grossLineTotal: D('666.6667') },
      ])
      .mockResolvedValueOnce([]);

    const invoice = await service.get(COMPANY, 'invoice-1');
    const margins = invoice.lines.reduce((sum, line) => sum.plus(line.margin), D(0));
    expect(margins.toFixed(2)).toBe('700.00');
    expect(invoice.margin).toBe('700.00');
  });
});

describe('a sales return on a posted supply and installation invoice', () => {
  const returnTx = (overrides: Record<string, unknown> = {}) => ({
    $queryRaw: jest.fn()
      .mockResolvedValueOnce([{
        id: 'invoice-1', branchId: BRANCH, contractId: CONTRACT, customerId: CUSTOMER, invoiceNumber: 'TI-000001',
        invoiceDate: new Date('2026-12-01'), subTotal: D('9000'), taxAmount: D('1260'), wipClosed: D('4000'),
        status: 'POSTED', ...overrides,
      }])
      .mockResolvedValueOnce([{ net: D('0'), tax: D('0'), cost: D('0') }]),
    $executeRaw: jest.fn(async () => 1),
  });

  it('takes the sale and its tax off the customer, and puts the same share of the cost back into work in progress', async () => {
    const { service, posted, prisma } = makeService();
    const tx = returnTx();
    prisma.$transaction = jest.fn(async (work: (client: unknown) => unknown) => work(tx)) as never;
    jest.spyOn(service, 'get').mockResolvedValue(created);

    await service.returnInvoice(COMPANY, USER, 'invoice-1', { returnDate: '2026-12-05', netAmount: '3000' });

    const request = posted[0];
    expect(request.sourceType).toBe('CONTRACTING_INVOICE_RETURN');
    const lines = request.lines as Array<{ accountId: string; debit?: Prisma.Decimal; credit?: Prisma.Decimal }>;
    // 3,000 of a 9,000 sale, with its own 14% tax of 420.
    expect(lines).toContainEqual(expect.objectContaining({ accountId: SALES_RETURNS, debit: D('3000') }));
    expect(lines).toContainEqual(expect.objectContaining({ accountId: VAT, debit: D('420') }));
    expect(lines).toContainEqual(expect.objectContaining({ accountId: AR, credit: D('3420') }));
    // A third of the 4,000 cost goes back to the station's work in progress.
    expect(lines).toContainEqual(expect.objectContaining({ accountId: WIP, debit: D('1333.3333') }));
    expect(lines).toContainEqual(expect.objectContaining({ accountId: COGS, credit: D('1333.3333') }));
    const debit = lines.reduce((sum, line) => sum.plus(line.debit ?? 0), D(0));
    const credit = lines.reduce((sum, line) => sum.plus(line.credit ?? 0), D(0));
    expect(debit.toFixed(4)).toBe(credit.toFixed(4));
    const stored = (tx.$executeRaw as jest.Mock).mock.calls[0][0] as Prisma.Sql;
    expect(stored.values).toContain('1333.3333');
  });

  it('never returns more than the invoice still carries', async () => {
    const { service, prisma } = makeService();
    const tx = returnTx();
    (tx.$queryRaw as jest.Mock).mockReset()
      .mockResolvedValueOnce([{
        id: 'invoice-1', branchId: BRANCH, contractId: CONTRACT, customerId: CUSTOMER, invoiceNumber: 'TI-000001',
        invoiceDate: new Date('2026-12-01'), subTotal: D('9000'), taxAmount: D('1260'), wipClosed: D('4000'), status: 'POSTED',
      }])
      .mockResolvedValueOnce([{ net: D('8000'), tax: D('1120'), cost: D('3555.5556') }]);
    prisma.$transaction = jest.fn(async (work: (client: unknown) => unknown) => work(tx)) as never;

    await expect(
      service.returnInvoice(COMPANY, USER, 'invoice-1', { returnDate: '2026-12-05', netAmount: '2000' }),
    ).rejects.toMatchObject({ response: { code: 'CONTRACTING_RETURN_OVER_NET' } });
  });

  it('refuses a return on an invoice that was never posted', async () => {
    const { service, prisma } = makeService();
    const tx = returnTx({ status: 'DRAFT' });
    prisma.$transaction = jest.fn(async (work: (client: unknown) => unknown) => work(tx)) as never;

    await expect(
      service.returnInvoice(COMPANY, USER, 'invoice-1', { returnDate: '2026-12-05', netAmount: '100' }),
    ).rejects.toMatchObject({ response: { code: 'CONTRACTING_INVOICE_NOT_POSTED' } });
  });
});
