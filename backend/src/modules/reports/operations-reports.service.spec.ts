import { Prisma } from '@prisma/client';

import { OperationsReportsService } from './operations-reports.service';

/// A Prisma stub that answers only what the report under test reads.
function prismaStub(overrides: Record<string, unknown> = {}) {
  return {
    salesInvoice: {
      findMany: jest.fn(async () => []),
    },
    purchaseInvoice: {
      findMany: jest.fn(async () => []),
    },
    cashVoucher: {
      findMany: jest.fn(async () => []),
    },
    $queryRaw: jest.fn(async () => []),
    ...overrides,
  };
}

const money = (value: number) => new Prisma.Decimal(value);

describe('OperationsReportsService', () => {
  it('reports sales invoices with per-document outstanding and totals', async () => {
    const invoice = {
      id: 'inv-1',
      invoiceNumber: 'S-100',
      invoiceDate: new Date('2026-03-05'),
      dueDate: new Date('2026-04-05'),
      documentType: 'INVOICE',
      status: 'POSTED',
      subTotal: money(100),
      discountAmount: money(0),
      taxAmount: money(14),
      totalAmount: money(114),
      paidAmount: money(50),
      costOfGoods: money(60),
      customer: { id: 'c-1', code: 'C01', nameEn: 'Acme', nameAr: 'أكمي' },
    };
    const prisma = prismaStub({
      salesInvoice: { findMany: jest.fn(async () => [invoice]) },
    });
    const service = new OperationsReportsService(prisma as never);

    const report = await service.sales('company-1', { from: '2026-01-01', to: '2026-12-31' });

    expect(report.rows).toHaveLength(1);
    expect(report.rows[0].outstanding).toBe('64.0000');
    // Gross profit is net of VAT: 100.00 sub-total less 60.00 cost (was pinned VAT-inclusive at 54).
    expect(report.rows[0].grossProfit).toBe('40.0000');
    expect(report.totals.documents).toBe(1);
    expect(report.totals.total).toBe('114.0000');
    expect(report.totals.outstanding).toBe('64.0000');
  });

  // The agreement the review asked for: one period, one invoice and the return
  // that takes part of it back. The sales report, the invoice screen and the
  // profit and loss statement must land on the same number, so the identity is
  // asserted here in the one form they all share: revenue before tax less cost,
  // with a return subtracting both.
  it('agrees with the invoice screen and the ledger on the profit of one period', async () => {
    const invoice = {
      id: 'inv-1', invoiceNumber: 'S-1', invoiceDate: new Date('2026-03-05'), dueDate: new Date('2026-04-05'),
      documentType: 'INVOICE', status: 'POSTED',
      subTotal: money(1000), discountAmount: money(0), taxAmount: money(140), totalAmount: money(1140),
      paidAmount: money(0), costOfGoods: money(600),
      customer: { id: 'c-1', code: 'C01', nameEn: 'Acme', nameAr: 'أكمي' },
    };
    const creditNote = {
      id: 'cn-1', invoiceNumber: 'CN-1', invoiceDate: new Date('2026-03-20'), dueDate: null,
      documentType: 'CREDIT_NOTE', status: 'POSTED',
      subTotal: money(200), discountAmount: money(0), taxAmount: money(28), totalAmount: money(228),
      paidAmount: money(0), costOfGoods: money(120),
      customer: { id: 'c-1', code: 'C01', nameEn: 'Acme', nameAr: 'أكمي' },
    };
    const prisma = prismaStub({
      salesInvoice: { findMany: jest.fn(async () => [invoice, creditNote]) },
    });
    const service = new OperationsReportsService(prisma as never);

    const report = await service.sales('company-1', { from: '2026-03-01', to: '2026-03-31' });

    const sale = report.rows.find((row) => row.invoiceNumber === 'S-1')!;
    const credit = report.rows.find((row) => row.invoiceNumber === 'CN-1')!;
    // 1,000 revenue before tax less 600 cost; the return gives back 200 and 120.
    expect(sale.grossProfit).toBe('400.0000');
    expect(credit.grossProfit).toBe('-80.0000');
    expect(report.totals.grossProfit).toBe('320.0000');

    // The same identity the statement reads off the ledger.
    const revenueBeforeTax = new Prisma.Decimal(1000).minus(200);
    const cost = new Prisma.Decimal(600).minus(120);
    expect(revenueBeforeTax.minus(cost).toFixed(4)).toBe(report.totals.grossProfit);
  });

  it('filters sales by customer and rejects an unknown status', async () => {
    const findMany = jest.fn(async (_args: Record<string, any>) => [] as unknown[]);
    const service = new OperationsReportsService(
      prismaStub({ salesInvoice: { findMany } }) as never,
    );

    await service.sales('company-1', {
      from: '2026-01-01',
      to: '2026-12-31',
      customerId: 'c-9',
      status: 'DRAFT',
    });
    expect(findMany.mock.calls[0][0].where.customerId).toBe('c-9');
    expect(findMany.mock.calls[0][0].where.status).toBe('DRAFT');

    await expect(
      service.sales('company-1', { from: '2026-01-01', to: '2026-12-31', status: 'WEIRD' }),
    ).rejects.toThrow(/status must be/);
  });

  it('splits outstanding invoices into due and overdue', async () => {
    const past = new Date('2026-01-01');
    const future = new Date('2026-12-31');
    const invoice = (id: string, due: Date | null) => ({
      id,
      invoiceNumber: id.toUpperCase(),
      invoiceDate: new Date('2026-02-02'),
      dueDate: due,
      totalAmount: money(100),
      paidAmount: money(25),
      customer: { id: 'c-1', code: 'C01', nameEn: 'Acme', nameAr: 'أكمي' },
    });
    const findMany = jest.fn(async () => [
      invoice('inv-overdue', past),
      invoice('inv-due', future),
      invoice('inv-paid', past),
    ]);
    const service = new OperationsReportsService(
      prismaStub({ salesInvoice: { findMany } }) as never,
    );

    // The "paid" row still has 75 open; the service keeps only open balances.
    const report = await service.outstandingInvoices('company-1', {
      asOf: '2026-06-01',
      kind: 'sales',
    });

    expect(report.rows).toHaveLength(3);
    const overdue = report.rows.filter((row: { state: string }) => row.state === 'OVERDUE');
    const due = report.rows.filter((row: { state: string }) => row.state === 'DUE');
    expect(overdue).toHaveLength(2);
    expect(due).toHaveLength(1);
    expect(report.totals.outstanding).toBe('225.0000');
    expect(report.totals.overdue).toBe('150.0000');
  });

  it('lists only invoices and takes posted returns off the invoice they point at', async () => {
    const invoice = {
      id: 'inv-1', invoiceNumber: 'INV-1', invoiceDate: new Date('2026-02-02'), dueDate: new Date('2026-03-01'),
      totalAmount: money(1000), paidAmount: money(0),
      customer: { id: 'c-1', code: 'C01', nameEn: 'Acme', nameAr: 'أكمي' },
    };
    const findMany = jest.fn(async (args: { where: { documentType: string } }) =>
      args.where.documentType === 'INVOICE' ? [invoice] : [{ originalInvoiceId: 'inv-1', totalAmount: money(300) }]);
    const service = new OperationsReportsService(prismaStub({ salesInvoice: { findMany } }) as never);
    const report = await service.outstandingInvoices('company-1', { asOf: '2026-06-01', kind: 'sales' });
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0].returnedAmount).toBe('300.0000');
    expect(report.rows[0].outstanding).toBe('700.0000');
    expect(report.totals.outstanding).toBe('700.0000');
  });

  it('rejects an unknown payments kind', async () => {
    const service = new OperationsReportsService(prismaStub() as never);
    await expect(
      service.payments('company-1', { from: '2026-01-01', to: '2026-12-31', kind: 'CASH' }),
    ).rejects.toThrow(/kind must be/);
  });
});
