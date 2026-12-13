import { Prisma } from '@prisma/client';

import { PartiesService } from './parties.service';

const money = (value: number) => new Prisma.Decimal(value);

function stub(data: {
  party?: unknown;
  invoices?: unknown[];
  vouchers?: unknown[];
  offsets?: unknown[];
}) {
  return {
    customer: {
      findFirst: jest.fn(async () => data.party ?? { id: 'c-1' }),
      findMany: jest.fn(async () => []),
      count: jest.fn(async () => 0),
    },
    supplier: {
      findFirst: jest.fn(async () => data.party ?? { id: 's-1' }),
      findMany: jest.fn(async () => []),
      count: jest.fn(async () => 0),
    },
    salesInvoice: {
      findMany: jest.fn(async () => data.invoices ?? []),
    },
    purchaseInvoice: {
      findMany: jest.fn(async () => data.invoices ?? []),
    },
    cashVoucher: {
      findMany: jest.fn(async () => data.vouchers ?? []),
    },
    // The statement reads the settlements between the partner and itself, and the
    // entries that cancelled them. A statement with none answers empty, which is what
    // these cases are about.
    partyOffset: {
      findMany: jest.fn(async () => data.offsets ?? []),
    },
    journalEntry: {
      findMany: jest.fn(async () => []),
    },
    $transaction: jest.fn(async (work: unknown[]) => Promise.all(work)),
    $queryRaw: jest.fn(async () => []),
  };
}

const baseParty = {
  id: 'c-1',
  paymentTermDays: 0,
  companyId: 'company-1',
  code: 'C01',
  nameEn: 'Acme',
  nameAr: 'أكمي',
  phone: null,
  email: null,
  taxNumber: null,
  address: null,
  creditLimit: money(0),
  isActive: true,
  notes: null,
  createdAt: new Date('2026-01-01'),
};

