import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { ReportsService } from './reports.service';

const internals = (service: ReportsService) => service as unknown as {
  parseDate(value: string, field: string): Date;
  period(companyId: string, query: { from: string; to: string }): Promise<unknown>;
  prisma: { $queryRaw: jest.Mock };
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

  it('rejects a period whose start is after its end', async () => {
    await expect(
      internals(service).period('company', { from: '2026-10-02', to: '2026-10-01' }),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('account ledger manual journal navigation', () => {
  it('links a source-less movement to its own journal entry instead of a null document', async () => {
    const d = (value: number) => new Prisma.Decimal(value);
    const prisma = {
      account: { findFirst: jest.fn().mockResolvedValue({ id: 'account' }) },
      $queryRaw: jest
        .fn()
        // Opening balance before the period.
        .mockResolvedValueOnce([{ net: d(0) }])
        // The page of lines, with the running balance the window computed.
        .mockResolvedValueOnce([
          {
            entryId: 'journal',
            entryNumber: 'JV-1',
            entryDate: new Date('2026-10-18'),
            description: 'Manual',
            lineDescription: null,
            debit: d(100),
            credit: d(0),
            running: d(100),
            sourceType: null,
            sourceId: null,
            sourceNumber: null,
            reversalOfId: null,
            total: 1,
          },
        ])
        // Period total, for the closing balance.
        .mockResolvedValueOnce([{ net: d(100) }]),
    };
    const result = await new ReportsService(prisma as unknown as PrismaService).accountLedger('company', 'account', { from: '2026-10-01', to: '2026-10-18' });
    expect(result.movements[0].source).toEqual({ type: 'JOURNAL_ENTRY', id: 'journal', number: 'JV-1' });
    expect(result.movements[0].runningBalance).toBe('100.0000');
    expect(result.closing).toBe('100.0000');
    expect(result.paging).toMatchObject({ page: 1, pageSize: 200, totalLines: 1, totalPages: 1 });
  });

  it('adds the opening balance to the running balance the database returns', async () => {
    const d = (value: number) => new Prisma.Decimal(value);
    const prisma = {
      account: { findFirst: jest.fn().mockResolvedValue({ id: 'account' }) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ net: d(500) }])
        .mockResolvedValueOnce([
          {
            entryId: 'journal', entryNumber: 'JV-2', entryDate: new Date('2026-10-18'),
            description: 'Manual', lineDescription: 'Bank charges',
            debit: d(0), credit: d(50), running: d(-50),
            sourceType: null, sourceId: null, sourceNumber: null, reversalOfId: null, total: 1,
          },
        ])
        .mockResolvedValueOnce([{ net: d(-50) }]),
    };
    const result = await new ReportsService(prisma as unknown as PrismaService).accountLedger('company', 'account', { from: '2026-10-01', to: '2026-10-18' });
    expect(result.opening).toBe('500.0000');
    expect(result.movements[0].runningBalance).toBe('450.0000');
    expect(result.movements[0].description).toBe('Bank charges');
    expect(result.closing).toBe('450.0000');
  });
});

describe('customer and supplier balance reports', () => {
  /// The database now adds the documents up, so the report is handed one row
  /// per party with the sums already made. These tests cover what the service
  /// still does: the arithmetic between those sums, the sign of an opening
  /// balance, and who is left in the report.
  const partyRow = (over: Record<string, unknown> = {}) => ({
    id: 'c1', code: 'C-1', nameEn: 'Alpha', nameAr: 'ألفا', phone: null,
    invoiced: '0', notes: '0', paid: '0', opening: '0', on_account: '0',
    ...over,
  });
  const serviceFor = (rows: unknown[]) =>
    new ReportsService({ $queryRaw: jest.fn().mockResolvedValue(rows) } as unknown as PrismaService);

  it('adds the opening balance to what a customer owes', async () => {
    const customers = await serviceFor([partyRow({ opening: '30000' })]).customerBalances('company', {});
    expect(customers.rows[0]).toMatchObject({ openingBalance: '30000.0000', balance: '30000.0000', netBalance: '30000.0000' });
  });

  it('shows what was invoiced, returned and collected as separate columns', async () => {
    const result = await serviceFor([partyRow({ invoiced: '456', notes: '57', paid: '200' })]).customerBalances('company', {});
    // 456 invoiced, 200 collected, 57 returned: the customer owes 199, not 313.
    expect(result.rows[0].invoiced).toBe('456.0000');
    expect(result.rows[0].notes).toBe('57.0000');
    expect(result.rows[0].paid).toBe('200.0000');
    expect(result.rows[0].balance).toBe('199.0000');
  });

  it('takes money paid on account off the customer balance, so it matches the ledger', async () => {
    const result = await serviceFor([partyRow({ invoiced: '1000', paid: '600', on_account: '200' })]).customerBalances('company', {});
    expect(result.rows[0].balance).toBe('400.0000');
    expect(result.rows[0].onAccount).toBe('200.0000');
    expect(result.rows[0].netBalance).toBe('200.0000');
  });

  it('keeps a customer who only has a credit in the report instead of dropping them', async () => {
    const result = await serviceFor([partyRow({ on_account: '150' })]).customerBalances('company', {});
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].balance).toBe('0.0000');
    expect(result.rows[0].netBalance).toBe('-150.0000');
  });

  it('keeps a party whose invoices are all paid, at zero, instead of dropping them from the list', async () => {
    // A shop that sells for cash has every customer at zero. Dropping them left
    // the balances report with an empty table on a company full of customers.
    const result = await serviceFor([partyRow({ invoiced: '100', paid: '100' })]).customerBalances('company', {});
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ balance: '0.0000', invoiced: '100.0000', paid: '100.0000' });
    expect(result.count).toBe(1);
    expect(result.totalBalance).toBe('0.0000');
  });

  it('drops a party with no document at all, and lists it when showZero asks', async () => {
    const hidden = await serviceFor([partyRow()]).customerBalances('company', {});
    expect(hidden.rows).toHaveLength(0);
    expect(hidden.count).toBe(0);
    const shown = await serviceFor([partyRow()]).customerBalances('company', { showZero: true });
    expect(shown.rows).toHaveLength(1);
    expect(shown.rows[0].balance).toBe('0.0000');
  });

  it('flips the sign of an opening balance on the supplier side', async () => {
    const result = await serviceFor([partyRow({ id: 's1', code: 'S-1', opening: '-50000' })]).supplierBalances('company', {});
    expect(result.rows[0]).toMatchObject({ openingBalance: '50000.0000', balance: '50000.0000' });
  });

  it('treats a payment made before the invoice as a supplier prepayment', async () => {
    const result = await serviceFor([partyRow({ id: 's1', invoiced: '960', paid: '960', on_account: '40' })]).supplierBalances('company', {});
    expect(result.rows[0].balance).toBe('0.0000');
    expect(result.rows[0].onAccount).toBe('40.0000');
    expect(result.rows[0].netBalance).toBe('-40.0000');
  });

  it('asks the database only for live posted documents and applies the branch', async () => {
    const service = serviceFor([]);
    await service.customerBalances('company', { branchId: 'branch-1' });
    await service.supplierBalances('company', { branchId: 'branch-1' });
    // The party query only: the service also reads the company row once per
    // report to learn the company's own calendar day.
    const calls = internals(service).prisma.$queryRaw.mock.calls.filter(
      ([query]) => !(query as Prisma.Sql).sql.includes('FROM companies'),
    );
    expect(calls).toHaveLength(2);
    for (const [query] of calls) {
      const sql = (query as Prisma.Sql).sql;
      expect(sql).toContain("status = 'POSTED'");
      expect(sql).toContain('"deletedAt" IS NULL');
      expect(sql).toContain('"invoiceDate" <= ?::date');
    }
    expect((calls[0][0] as Prisma.Sql).values).toContain('branch-1');
    expect((calls[1][0] as Prisma.Sql).values).toContain('branch-1');
  });
});

