import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { ReportsService } from './reports.service';

const internals = (service: ReportsService) => service as unknown as {
  parseDate(value: string, field: string): Date;
  period(query: { from: string; to: string }): unknown;
  prisma: {
    salesInvoice: { findMany: jest.Mock };
    purchaseInvoice: { findMany: jest.Mock };
    cashVoucher: { findMany: jest.Mock };
  };
};

describe('ReportsService date validation', () => {
  const service = new ReportsService({} as unknown as PrismaService);

  it('accepts a valid date-only value', () => {
    const parsed = internals(service).parseDate('2026-02-28', 'from') as Date;
    expect(parsed.toISOString().slice(0, 10)).toBe('2026-02-28');
  });

  it('rejects an impossible calendar date', () => {
    expect(() => internals(service).parseDate('2026-02-31', 'from')).toThrow(
      BadRequestException,
    );
  });

  it('rejects an impossible date inside an ISO timestamp', () => {
    expect(() =>
      internals(service).parseDate('2026-02-31T00:00:00Z', 'asOf'),
    ).toThrow(BadRequestException);
  });

  it('accepts a valid ISO timestamp', () => {
    const parsed = internals(service).parseDate('2026-02-28T12:30:00Z', 'asOf') as Date;
    expect(parsed.toISOString()).toBe('2026-02-28T12:30:00.000Z');
  });

  it('rejects an unparseable date', () => {
    expect(() => internals(service).parseDate('not-a-date', 'asOf')).toThrow(
      BadRequestException,
    );
  });

  it('rejects a period whose start is after its end', () => {
    expect(() =>
      internals(service).period({ from: '2026-10-02', to: '2026-10-01' }),
    ).toThrow(BadRequestException);
  });
});

describe('account ledger manual journal navigation', () => {
  it('links a source-less movement to its own journal entry instead of a null document', async () => {
    const d = (value: number) => new Prisma.Decimal(value);
    const prisma = {
      account: { findFirst: jest.fn().mockResolvedValue({ id: 'account' }) },
      $queryRaw: jest.fn().mockResolvedValue([{ net: d(0) }]),
      journalLine: { findMany: jest.fn().mockResolvedValue([{
        journalEntryId: 'journal', debit: d(100), credit: d(0), description: null,
        entry: { entryNumber: 'JV-1', entryDate: new Date('2026-10-18'), description: 'Manual', sourceType: null, sourceId: null, sourceNumber: null, reversalOfId: null },
      }]) },
    };
    const result = await new ReportsService(prisma as unknown as PrismaService).accountLedger('company', 'account', { from: '2026-10-01', to: '2026-10-18' });
    expect(result.movements[0].source).toEqual({ type: 'JOURNAL_ENTRY', id: 'journal', number: 'JV-1' });
    expect(result.closing).toBe('100.0000');
  });
});

