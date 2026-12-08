import { Prisma, PrismaClient } from '@prisma/client';
import { createPgAdapter } from '../../common/prisma/prisma.service';
import { ReportsService } from '../reports/reports.service';
import { DashboardService } from './dashboard.service';

/**
 * The profit on the first screen, on a real database.
 *
 * The screen used to put a single "net result" next to total sales and total
 * purchases, which read as "sales minus purchases". These cases pin the
 * figures it now shows, in the order a reader checks them:
 *
 *  * a purchase raises stock and never lowers profit;
 *  * a credit note takes back both the revenue and the cost of what came back;
 *  * the tax is nobody's profit and stays out of every figure;
 *  * the year-end closing entry does not change a period's result;
 *  * a line sold with no cost is counted, and the profit says it is incomplete;
 *  * the dashboard's net profit equals the income statement for the same period.
 */
const run = process.env.KAYAN_DASHBOARD_PG === '1';
(run ? describe : describe.skip)('dashboard profit reads the ledger, not purchases', () => {
  const companyId = 'f4000000-0000-4000-8000-000000000001';
  const branchId = 'f4000000-0000-4000-8000-000000000002';
  const customerId = 'f4000000-0000-4000-8000-000000000003';
  const supplierId = 'f4000000-0000-4000-8000-000000000004';
  const itemA = 'f4000000-0000-4000-8000-000000000005';
  const itemB = 'f4000000-0000-4000-8000-000000000006';
  const from = '2026-03-01';
  const to = '2026-03-31';

  let prisma: PrismaClient;
  let dashboard: DashboardService;
  let reports: ReportsService;
  const account: Record<string, string> = {};

  beforeAll(async () => {
    if (process.env.NODE_ENV !== 'test' || new URL(process.env.DATABASE_URL ?? '').pathname !== '/erp_kayan_acceptance') {
      throw new Error('Isolated acceptance database required');
    }
    prisma = new PrismaClient({ adapter: createPgAdapter() });
    dashboard = new DashboardService(prisma as never);
    reports = new ReportsService(prisma as never);

    await prisma.company.create({
      data: { id: companyId, code: 'DPR', nameEn: 'DPR', nameAr: 'اختبار', isActive: false, deletedAt: new Date() },
    });
    await prisma.branch.create({ data: { id: branchId, companyId, code: 'DPR-1', nameEn: 'Main', nameAr: 'الرئيسي' } });
    await prisma.customer.create({ data: { id: customerId, companyId, code: 'C-1', nameEn: 'Customer', nameAr: 'عميل' } });
    await prisma.supplier.create({ data: { id: supplierId, companyId, code: 'S-1', nameEn: 'Supplier', nameAr: 'مورد' } });
    await prisma.item.create({ data: { id: itemA, companyId, code: 'A', nameEn: 'Item A', nameAr: 'صنف أ' } });
    await prisma.item.create({ data: { id: itemB, companyId, code: 'B', nameEn: 'Item B', nameAr: 'صنف ب' } });

    const accounts: Array<[string, string, string, 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE']> = [
      ['receivable', '1103', 'Accounts receivable', 'ASSET'],
      ['inventory', '1104', 'Inventory', 'ASSET'],
      ['vatReceivable', '1105', 'VAT receivable', 'ASSET'],
      ['payable', '2101', 'Accounts payable', 'LIABILITY'],
      ['vatPayable', '2103', 'VAT payable', 'LIABILITY'],
      ['retained', '3102', 'Retained earnings', 'EQUITY'],
      ['revenue', '4101', 'Sales revenue', 'REVENUE'],
      ['returns', '4102', 'Sales returns', 'REVENUE'],
      ['cogs', '5101', 'Cost of goods sold', 'EXPENSE'],
      ['salaries', '5102', 'Salaries', 'EXPENSE'],
    ];
    for (const [key, code, nameEn, type] of accounts) {
      const created = await prisma.account.create({
        data: { companyId, code, nameEn, nameAr: nameEn, type },
      });
      account[key] = created.id;
    }

    let entryNumber = 0;
    const post = async (
      lines: Array<{ account: string; debit?: string; credit?: string }>,
      sourceType?: string,
    ) => {
      entryNumber += 1;
      const totalDebit = lines.reduce((sum, line) => sum.plus(line.debit ?? 0), new Prisma.Decimal(0));
      const totalCredit = lines.reduce((sum, line) => sum.plus(line.credit ?? 0), new Prisma.Decimal(0));
      if (!totalDebit.equals(totalCredit)) throw new Error('synthetic entry does not balance');
      const entry = await prisma.journalEntry.create({
        data: {
          companyId,
          branchId,
          entryNumber: `DPR-J-${entryNumber}`,
          entryDate: new Date('2026-03-15'),
          status: 'POSTED',
          totalDebit,
          totalCredit,
          ...(sourceType ? { sourceType } : {}),
        },
      });
      await prisma.journalLine.createMany({
        data: lines.map((line, index) => ({
          journalEntryId: entry.id,
          lineNumber: index + 1,
          accountId: account[line.account],
          debit: new Prisma.Decimal(line.debit ?? 0),
          credit: new Prisma.Decimal(line.credit ?? 0),
        })),
      });
      return entry;
    };

    // The invoice the customer was billed for 1,000 + 140 tax, costing 700.
    await post([
      { account: 'receivable', debit: '1140' },
      { account: 'revenue', credit: '1000' },
      { account: 'vatPayable', credit: '140' },
    ]);
    await post([
      { account: 'cogs', debit: '700' },
      { account: 'inventory', credit: '700' },
    ]);
    // A second sale for 100 + 14, on an item whose cost nobody set.
    await post([
      { account: 'receivable', debit: '114' },
      { account: 'revenue', credit: '100' },
      { account: 'vatPayable', credit: '14' },
    ]);
    // One unit came back: 100 of revenue and 70 of cost reversed.
    await post([
      { account: 'returns', debit: '100' },
      { account: 'vatPayable', debit: '14' },
      { account: 'receivable', credit: '114' },
    ]);
    await post([
      { account: 'inventory', debit: '70' },
      { account: 'cogs', credit: '70' },
    ]);
    // Stock bought for 5,000: it belongs to inventory, never to the expenses.
    await post([
      { account: 'inventory', debit: '5000' },
      { account: 'vatReceivable', debit: '700' },
      { account: 'payable', credit: '5700' },
    ]);
    // A running expense, so gross and net profit are not the same number.
    await post([
      { account: 'salaries', debit: '200' },
      { account: 'payable', credit: '200' },
    ]);
    // The closing entry that empties the trading accounts into equity.
    await post([
      { account: 'revenue', debit: '900' },
      { account: 'retained', credit: '900' },
    ], 'YEAR_END_CLOSE');

    const invoice = async (
      invoiceNumber: string,
      documentType: 'INVOICE' | 'CREDIT_NOTE',
      subTotal: string,
      taxAmount: string,
      line: { itemId: string; quantity: string; unitPrice: string; lineTotal: string; unitCost: string; costTotal: string },
    ) => {
      const created = await prisma.salesInvoice.create({
        data: {
          companyId,
          branchId,
          invoiceNumber,
          invoiceDate: new Date('2026-03-15'),
          customerId,
          status: 'POSTED',
          documentType,
          subTotal: new Prisma.Decimal(subTotal),
          taxAmount: new Prisma.Decimal(taxAmount),
          totalAmount: new Prisma.Decimal(subTotal).plus(taxAmount),
        },
      });
      await prisma.salesInvoiceLine.create({
        data: {
          invoiceId: created.id,
          lineNumber: 1,
          itemId: line.itemId,
          description: 'synthetic',
          quantity: new Prisma.Decimal(line.quantity),
          unitPrice: new Prisma.Decimal(line.unitPrice),
          lineTotal: new Prisma.Decimal(line.lineTotal),
          unitCost: new Prisma.Decimal(line.unitCost),
          costTotal: new Prisma.Decimal(line.costTotal),
        },
      });
    };
    await invoice('DPR-S-1', 'INVOICE', '1000', '140', {
      itemId: itemA, quantity: '10', unitPrice: '100', lineTotal: '1000', unitCost: '70', costTotal: '700',
    });
    await invoice('DPR-S-2', 'INVOICE', '100', '14', {
      itemId: itemB, quantity: '2', unitPrice: '50', lineTotal: '100', unitCost: '0', costTotal: '0',
    });
    await invoice('DPR-CN-1', 'CREDIT_NOTE', '100', '14', {
      itemId: itemA, quantity: '1', unitPrice: '100', lineTotal: '100', unitCost: '70', costTotal: '70',
    });
    await prisma.purchaseInvoice.create({
      data: {
        companyId,
        branchId,
        invoiceNumber: 'DPR-P-1',
        invoiceDate: new Date('2026-03-15'),
        supplierId,
        status: 'POSTED',
        documentType: 'INVOICE',
        subTotal: new Prisma.Decimal(5000),
        taxAmount: new Prisma.Decimal(700),
        totalAmount: new Prisma.Decimal(5700),
      },
    });
  }, 60000);

  afterAll(async () => {
    if (!prisma) return;
    await prisma.journalEntry.deleteMany({ where: { companyId } });
    await prisma.salesInvoice.deleteMany({ where: { companyId } });
    await prisma.purchaseInvoice.deleteMany({ where: { companyId } });
    await prisma.item.deleteMany({ where: { companyId } });
    await prisma.account.deleteMany({ where: { companyId } });
    await prisma.customer.deleteMany({ where: { companyId } });
    await prisma.supplier.deleteMany({ where: { companyId } });
    await prisma.branch.deleteMany({ where: { companyId } });
    await prisma.company.deleteMany({ where: { id: companyId } });
    await prisma.$disconnect();
  });

  const summary = () =>
    dashboard.summary({ companyId, isSuperAdmin: true } as never, { from, to }) as Promise<Record<string, any>>;

  it('shows sales and purchases before tax, with the credit note taken back', async () => {
    const data = await summary();
    expect(data.sales.net).toBe('1000.0000');
    expect(data.sales.total).toBe('1254.0000');
    expect(data.sales.returns.net).toBe('100.0000');
    expect(data.purchases.net).toBe('5000.0000');
  });

  it('takes the cost of the goods sold, not the purchases, and leaves tax out', async () => {
    const data = await summary();
    expect(data.costOfSales).toBe('630.0000');
    expect(data.grossProfit).toBe('370.0000');
    expect(data.operatingExpenses).toBe('200.0000');
    expect(data.grossResult).toBe('170.0000');
  });

  it('ignores the year-end closing entry so the period keeps what it earned', async () => {
    const data = await summary();
    expect(data.revenue).toBe('1000.0000');
    expect(data.expenses).toBe('830.0000');
  });

  it('counts the lines sold with no cost instead of letting them pass', async () => {
    const data = await summary();
    expect(data.profitIncomplete).toBe(true);
    expect(data.zeroCostSales).toEqual({ lines: 1, items: 1 });
  });

  it('matches the income statement for the same period', async () => {
    const data = await summary();
    const statement = await reports.profitAndLoss(companyId, { from, to });
    expect(statement.totals.netProfit).toBe(data.grossResult);
    expect(statement.totals.revenue).toBe(data.revenue);
    expect(statement.totals.expenses).toBe(data.expenses);
  });

  it('carries the same result into the monthly series', async () => {
    const monthly = await dashboard.monthly({ companyId, isSuperAdmin: true } as never, { months: 12 });
    const march = (monthly.months as Array<Record<string, unknown>>).find((row) => row.month === '2026-03');
    expect(march?.result).toBe('170.0000');
  });
});