describe('a return against an earlier period gets its own line', () => {
  // A November sale returned in December is not December's trade. It stays in
  // the ledger figures, and the statement shows it on its own line so the
  // period's margin is read against the sales that period actually made.
  const serviceWith = (aggregate: { count: number; revenue: string; cost: string }) => {
    const prisma = {
      account: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn(async (statement: unknown) => {
        const sql = (statement as { sql?: string; strings?: string[] })?.sql
          ?? (statement as { strings?: string[] })?.strings?.join(' ') ?? '';
        return sql.includes('CREDIT_NOTE') ? [aggregate] : [];
      }),
    };
    return { prisma, service: new ReportsService(prisma as unknown as PrismaService) };
  };

  it('reads the returns of the period whose original invoice is older', async () => {
    const { prisma, service } = serviceWith({ count: 2, revenue: '2400.0000', cost: '1600.0000' });
    const result = await service.profitAndLoss('company', { from: '2026-12-01', to: '2026-12-08' });
    expect(result.priorPeriodReturns).toEqual({
      count: 2,
      revenue: '2400.0000',
      cost: '1600.0000',
      profit: '800.0000',
    });
    // The ledger still holds the return, so the statement shows the same profit
    // twice: as it stands, and without the earlier period's return.
    expect(result.totals.priorPeriodReturns).toBe('800.0000');
    expect(result.totals.periodNetProfit).toBe('800.0000');
    const statements = prisma.$queryRaw.mock.calls
      .map(([statement]) => (statement as { sql?: string; strings?: string[] }).sql
        ?? (statement as { strings?: string[] }).strings?.join(' ') ?? '')
      .join(' ');
    expect(statements).toContain('CREDIT_NOTE');
    expect(statements).toContain('o."invoiceDate" < ');
  });

  it('shows nothing to separate when the return belongs to the same period', async () => {
    const { service } = serviceWith({ count: 0, revenue: '0', cost: '0' });
    const result = await service.profitAndLoss('company', { from: '2026-12-01', to: '2026-12-31' });
    expect(result.priorPeriodReturns.count).toBe(0);
    expect(result.totals.priorPeriodReturns).toBe('0.0000');
    expect(result.totals.periodNetProfit).toBe(result.totals.netProfit);
  });
});