describe('customer and supplier balance reports read returns with the right sign', () => {
  const d = (value: string) => new Prisma.Decimal(value);

  const serviceFor = (invoices: unknown[], vouchers: unknown[] = [], openingRows: unknown[] = []) =>
    new ReportsService({
      $queryRaw: jest.fn().mockResolvedValue(openingRows),
      customer: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'c1', code: 'C-1', nameEn: 'Alpha', nameAr: 'ألفا', phone: null },
        ]),
      },
      supplier: {
        findMany: jest.fn().mockResolvedValue([
          { id: 's1', code: 'S-1', nameEn: 'Beta', nameAr: 'بيتا', phone: null },
        ]),
      },
      salesInvoice: { findMany: jest.fn().mockResolvedValue(invoices) },
      purchaseInvoice: { findMany: jest.fn().mockResolvedValue(invoices) },
      cashVoucher: { findMany: jest.fn().mockResolvedValue(vouchers) },
    } as unknown as PrismaService);

  it('adds the opening balance to what a customer owes and what is owed to a supplier', async () => {
    const customers = await serviceFor([], [], [{ id: 'c1', debit: d('30000'), credit: d('0') }]).customerBalances('company', {});
    expect(customers.rows[0]).toMatchObject({ openingBalance: '30000.0000', balance: '30000.0000', netBalance: '30000.0000' });
    const suppliers = await serviceFor([], [], [{ id: 's1', debit: d('0'), credit: d('50000') }]).supplierBalances('company', {});
    expect(suppliers.rows[0]).toMatchObject({ openingBalance: '50000.0000', balance: '50000.0000' });
  });

  it('subtracts a sales return from what the customer owes', async () => {
    const result = await serviceFor([
      { customerId: 'c1', documentType: 'INVOICE', totalAmount: d('456'), paidAmount: d('200') },
      { customerId: 'c1', documentType: 'CREDIT_NOTE', totalAmount: d('57'), paidAmount: d('0') },
    ]).customerBalances('company', {});
    // 456 invoiced, 200 collected, 57 returned: the customer owes 199, not 313.
    // Returns are shown on their own line rather than netted into the invoice
    // total, so a reader still sees what was originally sold.
    expect(result.rows[0].invoiced).toBe('456.0000');
    expect(result.rows[0].notes).toBe('57.0000');
    expect(result.rows[0].paid).toBe('200.0000');
    expect(result.rows[0].balance).toBe('199.0000');
  });

  it('subtracts a purchase return from what the company owes the supplier', async () => {
    const result = await serviceFor([
      { supplierId: 's1', documentType: 'INVOICE', totalAmount: d('456'), paidAmount: d('200') },
      { supplierId: 's1', documentType: 'DEBIT_NOTE', totalAmount: d('182.4'), paidAmount: d('0') },
    ]).supplierBalances('company', {});
    expect(result.rows[0].invoiced).toBe('456.0000');
    expect(result.rows[0].notes).toBe('182.4000');
    expect(result.rows[0].balance).toBe('73.6000');
  });

  it('takes money paid on account off the customer balance, so it matches the ledger', async () => {
    const result = await serviceFor(
      [{ customerId: 'c1', documentType: 'INVOICE', totalAmount: d('1000'), paidAmount: d('600') }],
      [
        // 200 receipt that settled nothing: a credit on the customer account.
        { customerId: 'c1', kind: 'RECEIPT', amount: d('200'), allocations: [] },
        // 600 receipt fully allocated to the invoice: not a credit.
        { customerId: 'c1', kind: 'RECEIPT', amount: d('600'), allocations: [{ amount: d('600') }] },
      ],
    ).customerBalances('company', {});
    expect(result.rows[0].balance).toBe('400.0000');
    expect(result.rows[0].onAccount).toBe('200.0000');
    expect(result.rows[0].netBalance).toBe('200.0000');
  });

  it('keeps a customer who only has a credit in the report instead of dropping them', async () => {
    const result = await serviceFor(
      [],
      [{ customerId: 'c1', kind: 'RECEIPT', amount: d('150'), allocations: [] }],
    ).customerBalances('company', {});
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].balance).toBe('0.0000');
    expect(result.rows[0].netBalance).toBe('-150.0000');
  });

  it('treats a payment made before the invoice as a supplier prepayment', async () => {
    const result = await serviceFor(
      [{ supplierId: 's1', documentType: 'INVOICE', totalAmount: d('960'), paidAmount: d('960') }],
      [{ supplierId: 's1', kind: 'PAYMENT', amount: d('40'), allocations: [] }],
    ).supplierBalances('company', {});
    expect(result.rows[0].balance).toBe('0.0000');
    expect(result.rows[0].onAccount).toBe('40.0000');
    expect(result.rows[0].netBalance).toBe('-40.0000');
  });

  it('uses a refund to the customer to reduce the credit, not to grow it', async () => {
    const result = await serviceFor(
      [{ customerId: 'c1', documentType: 'INVOICE', totalAmount: d('1000'), paidAmount: d('1000') }],
      [
        { customerId: 'c1', kind: 'RECEIPT', amount: d('200'), allocations: [] },
        { customerId: 'c1', kind: 'PAYMENT', amount: d('50'), allocations: [] },
      ],
    ).customerBalances('company', {});
    expect(result.rows[0].onAccount).toBe('150.0000');
    expect(result.rows[0].netBalance).toBe('-150.0000');
  });

  it('asks only for live invoices, so a reversed invoice is not counted again', async () => {
    const service = serviceFor([]);
    await service.customerBalances('company', {});
    const where = internals(service).prisma.salesInvoice.findMany.mock.calls[0][0].where;
    expect(where.status).toBe('POSTED');
    const select = internals(service).prisma.salesInvoice.findMany.mock.calls[0][0].select;
    expect(select.documentType).toBe(true);
  });

  it('applies the selected branch to customer and supplier invoices and vouchers', async () => {
    const service = serviceFor([]);
    await service.customerBalances('company', { branchId: 'branch-1' });
    await service.supplierBalances('company', { branchId: 'branch-1' });
    const prisma = internals(service).prisma;

    expect(prisma.salesInvoice.findMany.mock.calls[0][0].where.branchId).toBe('branch-1');
    expect(prisma.purchaseInvoice.findMany.mock.calls[0][0].where.branchId).toBe('branch-1');
    expect(prisma.cashVoucher.findMany.mock.calls[0][0].where.branchId).toBe('branch-1');
    expect(prisma.cashVoucher.findMany.mock.calls[1][0].where.branchId).toBe('branch-1');
  });
});
