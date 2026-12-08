import { AccountType, Prisma } from '@prisma/client';

import { FinancialStatementsService } from './financial-statements.service';

/// The cost-center report's one non-negotiable promise: the centres plus the
/// bucket for everything nothing could claim add up to the company's own result
/// for the period, to the piaster.
///
/// A report that quietly drops the lines posted without a centre is the version
/// of this that looks right on every screen and is wrong in the total. So the
/// figures are asserted twice: once as the numbers the report publishes, and
/// once by adding the rows up here, in the test, and comparing the sum with the
/// ledger's own result.

const COMPANY = '11111111-1111-4111-8111-111111111111';
const CENTRE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-00000000000a';
const CENTRE_B = 'bbbbbbbb-bbbb-4bbb-8bbb-00000000000b';
const DELETED = 'dddddddd-dddd-4ddd-8ddd-00000000000d';

const D = (value: string | number) => new Prisma.Decimal(value);

type Row = {
  costCenterId: string | null;
  type: AccountType;
  isDebit: boolean;
  amount: Prisma.Decimal;
};

/// Rows as the report's own SQL returns them: one per journal line, or one per
/// allocation when a line was split between centres.
const ROWS: Row[] = [
  // Revenue carried by a centre, and a reversal of part of it.
  { costCenterId: CENTRE_A, type: AccountType.REVENUE, isDebit: false, amount: D(1000) },
  { costCenterId: CENTRE_A, type: AccountType.REVENUE, isDebit: true, amount: D(100) },
  // Expenses: one on a centre, one on a child centre, one reversed.
  { costCenterId: CENTRE_A, type: AccountType.EXPENSE, isDebit: true, amount: D(400) },
  { costCenterId: CENTRE_B, type: AccountType.EXPENSE, isDebit: true, amount: D(30) },
  { costCenterId: CENTRE_B, type: AccountType.EXPENSE, isDebit: false, amount: D(5) },
  // No centre named at all.
  { costCenterId: null, type: AccountType.EXPENSE, isDebit: true, amount: D(100) },
  // A centre that has since been deleted: still a real expense, no longer a
  // row the report can attribute.
  { costCenterId: DELETED, type: AccountType.EXPENSE, isDebit: true, amount: D(25) },
];

const CENTRES = [
  {
    id: CENTRE_A,
    code: '10',
    nameEn: 'Operations',
    nameAr: 'العمليات',
    type: 'OPERATING',
    parentId: null,
    isActive: true,
  },
  {
    id: CENTRE_B,
    code: '10-1',
    nameEn: 'Warehouse',
    nameAr: 'المخزن',
    type: 'OPERATING',
    parentId: CENTRE_A,
    isActive: true,
  },
];

function serviceWith(rows: Row[] = ROWS) {
  const prisma = {
    $queryRaw: async () => rows,
    costCenter: { findMany: async () => CENTRES },
  };
  return new FinancialStatementsService(prisma as never);
}

describe('cost-center report reconciliation', () => {
  it('adds every centre plus the unallocated bucket to the company result, to the piaster', async () => {
    const report = await serviceWith().costCenterReport(COMPANY, {
      from: '2026-11-01',
      to: '2026-11-30',
    });

    // The ledger's own figures: revenue 1000 - 100 = 900, expenses
    // 400 + 30 - 5 + 100 + 25 = 550, so the company earned 350.
    expect(report.reconciliation.ledgerRevenue).toBe('900.0000');
    expect(report.reconciliation.ledgerExpenses).toBe('550.0000');
    expect(report.reconciliation.ledgerResult).toBe('350.0000');
    expect(report.reconciliation.balanced).toBe(true);

    // The unattributed bucket holds the line with no centre and the line whose
    // centre was deleted: 100 + 25.
    expect(report.unallocated).toEqual({
      revenue: '0.0000',
      expenses: '125.0000',
      result: '-125.0000',
    });

    // The child's expense rolls into the parent's total, but the parent's OWN
    // figures - which is what the sum below must use - stay its own.
    const parent = report.items.find((item) => item.costCenterId === CENTRE_A);
    const child = report.items.find((item) => item.costCenterId === CENTRE_B);
    expect(parent).toMatchObject({ ownRevenue: '900.0000', ownExpenses: '400.0000', ownResult: '500.0000' });
    expect(parent?.revenue).toBe('900.0000');
    expect(parent?.expenses).toBe('425.0000');
    expect(child).toMatchObject({ ownRevenue: '0.0000', ownExpenses: '25.0000', ownResult: '-25.0000' });

    // The test's own arithmetic, not the report's: every centre's own result
    // plus the unallocated result, added with exact decimals.
    const sum = report.items
      .reduce((total, item) => total.plus(item.ownResult), D(0))
      .plus(report.unallocated.result);
    expect(sum.toFixed(4)).toBe(report.reconciliation.ledgerResult);
    expect(sum.toFixed(4)).toBe(report.reconciliation.attributedResult);
  });

  it('keeps the sum exact when a line is split between two centres', async () => {
    // One expense line of 100 split 60/40: the SQL returns one row per
    // allocation, and each contributes only its own amount - never the whole
    // line twice.
    const split: Row[] = [
      { costCenterId: CENTRE_A, type: AccountType.EXPENSE, isDebit: true, amount: D('60.0001') },
      { costCenterId: CENTRE_B, type: AccountType.EXPENSE, isDebit: true, amount: D('39.9999') },
      { costCenterId: CENTRE_A, type: AccountType.REVENUE, isDebit: false, amount: D('100.0000') },
    ];
    const report = await serviceWith(split).costCenterReport(COMPANY, {
      from: '2026-11-01',
      to: '2026-11-30',
    });

    expect(report.reconciliation.balanced).toBe(true);
    expect(report.reconciliation.ledgerResult).toBe('0.0000');
    const sum = report.items
      .reduce((total, item) => total.plus(item.ownResult), D(0))
      .plus(report.unallocated.result);
    expect(sum.toFixed(4)).toBe('0.0000');
  });
});