describe('a closed year keeps its real figures', () => {
  const d = (value: number) => new Prisma.Decimal(value);

  const serviceWith = () => {
    const prisma = {
      account: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    return {
      prisma,
      service: new ReportsService(prisma as unknown as PrismaService),
    };
  };

  const sqlText = (call: unknown[]): string => {
    const statement = call[0] as { strings?: string[]; sql?: string };
    return statement?.strings?.join(' ') ?? statement?.sql ?? '';
  };

  it('the trial balance leaves the closing entry out by default', async () => {
    const { prisma, service } = serviceWith();
    await service.trialBalance('company', { from: '2026-01-01', to: '2026-12-31' });
    const statements = prisma.$queryRaw.mock.calls.map(sqlText).join(' ');
    expect(statements).toContain('YEAR_END_CLOSE');
  });

  it('the profit and loss statement reads the same figures', async () => {
    const { prisma, service } = serviceWith();
    await service.profitAndLoss('company', { from: '2026-01-01', to: '2026-12-31' });
    const statements = prisma.$queryRaw.mock.calls.map(sqlText).join(' ');
    expect(statements).toContain('YEAR_END_CLOSE');
  });

  it('a caller can still ask for the closing movement', async () => {
    const { prisma, service } = serviceWith();
    await service.trialBalance(
      'company',
      { from: '2026-01-01', to: '2026-12-31' },
      { excludeYearEndClose: false },
    );
    const statements = prisma.$queryRaw.mock.calls.map(sqlText).join(' ');
    expect(statements).not.toContain('YEAR_END_CLOSE');
  });
});
