import { AccountType, Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { resolveCostOfSalesAccounts } from './cost-of-sales';
import { ReportsService } from './reports.service';

/// The income statement, read off a chart of accounts rather than off names.
///
/// What is pinned here: which expense accounts become cost of sales, that the
/// gross profit is the revenue less exactly those, that the net profit is the
/// same figure the rest of the program reports for the period, and that a
/// return keeps its minus inside the revenue.

interface Account {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  type: AccountType;
  parentId: string | null;
  isPostable: boolean;
}

const account = (
  code: string,
  type: AccountType,
  parentId: string | null,
  nameAr: string,
  nameEn: string,
  isPostable = true,
): Account => ({ id: `id-${code}`, code, nameEn, nameAr, type, parentId, isPostable });

type Movement = { debit: number; credit: number };

/// A Prisma stand-in that answers the four statements the statement runs:
/// the company's code scheme, the opening balances, the period movement, and
/// the credit notes against earlier periods.
function prismaWith(
  accounts: Account[],
  movements: Record<string, Movement>,
  scheme: 'EIGHT_DIGIT' | 'LEGACY' = 'EIGHT_DIGIT',
) {
  const movement = accounts
    .filter((a) => a.isPostable)
    .map((a) => ({
      accountId: a.id,
      debit: new Prisma.Decimal(movements[a.code]?.debit ?? 0),
      credit: new Prisma.Decimal(movements[a.code]?.credit ?? 0),
    }));

  return {
    account: { findMany: jest.fn(async () => accounts) },
    $queryRaw: jest.fn(async (statement: unknown) => {
      const sql =
        (statement as { strings?: string[] })?.strings?.join(' ') ?? '';
      if (sql.includes('accountCodeScheme')) return [{ scheme }];
      if (sql.includes('CREDIT_NOTE')) return [];
      if (sql.includes('l.debit - l.credit')) return [];
      return movement;
    }),
  };
}

/// The eight digit starter chart, trimmed to the accounts this test needs:
/// a cost of sales section (0501) and an operating section (0502) under the
/// expenses heading.
function eightDigitChart(): Account[] {
  return [
    account('04', AccountType.REVENUE, null, 'الإيرادات', 'Revenue', false),
    account('0401', AccountType.REVENUE, 'id-04', 'إيرادات التشغيل', 'Operating revenue', false),
    account('040101', AccountType.REVENUE, 'id-0401', 'المبيعات', 'Sales', false),
    account('04010101', AccountType.REVENUE, 'id-040101', 'إيرادات المبيعات', 'Sales revenue'),
    account('04010102', AccountType.REVENUE, 'id-040101', 'مردودات المبيعات', 'Sales returns'),
    account('05', AccountType.EXPENSE, null, 'المصروفات', 'Expenses', false),
    account('0501', AccountType.EXPENSE, 'id-05', 'تكلفة المبيعات', 'Cost of sales', false),
    account('050101', AccountType.EXPENSE, 'id-0501', 'تكلفة البضاعة', 'Cost of goods', false),
    account('05010101', AccountType.EXPENSE, 'id-050101', 'تكلفة المبيعات', 'Cost of goods sold'),
    account('05010102', AccountType.EXPENSE, 'id-050101', 'فروق المخزون', 'Inventory differences'),
    account('0502', AccountType.EXPENSE, 'id-05', 'مصروفات التشغيل', 'Operating expenses', false),
    account('050201', AccountType.EXPENSE, 'id-0502', 'مصروفات عمومية', 'General expenses', false),
    account('05020101', AccountType.EXPENSE, 'id-050201', 'الرواتب والأجور', 'Salaries and wages'),
    account('05020102', AccountType.EXPENSE, 'id-050201', 'الإيجار', 'Rent'),
  ];
}

const trading: Record<string, Movement> = {
  '04010101': { debit: 0, credit: 100000 },
  '04010102': { debit: 2000, credit: 0 },
  '05010101': { debit: 60000, credit: 0 },
  '05010102': { debit: 500, credit: 0 },
  '05020101': { debit: 20000, credit: 0 },
  '05020102': { debit: 4000, credit: 0 },
};

const serviceWith = (prisma: ReturnType<typeof prismaWith>) =>
  new ReportsService(prisma as unknown as PrismaService);

describe('cost of sales is read from the chart of accounts', () => {
  it('takes the section the cost of goods account sits in', async () => {
    const prisma = prismaWith(eightDigitChart(), trading);
    const resolution = await resolveCostOfSalesAccounts(prisma as never, 'company');

    expect(resolution.basis).toBe('chart-group');
    expect(resolution.group?.code).toBe('0501');
    expect(resolution.codes).toEqual(['05010101', '05010102']);
  });

  it('follows an account moved into the section, with no code change', async () => {
    const chart = [
      ...eightDigitChart(),
      // Freight paid to deliver a sale: cost of sales, once it is filed there.
      account('05010103', AccountType.EXPENSE, 'id-050101', 'نقل المبيعات', 'Freight on sales'),
    ];
    const resolution = await resolveCostOfSalesAccounts(
      prismaWith(chart, trading) as never,
      'company',
    );
    expect(resolution.codes).toContain('05010103');
  });

  it('falls back to the posting account on a chart with no such section', async () => {
    const flat = [
      account('4', AccountType.REVENUE, null, 'الإيرادات', 'Revenue', false),
      account('4101', AccountType.REVENUE, 'id-4', 'إيرادات المبيعات', 'Sales revenue'),
      account('5', AccountType.EXPENSE, null, 'المصروفات', 'Expenses', false),
      account('5101', AccountType.EXPENSE, 'id-5', 'تكلفة المبيعات', 'Cost of goods sold'),
      account('5102', AccountType.EXPENSE, 'id-5', 'الرواتب والأجور', 'Salaries and wages'),
    ];
    const resolution = await resolveCostOfSalesAccounts(
      prismaWith(flat, {}, 'LEGACY') as never,
      'company',
    );
    expect(resolution.basis).toBe('mapped-accounts');
    expect(resolution.group).toBeNull();
    expect(resolution.codes).toEqual(['5101']);
  });

  it('says so when the chart has no cost of sales account at all', async () => {
    const chart = [
      account('5', AccountType.EXPENSE, null, 'المصروفات', 'Expenses', false),
      account('5102', AccountType.EXPENSE, 'id-5', 'الرواتب والأجور', 'Salaries and wages'),
    ];
    const resolution = await resolveCostOfSalesAccounts(
      prismaWith(chart, {}, 'LEGACY') as never,
      'company',
    );
    expect(resolution.basis).toBe('none');
    expect(resolution.codes).toEqual([]);
  });
});

describe('the income statement', () => {
  const statement = async () =>
    serviceWith(prismaWith(eightDigitChart(), trading)).profitAndLoss('company', {
      from: '2026-12-01',
      to: '2026-12-31',
    });

  it('shows a return as a deduction inside the revenue', async () => {
    const result = await statement();
    const returns = result.revenue.find((r) => r.code === '04010102');
    expect(returns?.amount).toBe('-2000.0000');
    expect(result.totals.revenue).toBe('98000.0000');
  });

  it('puts the cost of the sales, and only that, above the gross profit', async () => {
    const result = await statement();
    expect(result.costOfSales.map((r) => r.code)).toEqual(['05010101', '05010102']);
    expect(result.totals.costOfSales).toBe('60500.0000');
    expect(result.totals.grossProfit).toBe('37500.0000');
  });

  it('keeps the running expenses below the gross profit', async () => {
    const result = await statement();
    expect(result.operatingExpenses.map((r) => r.code)).toEqual(['05020101', '05020102']);
    expect(result.totals.operatingExpenses).toBe('24000.0000');
  });

  it('ends on the same net profit the rest of the program reports', async () => {
    const result = await statement();
    // Revenue less every expense, however it was classified: 98000 - 84500.
    expect(result.totals.expenses).toBe('84500.0000');
    expect(result.totals.netProfit).toBe('13500.0000');
    expect(result.totals.grossProfit).toBe(
      new Prisma.Decimal(result.totals.revenue)
        .minus(result.totals.costOfSales)
        .toFixed(4),
    );
    expect(result.totals.netProfit).toBe(
      new Prisma.Decimal(result.totals.grossProfit)
        .minus(result.totals.operatingExpenses)
        .toFixed(4),
    );
  });

  it('shows a period with no movement as zeros, not as blanks', async () => {
    const result = await serviceWith(
      prismaWith(eightDigitChart(), {}),
    ).profitAndLoss('company', { from: '2026-12-01', to: '2026-12-31' });
    expect(result.totals.revenue).toBe('0.0000');
    expect(result.totals.costOfSales).toBe('0.0000');
    expect(result.totals.grossProfit).toBe('0.0000');
    expect(result.totals.netProfit).toBe('0.0000');
  });

  it('tells the screen where the classification came from', async () => {
    const result = await statement();
    expect(result.classification.basis).toBe('chart-group');
    expect(result.classification.group?.nameAr).toBe('تكلفة المبيعات');
    expect(result.classification.codes).toEqual(['05010101', '05010102']);
  });
});