describe('PartiesService statement', () => {
  it('runs a customer balance with an opening balance and ordered movements', async () => {
    const prisma = stub({
      party: baseParty,
      invoices: [
        {
          id: 'inv-old',
          invoiceNumber: 'S-1',
          invoiceDate: new Date('2026-01-10'),
          totalAmount: money(100),
          documentType: 'INVOICE',
          status: 'POSTED',
          notes: null,
        },
        {
          id: 'inv-new',
          invoiceNumber: 'S-2',
          invoiceDate: new Date('2026-03-01'),
          totalAmount: money(50),
          documentType: 'INVOICE',
          status: 'POSTED',
          notes: null,
        },
      ],
      vouchers: [
        {
          id: 'v-1',
          voucherNumber: 'R-1',
          voucherDate: new Date('2026-02-15'),
          kind: 'RECEIPT',
          status: 'POSTED',
          amount: money(30),
          description: null,
          customerId: 'c-1',
          supplierId: null,
          allocations: [],
        },
        {
          id: 'v-old',
          voucherNumber: 'R-0',
          voucherDate: new Date('2026-01-20'),
          kind: 'RECEIPT',
          status: 'POSTED',
          amount: money(10),
          description: null,
          customerId: 'c-1',
          supplierId: null,
          allocations: [],
        },
      ],
    });
    const service = new PartiesService(prisma as never, { record: jest.fn() } as never);

    const statement = await service.statement('company-1', 'customer', 'c-1', {
      from: '2026-02-01',
      to: '2026-03-31',
    });

    // 100 invoiced in January less 10 received in January is the opening.
    expect(statement.openingBalance).toBe('90.0000');
    // In the period: receipt 30 (credit) then invoice 50 (debit).
    expect(statement.rows.map((row: { number: string }) => row.number)).toEqual(['R-1', 'S-2']);
    expect(statement.rows[0].balance).toBe('60.0000');
    expect(statement.rows[1].balance).toBe('110.0000');
    expect(statement.closingBalance).toBe('110.0000');
    // Every row says on its face that it is a posted document, so a printed
    // statement can be read without asking the screen what it left out.
    expect(statement.rows.every((row: { status: string }) => row.status === 'POSTED')).toBe(
      true,
    );
  });

  it('mirrors the direction for a supplier: purchases are credits', async () => {
    const prisma = stub({
      party: { ...baseParty, id: 's-1', code: 'V01' },
      invoices: [
        {
          id: 'pinv',
          invoiceNumber: 'P-1',
          invoiceDate: new Date('2026-02-02'),
          totalAmount: money(200),
          documentType: 'INVOICE',
          status: 'POSTED',
          notes: null,
        },
      ],
      vouchers: [
        {
          id: 'v-2',
          voucherNumber: 'PAY-1',
          voucherDate: new Date('2026-02-10'),
          kind: 'PAYMENT',
          status: 'POSTED',
          amount: money(80),
          description: null,
          customerId: null,
          supplierId: 's-1',
          allocations: [],
        },
      ],
    });
    const service = new PartiesService(prisma as never, { record: jest.fn() } as never);

    const statement = await service.statement('company-1', 'supplier', 's-1', {
      from: '2026-02-01',
      to: '2026-02-28',
    });

    // A purchase is what we owe (credit); a payment reduces it (debit).
    expect(statement.openingBalance).toBe('0.0000');
    expect(statement.rows[0].credit).toBe('200.0000');
    expect(statement.rows[1].debit).toBe('80.0000');
    // Negative closing for a supplier means we owe them 120.
    expect(statement.closingBalance).toBe('-120.0000');
  });

  it('shows a voucher that reaches the partner only through its allocations, once', async () => {
    // A receipt written before the API demanded a partner can name nobody and
    // still settle this customer's invoices. The statement must find it, and
    // `some` must hand back one voucher however many invoices it settled -
    // the money moved once, so it is one row.
    const prisma = stub({
      party: baseParty,
      invoices: [
        {
          id: 'inv-1',
          invoiceNumber: 'S-1',
          invoiceDate: new Date('2026-02-01'),
          totalAmount: money(100),
          documentType: 'INVOICE',
          status: 'POSTED',
          notes: null,
        },
      ],
      vouchers: [
        {
          id: 'v-alloc',
          voucherNumber: 'R-ALLOC',
          voucherDate: new Date('2026-02-10'),
          kind: 'RECEIPT',
          status: 'POSTED',
          amount: money(100),
          description: null,
          // Names nobody: the only thing tying it to the customer is that it
          // settled two of that customer's invoices.
          customerId: null,
          supplierId: null,
          allocations: [{ amount: money(60) }, { amount: money(40) }],
        },
      ],
    });
    const service = new PartiesService(prisma as never, { record: jest.fn() } as never);

    const statement = await service.statement('company-1', 'customer', 'c-1', {
      from: '2026-02-01',
      to: '2026-02-28',
    });

    expect(statement.rows.map((row: { number: string }) => row.number)).toEqual([
      'S-1',
      'R-ALLOC',
    ]);
    expect(statement.closingBalance).toBe('0.0000');

    // The filter asks the database, not this service, to do the joining, so a
    // busy partner does not load the whole voucher table.
    const where = (prisma.cashVoucher.findMany as jest.Mock).mock.calls[0][0].where;
    expect(where.OR).toEqual([
      { customerId: 'c-1' },
      {
        allocations: {
          some: { salesInvoice: { customerId: 'c-1', deletedAt: null } },
        },
      },
    ]);
  });

  it('counts only the part of a shared legacy voucher that settled this partner', async () => {
    // A restored old voucher can name nobody and settle invoices of two
    // customers. The query narrows its allocations to this customer's
    // invoices; the row must carry that part, not the whole voucher, or the
    // statement would claim money that belonged to somebody else.
    const prisma = stub({
      party: baseParty,
      invoices: [
        {
          id: 'inv-40',
          invoiceNumber: 'S-40',
          invoiceDate: new Date('2026-02-01'),
          totalAmount: money(40),
          documentType: 'INVOICE',
          status: 'POSTED',
          notes: null,
        },
      ],
      vouchers: [
        {
          id: 'v-shared',
          voucherNumber: 'R-SHARED',
          voucherDate: new Date('2026-02-10'),
          kind: 'RECEIPT',
          status: 'POSTED',
          amount: money(100),
          description: null,
          customerId: null,
          supplierId: null,
          // Already narrowed by the query to this customer's allocations.
          allocations: [{ amount: money(40) }],
        },
      ],
    });
    const service = new PartiesService(prisma as never, { record: jest.fn() } as never);

    const statement = await service.statement('company-1', 'customer', 'c-1', {
      from: '2026-02-01',
      to: '2026-02-28',
    });

    const rows = statement.rows.filter((r: { number: string }) => r.number === 'R-SHARED');
    expect(rows).toHaveLength(1);
    expect(rows[0].credit).toBe('40.0000');
    // The account balances: the 40 invoice and the 40 it settled.
    expect(statement.closingBalance).toBe('0.0000');
  });

  it('uses the purchase side of the allocation for a supplier voucher', async () => {
    const prisma = stub({
      party: { ...baseParty, id: 's-1', code: 'V01' },
      invoices: [],
      vouchers: [],
    });
    const service = new PartiesService(prisma as never, { record: jest.fn() } as never);

    await service.statement('company-1', 'supplier', 's-1', {
      from: '2026-02-01',
      to: '2026-02-28',
    });

    const where = (prisma.cashVoucher.findMany as jest.Mock).mock.calls[0][0].where;
    expect(where.OR).toEqual([
      { supplierId: 's-1' },
      {
        allocations: {
          some: { purchaseInvoice: { supplierId: 's-1', deletedAt: null } },
        },
      },
    ]);
  });

  it('restricts a branch statement, including its opening balances, invoices and vouchers', async () => {
    const prisma = stub({ party: baseParty });
    const service = new PartiesService(prisma as never, { record: jest.fn() } as never);

    await service.statement('company-1', 'customer', 'c-1', {
      from: '2026-02-01',
      to: '2026-02-28',
      branchId: 'branch-1',
    });

    expect((prisma.salesInvoice.findMany as jest.Mock).mock.calls[0][0].where.branchId).toBe('branch-1');
    expect((prisma.cashVoucher.findMany as jest.Mock).mock.calls[0][0].where.branchId).toBe('branch-1');
    const openingQuery = (prisma.$queryRaw as jest.Mock).mock.calls[0][0] as { sql: string; values: unknown[] };
    expect(openingQuery.sql).toContain('branchId');
    expect(openingQuery.values).toContain('branch-1');
  });

  it('orders documents that share a date, so the statement never changes shape', async () => {
    const sameDay = new Date('2026-02-05');
    const prisma = stub({
      party: baseParty,
      invoices: [
        {
          id: 'inv-b',
          invoiceNumber: 'S-2',
          invoiceDate: sameDay,
          totalAmount: money(50),
          documentType: 'INVOICE',
          status: 'POSTED',
          notes: null,
        },
        {
          id: 'inv-a',
          invoiceNumber: 'S-1',
          invoiceDate: sameDay,
          totalAmount: money(100),
          documentType: 'INVOICE',
          status: 'POSTED',
          notes: null,
        },
      ],
      vouchers: [
        {
          // The stub hands the rows back in this order; the service must not
          // keep it, because the database is free to return any order it likes.
          id: 'v-1',
          voucherNumber: 'R-9',
          voucherDate: sameDay,
          kind: 'RECEIPT',
          status: 'POSTED',
          amount: money(30),
          description: null,
          customerId: 'c-1',
          supplierId: null,
          allocations: [],
        },
      ],
    });
    const service = new PartiesService(prisma as never, { record: jest.fn() } as never);

    const statement = await service.statement('company-1', 'customer', 'c-1', {
      from: '2026-02-01',
      to: '2026-02-28',
    });

    expect(statement.rows.map((row: { number: string }) => row.number)).toEqual([
      'R-9',
      'S-1',
      'S-2',
    ]);
    // Receipt 30, then +100, then +50 - one balance per row, in that order.
    expect(statement.rows.map((row: { balance: string }) => row.balance)).toEqual([
      '-30.0000',
      '70.0000',
      '120.0000',
    ]);
    expect(statement.closingBalance).toBe('120.0000');
    // Opening plus the period's own movements has to land on the closing,
    // whatever order the rows arrived in.
    const net = Number(statement.totalDebit) - Number(statement.totalCredit);
    expect(Number(statement.openingBalance) + net).toBeCloseTo(
      Number(statement.closingBalance),
      4,
    );
  });

  it('prints a cash invoice together with the money that settled it', async () => {
    // A «كاش» invoice settles inside its own journal entry, so the statement
    // has to show the document and the settlement side by side - and close at
    // zero, because nothing was ever owed.
    const prisma = stub({
      party: baseParty,
      invoices: [
        {
          id: 'inv-cash',
          invoiceNumber: 'S-7',
          invoiceDate: new Date('2026-02-10'),
          totalAmount: money(114),
          paidAmount: money(114),
          cashAccountId: 'box-1',
          documentType: 'INVOICE',
          status: 'POSTED',
          notes: null,
        },
      ],
    });
    const service = new PartiesService(prisma as never, { record: jest.fn() } as never);

    const statement = await service.statement('company-1', 'customer', 'c-1', {
      from: '2026-02-01',
      to: '2026-02-28',
    });

    expect(statement.rows.map((row: { type: string }) => row.type)).toEqual([
      'SALES_INVOICE',
      'CASH_RECEIPT',
    ]);
    expect(statement.rows[0].debit).toBe('114.0000');
    expect(statement.rows[1].credit).toBe('114.0000');
    expect(statement.rows[1].balance).toBe('0.0000');
    expect(statement.closingBalance).toBe('0.0000');
    // What was paid is counted as paid, not left beside a balance that fell.
    expect(statement.totals.paid).toBe('114.0000');
  });

  it('prints a cash purchase as the supplier being paid', async () => {
    const prisma = stub({
      party: { ...baseParty, id: 's-1' },
      invoices: [
        {
          id: 'bill-cash',
          invoiceNumber: 'P-3',
          invoiceDate: new Date('2026-02-11'),
          totalAmount: money(57),
          paidAmount: money(57),
          cashAccountId: 'box-1',
          documentType: 'INVOICE',
          status: 'POSTED',
          notes: null,
        },
      ],
    });
    const service = new PartiesService(prisma as never, { record: jest.fn() } as never);

    const statement = await service.statement('company-1', 'supplier', 's-1', {
      from: '2026-02-01',
      to: '2026-02-28',
    });

    expect(statement.rows.map((row: { type: string }) => row.type)).toEqual([
      'PURCHASE_INVOICE',
      'CASH_PAYMENT',
    ]);
    // A bill credits the supplier; the payment beside it debits them.
    expect(statement.rows[0].credit).toBe('57.0000');
    expect(statement.rows[1].debit).toBe('57.0000');
    expect(statement.closingBalance).toBe('0.0000');
  });
});
