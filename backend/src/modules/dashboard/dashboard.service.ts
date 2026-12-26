import { companyToday, dayInZone } from '../../common/time/company-today';
import { branchReadScope } from '../../common/auth/branch-read-scope';
import { Injectable } from '@nestjs/common';
import { CashVoucherKind, InvoiceStatus, Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { roleCodeSql } from '../accounting/account-map.service';
import { resolveCostOfSalesAccounts } from '../reports/cost-of-sales';
import {
  dashboardSectionsFor,
  filterDashboardMonthlyPayload,
  filterDashboardSummaryPayload,
} from './dashboard-permissions';

const MONEY_SCALE = 4;

/** Who is asking: company, branch scope and dashboard sections. */
export interface DashboardUser {
  companyId: string;
  branchId?: string | null;
  branchIds?: string[] | null;
  isSuperAdmin?: boolean;
  permissions?: string[] | null;
  roles?: string[] | null;
}

/**
 * The branches this caller may see figures for. `null` means company-wide.
 * A caller assigned to branches is confined to them even when they ask for
 * another branch by name: the requested branch is ignored, never honoured.
 */
function branchScopeOf(user: DashboardUser): string[] | null {
  // Same rule as every report: no assignment and no company-wide role sees nothing (fail closed).
  return branchReadScope(user);
}

/**
 * The effective branch filter: the requested branch when the caller may see
 * it, otherwise the caller's own scope. `null` means the whole company.
 */
export function effectiveBranches(
  user: DashboardUser,
  requestedBranchId?: string,
): string[] | null {
  const scope = branchScopeOf(user);
  if (scope === null) return requestedBranchId ? [requestedBranchId] : null;
  if (requestedBranchId && scope.includes(requestedBranchId)) {
    return [requestedBranchId];
  }
  return scope;
}

/**
 * The dashboard: the numbers a manager looks at first, all of them read from
 * the ledger and the documents.
 *
 * Two rules it follows:
 *
 *  * a period with no data shows a zero and says "no documents in this
 *    period" - it never fills the gap with sample figures;
 *  * every figure carries the filter that produced it, so the number on the
 *    screen can be reproduced in the report that explains it.
 */
@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  /// The company's own day, read from its row; the Cairo day in the code stays
  /// only as a fallback for when the row cannot be read.
  private async companyDay(companyId: string): Promise<string> {
    return companyToday(this.prisma as never, companyId).catch(() => dayInZone(null));
  }

  async summary(
    user: DashboardUser,
    query: { from?: string; to?: string; branchId?: string },
  ) {
    const companyId = user.companyId;
    const sections = dashboardSectionsFor(user);
    const branches = effectiveBranches(user, query.branchId);
    // No end date: the dashboard runs to the end of the company's own day.
    const to = query.to
      ? new Date(`${query.to.slice(0, 10)}T23:59:59.999Z`)
      : new Date(`${await this.companyDay(companyId)}T23:59:59.999Z`);
    const from = query.from
      ? new Date(`${query.from.slice(0, 10)}T00:00:00.000Z`)
      : new Date(Date.UTC(to.getUTCFullYear(), Math.floor(to.getUTCMonth() / 3) * 3, 1));

    const branchFilter = branches
      ? Prisma.sql`AND e."branchId" = ANY(${branches}::uuid[])`
      : Prisma.sql``;
    const branchFilterDoc = branches ? { branchId: { in: branches } } : {};
    // The same filter for the raw invoice queries below, which alias the table themselves.
    const branchFilterInvoice = branches
      ? Prisma.sql`AND i."branchId" = ANY(${branches}::uuid[])`
      : Prisma.sql``;

    const lengthMs = to.getTime() - from.getTime();
    const previousTo = new Date(from.getTime() - 1);
    const previousFrom = new Date(from.getTime() - lengthMs - 1);

    // ---------------------------------------------------------- trading
    // The year-end closing entry moves the trading accounts into retained
    // earnings. The income statement excludes it so a period keeps the result
    // it earned; the dashboard must read the same way or the two screens
    // disagree for every period a close touches.
    // The cost of the goods sold is the movement on the same accounts the
    // income statement groups as cost of sales - the classification lives in
    // one place, so the card and the statement cannot disagree about it.
    const costOfSalesAccounts = (await resolveCostOfSalesAccounts(
      this.prisma as never,
      companyId,
    )).codes;
    const costOfSalesFilter = costOfSalesAccounts.length
      ? Prisma.sql`a.code = ANY(${costOfSalesAccounts}::text[])`
      : Prisma.sql`a.code = ${roleCodeSql('costOfGoodsSold', companyId)}`;

    const q0 = Promise.resolve(this.prisma.$queryRaw<
      Array<{ revenue: Prisma.Decimal; expenses: Prisma.Decimal; costOfSales: Prisma.Decimal }>
    >(Prisma.sql`
      SELECT COALESCE(SUM(CASE WHEN a.type = 'REVENUE' THEN l.credit - l.debit ELSE 0 END), 0) AS revenue,
             COALESCE(SUM(CASE WHEN a.type = 'EXPENSE' THEN l.debit - l.credit ELSE 0 END), 0) AS expenses,
             COALESCE(SUM(CASE WHEN ${costOfSalesFilter}
                               THEN l.debit - l.credit ELSE 0 END), 0) AS "costOfSales"
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l."journalEntryId"
        JOIN accounts a ON a.id = l."accountId"
       WHERE e."companyId" = ${companyId}::uuid
         AND e.status IN ('POSTED', 'REVERSED')
         AND (e."sourceType" IS NULL OR e."sourceType" <> 'YEAR_END_CLOSE')
         AND e."entryDate" >= ${from}::date
         AND e."entryDate" <= ${to}::date
         ${branchFilter}
    `));

    // Sales and purchases are counted from the documents, which is what a
    // manager means by "how much did we sell?" - including what has not been
    // paid yet.
    const q1 = Promise.resolve(Promise.all([
      this.prisma.salesInvoice.aggregate({
        where: {
          companyId,
          deletedAt: null,
          status: InvoiceStatus.POSTED,
          documentType: 'INVOICE',
          invoiceDate: { gte: from, lte: to },
          ...branchFilterDoc,
        },
        _sum: { totalAmount: true, taxAmount: true },
        _count: { _all: true },
      }),
      this.prisma.purchaseInvoice.aggregate({
        where: {
          companyId,
          deletedAt: null,
          status: InvoiceStatus.POSTED,
          documentType: 'INVOICE',
          invoiceDate: { gte: from, lte: to },
          ...branchFilterDoc,
        },
        _sum: { totalAmount: true, taxAmount: true },
        _count: { _all: true },
      }),
      // The notes in the same period: a credit note takes revenue back off the
      // period, a debit note takes a purchase back. Both carry tax the same way.
      this.prisma.salesInvoice.aggregate({
        where: {
          companyId,
          deletedAt: null,
          status: InvoiceStatus.POSTED,
          documentType: 'CREDIT_NOTE',
          invoiceDate: { gte: from, lte: to },
          ...branchFilterDoc,
        },
        _sum: { totalAmount: true, taxAmount: true },
        _count: { _all: true },
      }),
      this.prisma.purchaseInvoice.aggregate({
        where: {
          companyId,
          deletedAt: null,
          status: InvoiceStatus.POSTED,
          documentType: 'DEBIT_NOTE',
          invoiceDate: { gte: from, lte: to },
          ...branchFilterDoc,
        },
        _sum: { totalAmount: true, taxAmount: true },
        _count: { _all: true },
      }),
    ]));

    // ---------------------------------------------------------- cash
    const q2 = Promise.resolve(this.prisma.$queryRaw<Array<{ net: Prisma.Decimal }>>(Prisma.sql`
      SELECT COALESCE(SUM(l.debit - l.credit), 0) AS net
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l."journalEntryId"
        JOIN cash_accounts ca ON ca."accountId" = l."accountId"
       WHERE e."companyId" = ${companyId}::uuid
         AND e.status IN ('POSTED', 'REVERSED')
         AND e."entryDate" <= ${to}::date
         AND ca."deletedAt" IS NULL
         ${branchFilter}
    `));

    // Receipts and payments in the period come from the vouchers themselves:
    // "how much money moved" is a cash question, not a ledger question.
    const q3 = Promise.resolve(Promise.all([
      this.prisma.cashVoucher.aggregate({
        where: {
          companyId,
          deletedAt: null,
          status: InvoiceStatus.POSTED,
          kind: CashVoucherKind.RECEIPT,
          voucherDate: { gte: from, lte: to },
          ...branchFilterDoc,
        },
        _sum: { amount: true },
        _count: { _all: true },
      }),
      this.prisma.cashVoucher.aggregate({
        where: {
          companyId,
          deletedAt: null,
          status: InvoiceStatus.POSTED,
          kind: CashVoucherKind.PAYMENT,
          voucherDate: { gte: from, lte: to },
          ...branchFilterDoc,
        },
        _sum: { amount: true },
        _count: { _all: true },
      }),
    ]));

    // Every cash box and bank account with what is in it, so the manager can
    // see where the money is, not only how much there is.
    const q4 = Promise.resolve(this.prisma.cashAccount.findMany({
      where: { companyId, deletedAt: null, isActive: true },
      orderBy: [{ kind: 'asc' }, { code: 'asc' }],
      select: { id: true, code: true, nameEn: true, nameAr: true, kind: true, accountId: true },
    }));
    const q5 = Promise.resolve(this.prisma.$queryRaw<
      Array<{ accountId: string; net: Prisma.Decimal }>
    >(Prisma.sql`
      SELECT l."accountId"::text AS "accountId",
             COALESCE(SUM(l.debit - l.credit), 0) AS net
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l."journalEntryId"
        JOIN cash_accounts ca ON ca."accountId" = l."accountId"
       WHERE e."companyId" = ${companyId}::uuid
         AND e.status IN ('POSTED', 'REVERSED')
         AND e."entryDate" <= ${to}::date
         AND ca."deletedAt" IS NULL
         ${branchFilter}
       GROUP BY l."accountId"
    `));

    // ------------------------------------------------- receivables/payables
    const q6 = Promise.resolve(Promise.all([
      this.openBalances(companyId, 'sales', to, branches),
      this.openBalances(companyId, 'purchases', to, branches),
    ]));

    // Unpaid invoices past their due date. This is the number that turns into
    // phone calls, so it counts documents, not ledger totals.
    const q7 = Promise.resolve(this.prisma.$queryRaw<
      Array<{ overdue: Prisma.Decimal; count: bigint }>
    >(Prisma.sql`
      SELECT COALESCE(SUM("totalAmount" - "paidAmount"), 0) AS overdue,
             COUNT(*) AS count
        FROM sales_invoices
       WHERE "companyId" = ${companyId}::uuid
         AND "deletedAt" IS NULL
         AND status = 'POSTED'
         AND "documentType" = 'INVOICE'
         AND "dueDate" IS NOT NULL
         AND "dueDate" < ${to}::date
         AND ("totalAmount" - "paidAmount") > 0
         ${branches ? Prisma.sql`AND "branchId" = ANY(${branches}::uuid[])` : Prisma.sql``}
    `));

    // Due but not yet late: what is still open without a crisis attached.
    const q8 = Promise.resolve(this.prisma.$queryRaw<
      Array<{ outstanding: Prisma.Decimal; count: bigint }>
    >(Prisma.sql`
      SELECT COALESCE(SUM("totalAmount" - "paidAmount"), 0) AS outstanding,
             COUNT(*) AS count
        FROM sales_invoices
       WHERE "companyId" = ${companyId}::uuid
         AND "deletedAt" IS NULL
         AND status = 'POSTED'
         AND "documentType" = 'INVOICE'
         AND ("totalAmount" - "paidAmount") > 0
         ${branches ? Prisma.sql`AND "branchId" = ANY(${branches}::uuid[])` : Prisma.sql``}
    `));

    // ---------------------------------------------------------- stock
    const q9 = Promise.resolve(this.prisma.$queryRaw<
      Array<{ value: Prisma.Decimal; items: bigint; negative: bigint }>
    >(Prisma.sql`
      SELECT COALESCE(SUM(value), 0) AS value,
             COUNT(DISTINCT "itemId") FILTER (WHERE quantity > 0) AS items,
             COUNT(*) FILTER (WHERE quantity < 0) AS negative
        FROM stock_balances
       WHERE "companyId" = ${companyId}::uuid
       ${branches ? Prisma.sql`AND "branchId" = ANY(${branches}::uuid[])` : Prisma.sql``}
    `));
    const q10 = Promise.resolve(this.prisma.$queryRaw<
      Array<{ revenue: Prisma.Decimal; expenses: Prisma.Decimal }>
    >(Prisma.sql`
      SELECT COALESCE(SUM(CASE WHEN a.type = 'REVENUE' THEN l.credit - l.debit ELSE 0 END), 0) AS revenue,
             COALESCE(SUM(CASE WHEN a.type = 'EXPENSE' THEN l.debit - l.credit ELSE 0 END), 0) AS expenses
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l."journalEntryId"
        JOIN accounts a ON a.id = l."accountId"
       WHERE e."companyId" = ${companyId}::uuid
         AND e.status IN ('POSTED', 'REVERSED')
         AND (e."sourceType" IS NULL OR e."sourceType" <> 'YEAR_END_CLOSE')
         AND e."entryDate" >= ${previousFrom}::date
         AND e."entryDate" <= ${previousTo}::date
         ${branchFilter}
    `));

    // ------------------------------------------------- who and what sells
    const q11 = Promise.resolve(this.prisma.$queryRaw<
      Array<{
        id: string;
        nameEn: string;
        nameAr: string;
        total: Prisma.Decimal;
        invoices: bigint;
      }>
    >(Prisma.sql`
      SELECT c.id::text AS id, c."nameEn", c."nameAr",
             COALESCE(SUM(si."totalAmount"), 0) AS total,
             COUNT(si.id) AS invoices
        FROM customers c
        JOIN sales_invoices si ON si."customerId" = c.id
       WHERE si."companyId" = ${companyId}::uuid
         AND si."deletedAt" IS NULL
         AND si.status = 'POSTED'
         AND si."documentType" = 'INVOICE'
         AND si."invoiceDate" >= ${from}::date
         AND si."invoiceDate" <= ${to}::date
         ${branches ? Prisma.sql`AND si."branchId" = ANY(${branches}::uuid[])` : Prisma.sql``}
       GROUP BY c.id, c."nameEn", c."nameAr"
       ORDER BY total DESC
       LIMIT 5
    `));

    const q12 = Promise.resolve(this.prisma.$queryRaw<
      Array<{
        id: string;
        nameEn: string;
        nameAr: string;
        quantity: Prisma.Decimal;
        total: Prisma.Decimal;
      }>
    >(Prisma.sql`
      SELECT i.id::text AS id, i."nameEn", i."nameAr",
             COALESCE(SUM(sl.quantity), 0) AS quantity,
             COALESCE(SUM(sl."lineTotal"), 0) AS total
        FROM items i
        JOIN sales_invoice_lines sl ON sl."itemId" = i.id
        JOIN sales_invoices si ON si.id = sl."invoiceId"
       WHERE si."companyId" = ${companyId}::uuid
         AND si."deletedAt" IS NULL
         AND si.status = 'POSTED'
         AND si."documentType" = 'INVOICE'
         AND si."invoiceDate" >= ${from}::date
         AND si."invoiceDate" <= ${to}::date
         ${branches ? Prisma.sql`AND si."branchId" = ANY(${branches}::uuid[])` : Prisma.sql``}
       GROUP BY i.id, i."nameEn", i."nameAr"
       ORDER BY total DESC
       LIMIT 5
    `));

    // ------------------------------------------------- latest activity
    const q13 = Promise.resolve(this.prisma.salesInvoice.findMany({
      where: { companyId, deletedAt: null, ...branchFilterDoc },
      orderBy: { invoiceDate: 'desc' },
      take: 5,
      select: {
        id: true,
        invoiceNumber: true,
        invoiceDate: true,
        totalAmount: true,
        status: true,
        documentType: true,
        customer: { select: { nameEn: true, nameAr: true } },
      },
    }));
    const q14 = Promise.resolve(this.prisma.purchaseInvoice.findMany({
      where: { companyId, deletedAt: null, ...branchFilterDoc },
      orderBy: { invoiceDate: 'desc' },
      take: 5,
      select: {
        id: true,
        invoiceNumber: true,
        invoiceDate: true,
        totalAmount: true,
        status: true,
        documentType: true,
        supplier: { select: { nameEn: true, nameAr: true } },
      },
    }));
    const q15 = Promise.resolve(this.prisma.cashVoucher.findMany({
      where: { companyId, deletedAt: null, ...branchFilterDoc },
      orderBy: { voucherDate: 'desc' },
      take: 5,
      select: {
        id: true,
        voucherNumber: true,
        voucherDate: true,
        amount: true,
        status: true,
        kind: true,
        customer: { select: { nameEn: true, nameAr: true } },
        supplier: { select: { nameEn: true, nameAr: true } },
      },
    }));

    // Lines sold with no cost recorded: the sale posted at full value and the
    // cost side posted zero, so the profit above is larger than the goods made.
    // Counted, never hidden, so the screen can say the figure is not complete.
    const q16 = Promise.resolve(this.prisma.$queryRaw<Array<{ lines: bigint; items: bigint }>>(Prisma.sql`
      SELECT COUNT(*) AS lines, COUNT(DISTINCT l."itemId") AS items
        FROM sales_invoice_lines l
        JOIN sales_invoices i ON i.id = l."invoiceId"
       WHERE i."companyId" = ${companyId}::uuid
         AND i."deletedAt" IS NULL
         AND i.status = 'POSTED'
         AND i."documentType" = 'INVOICE'
         AND i."invoiceDate" >= ${from}::date
         AND i."invoiceDate" <= ${to}::date
         AND l.quantity > 0
         AND l."costTotal" = 0
         ${branchFilterInvoice}
    `));

    // All the independent queries start together: this screen opens on every login, so it waits for the slowest one, not the sum of all of them.
    const [
      trading,
      [sales, purchases, salesNotes, purchaseNotes],
      zeroCostSales,
      cashRows,
      [receipts, payments],
      cashAccounts,
      cashBalances,
      [receivables, payables],
      overdueRows,
      outstandingRows,
      stockRows,
      previous,
      topCustomers,
      topItems,
      recentSales,
      recentPurchases,
      recentVouchers,
    ] = await Promise.all([q0, q1, q16, q2, q3, q4, q5, q6, q7, q8, q9, q10, q11, q12, q13, q14, q15]);
    const revenue = new Prisma.Decimal(trading[0]?.revenue ?? 0);
    const expenses = new Prisma.Decimal(trading[0]?.expenses ?? 0);
    // What the period sold for, before tax: the tax is collected for the state
    // and is nobody's profit. A credit note issued in the period takes its own
    // pre-tax value back off, the same way the ledger does.
    const netOfTax = (
      sum: { totalAmount?: Prisma.Decimal | null; taxAmount?: Prisma.Decimal | null } | null | undefined,
    ) => new Prisma.Decimal(sum?.totalAmount ?? 0).minus(sum?.taxAmount ?? 0);
    const salesNet = netOfTax(sales._sum).minus(netOfTax(salesNotes._sum));
    const purchasesNet = netOfTax(purchases._sum).minus(netOfTax(purchaseNotes._sum));
    // Cost of the goods actually sold, from the cost of sales account the
    // invoices post to - not the purchases of the period, which go to stock.
    const costOfSales = new Prisma.Decimal(trading[0]?.costOfSales ?? 0);
    const grossProfit = salesNet.minus(costOfSales);
    const cashPosition = new Prisma.Decimal(cashRows[0]?.net ?? 0);
    const balanceByAccount = new Map(
      cashBalances.map((row) => [row.accountId, new Prisma.Decimal(row.net)]),
    );
    const previousRevenue = new Prisma.Decimal(previous[0]?.revenue ?? 0);
    const previousExpenses = new Prisma.Decimal(previous[0]?.expenses ?? 0);
    const recentDocuments = [
      ...recentSales.map((row) => ({
        kind: 'SALES_INVOICE' as const,
        id: row.id,
        number: row.invoiceNumber,
        date: row.invoiceDate.toISOString().slice(0, 10),
        partyNameEn: row.customer.nameEn,
        partyNameAr: row.customer.nameAr,
        amount: row.totalAmount.toFixed(MONEY_SCALE),
        status: row.status,
        documentType: row.documentType,
      })),
      ...recentPurchases.map((row) => ({
        kind: 'PURCHASE_INVOICE' as const,
        id: row.id,
        number: row.invoiceNumber,
        date: row.invoiceDate.toISOString().slice(0, 10),
        partyNameEn: row.supplier.nameEn,
        partyNameAr: row.supplier.nameAr,
        amount: row.totalAmount.toFixed(MONEY_SCALE),
        status: row.status,
        documentType: row.documentType,
      })),
      ...recentVouchers.map((row) => ({
        kind: row.kind === CashVoucherKind.RECEIPT ? ('CASH_RECEIPT' as const) : ('CASH_PAYMENT' as const),
        id: row.id,
        number: row.voucherNumber,
        date: row.voucherDate.toISOString().slice(0, 10),
        partyNameEn: row.customer?.nameEn ?? row.supplier?.nameEn ?? '',
        partyNameAr: row.customer?.nameAr ?? row.supplier?.nameAr ?? '',
        amount: row.amount.toFixed(MONEY_SCALE),
        status: row.status,
        documentType: row.kind,
      })),
    ]
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
      .slice(0, 8);

    // Work waiting for someone: drafts to post, debts to chase, stock to reorder.
    const [draftSales, draftPurchases, draftVouchers, draftJournals] = await Promise.all([
      this.prisma.salesInvoice.count({
        where: { companyId, deletedAt: null, status: InvoiceStatus.DRAFT, ...branchFilterDoc },
      }),
      this.prisma.purchaseInvoice.count({
        where: { companyId, deletedAt: null, status: InvoiceStatus.DRAFT, ...branchFilterDoc },
      }),
      this.prisma.cashVoucher.count({
        where: { companyId, deletedAt: null, status: InvoiceStatus.DRAFT, ...branchFilterDoc },
      }),
      this.prisma.journalEntry.count({
        where: { companyId, status: 'DRAFT', ...branchFilterDoc },
      }),
    ]);

    // ------------------------------------------------- period comparison


    const documentsInPeriod =
      (sections.has('sales') ? sales._count?._all ?? 0 : 0) +
      (sections.has('purchases') ? purchases._count?._all ?? 0 : 0);

    // Only the sections this caller holds are sent. A section the caller
    // lacks is absent from the answer entirely — never a zero — so the
    // client cannot mistake "not allowed" for "nothing happened", and no
    // total, chart or derived figure can leak a number the caller may not
    // see. `allowedSections` names what was sent so the client renders
    // exactly that and nothing else.
    const allowedSections = [...sections].sort();
    const mayCountDocuments = sections.has('sales') || sections.has('purchases');
    const result: Record<string, unknown> = {
      from: from.toISOString().slice(0, 10),
      to: to.toISOString().slice(0, 10),
      branchId: branches && branches.length === 1 ? branches[0] : null,
      allowedSections,
    };
    if (mayCountDocuments) {
      // Stated explicitly so the screen can say "there is nothing here yet"
      // instead of showing zeroes that look like a bad month.
      result.hasData = documentsInPeriod > 0;
      result.documentsInPeriod = documentsInPeriod;
    }
    if (sections.has('sales')) {
      result.sales = {
        total: (sales._sum.totalAmount ?? new Prisma.Decimal(0)).toFixed(MONEY_SCALE),
        net: salesNet.toFixed(MONEY_SCALE),
        tax: (sales._sum.taxAmount ?? new Prisma.Decimal(0)).toFixed(MONEY_SCALE),
        invoices: sales._count?._all ?? 0,
        returns: {
          total: (salesNotes._sum.totalAmount ?? new Prisma.Decimal(0)).toFixed(MONEY_SCALE),
          net: netOfTax(salesNotes._sum).toFixed(MONEY_SCALE),
          count: salesNotes._count?._all ?? 0,
        },
      };
    }
    if (sections.has('purchases')) {
      result.purchases = {
        total: (purchases._sum.totalAmount ?? new Prisma.Decimal(0)).toFixed(MONEY_SCALE),
        net: purchasesNet.toFixed(MONEY_SCALE),
        tax: (purchases._sum.taxAmount ?? new Prisma.Decimal(0)).toFixed(MONEY_SCALE),
        invoices: purchases._count?._all ?? 0,
        notes: {
          total: (purchaseNotes._sum.totalAmount ?? new Prisma.Decimal(0)).toFixed(MONEY_SCALE),
          count: purchaseNotes._count?._all ?? 0,
        },
      };
    }
    if (sections.has('revenue')) {
      result.revenue = revenue.toFixed(MONEY_SCALE);
      result.expenses = expenses.toFixed(MONEY_SCALE);
    }
    if (sections.has('profit')) {
      // Gross profit is the trading result: what was sold, before tax, less the
      // cost of exactly those goods. Net profit is that minus the operating
      // expenses. Both come from the same ledger the income statement reads.
      result.costOfSales = costOfSales.toFixed(MONEY_SCALE);
      result.grossProfit = grossProfit.toFixed(MONEY_SCALE);
      result.operatingExpenses = expenses.minus(costOfSales).toFixed(MONEY_SCALE);
      result.grossResult = revenue.minus(expenses).toFixed(MONEY_SCALE);
      // A sale whose cost never reached the books inflates the profit above.
      // The figure is still shown; the screen says it is not complete.
      const zeroCostLines = Number(zeroCostSales[0]?.lines ?? 0);
      result.profitIncomplete = zeroCostLines > 0;
      result.zeroCostSales = {
        lines: zeroCostLines,
        items: Number(zeroCostSales[0]?.items ?? 0),
      };
    }
    if (sections.has('movements')) {
      result.receipts = {
        total: (receipts._sum.amount ?? new Prisma.Decimal(0)).toFixed(MONEY_SCALE),
        vouchers: receipts._count?._all ?? 0,
      };
      result.payments = {
        total: (payments._sum.amount ?? new Prisma.Decimal(0)).toFixed(MONEY_SCALE),
        vouchers: payments._count?._all ?? 0,
      };
    }
    if (sections.has('cash')) {
      result.cashPosition = cashPosition.toFixed(MONEY_SCALE);
      result.cashAccounts = cashAccounts.map((account) => ({
        id: account.id,
        code: account.code,
        nameEn: account.nameEn,
        nameAr: account.nameAr,
        kind: account.kind,
        balance: (balanceByAccount.get(account.accountId) ?? new Prisma.Decimal(0)).toFixed(
          MONEY_SCALE,
        ),
      }));
    }
    if (sections.has('receivables')) {
      result.receivables = receivables.total;
      result.overdue = {
        // Money paid on account is not tied to a document, so the document totals can exceed the
        // balance the customer actually owes: never show more overdue than the receivable itself.
        total: Prisma.Decimal.min(
          new Prisma.Decimal(overdueRows[0]?.overdue ?? 0),
          Prisma.Decimal.max(new Prisma.Decimal(receivables.total), 0),
        ).toFixed(MONEY_SCALE),
        invoices: Number(overdueRows[0]?.count ?? 0),
      };
      result.outstanding = {
        total: Prisma.Decimal.min(
          new Prisma.Decimal(outstandingRows[0]?.outstanding ?? 0),
          Prisma.Decimal.max(new Prisma.Decimal(receivables.total), 0),
        ).toFixed(MONEY_SCALE),
        invoices: Number(outstandingRows[0]?.count ?? 0),
      };
    }
    if (sections.has('payables')) {
      result.payables = payables.total;
    }
    if (sections.has('stock')) {
      result.stock = {
        value: new Prisma.Decimal(stockRows[0]?.value ?? 0).toFixed(MONEY_SCALE),
        itemsInStock: Number(stockRows[0]?.items ?? 0),
        negativeBalances: Number(stockRows[0]?.negative ?? 0),
      };
    }
    if (sections.has('top')) {
      result.topCustomers = topCustomers.map((row) => ({
        id: row.id,
        nameEn: row.nameEn,
        nameAr: row.nameAr,
        total: row.total.toFixed(MONEY_SCALE),
        invoices: Number(row.invoices),
      }));
      result.topItems = topItems.map((row) => ({
        id: row.id,
        nameEn: row.nameEn,
        nameAr: row.nameAr,
        quantity: row.quantity.toFixed(MONEY_SCALE),
        total: row.total.toFixed(MONEY_SCALE),
      }));
    }
    if (sections.has('recent')) {
      result.recentDocuments = recentDocuments;
    }
    if (sections.has('charts') || sections.has('profit') || sections.has('revenue')) {
      const previousPeriod: Record<string, string | null> = {
        from: previousFrom.toISOString().slice(0, 10),
        to: previousTo.toISOString().slice(0, 10),
      };
      if (sections.has('revenue')) {
        previousPeriod.revenue = previousRevenue.toFixed(MONEY_SCALE);
        previousPeriod.expenses = previousExpenses.toFixed(MONEY_SCALE);
        previousPeriod.revenueChange = previousRevenue.isZero()
          ? null
          : revenue.minus(previousRevenue).div(previousRevenue).times(100).toFixed(2);
      }
      if (sections.has('profit')) {
        previousPeriod.result = previousRevenue.minus(previousExpenses).toFixed(MONEY_SCALE);
      }
      result.previousPeriod = previousPeriod;
    }
    const drillDown: Record<string, string> = {};
    const periodFrom = from.toISOString().slice(0, 10);
    const periodTo = to.toISOString().slice(0, 10);
    if (sections.has('revenue') || sections.has('profit')) {
      drillDown.trialBalance = `/reports/trial-balance?from=${periodFrom}&to=${periodTo}`;
      drillDown.profitAndLoss = `/reports/profit-and-loss?from=${periodFrom}&to=${periodTo}`;
      drillDown.balanceSheet = `/reports/balance-sheet?asOf=${periodTo}`;
      drillDown.cashFlow = `/reports/cash-flow?from=${periodFrom}&to=${periodTo}`;
    }
    if (sections.has('receivables')) {
      drillDown.receivablesAging = `/reports/receivables-aging?asOf=${periodTo}`;
    }
    if (sections.has('payables')) {
      drillDown.payablesAging = `/reports/payables-aging?asOf=${periodTo}`;
    }
    if (sections.has('cash')) drillDown.cashAccounts = '/cash/accounts/balances';
    if (sections.has('stock')) drillDown.stockValuation = '/inventory/reports/valuation';
    if (Object.keys(drillDown).length > 0) result.drillDown = drillDown;
    return filterDashboardSummaryPayload(result, sections);
  }

  /**
   * Month-by-month comparison for the dashboard charts: the last `months`
   * calendar months of sales, purchases, money in, money out, and the ledger
   * result. A month with no documents is a zero, not a gap.
   */
  async monthly(
    user: DashboardUser,
    query: { months?: number; branchId?: string },
  ) {
    const sections = dashboardSectionsFor(user);
    const chartVisible = sections.has('charts');
    if (!chartVisible) return { months: [], allowedSections: [...sections].sort() };
    const companyId = user.companyId;
    const branches = effectiveBranches(user, query.branchId);
    const months = Math.min(Math.max(query.months ?? 12, 3), 24);
    // The company's calendar month, not the UTC month.
    const now = new Date(`${await this.companyDay(companyId)}T12:00:00.000Z`);
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1), 1));
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));

    const branchFilter = branches
      ? Prisma.sql`AND e."branchId" = ANY(${branches}::uuid[])`
      : Prisma.sql``;
    const branchFilterDoc = branches
      ? Prisma.sql`AND si."branchId" = ANY(${branches}::uuid[])`
      : Prisma.sql``;
    const branchFilterPurchase = branches
      ? Prisma.sql`AND pi."branchId" = ANY(${branches}::uuid[])`
      : Prisma.sql``;
    const branchFilterVoucher = branches
      ? Prisma.sql`AND cv."branchId" = ANY(${branches}::uuid[])`
      : Prisma.sql``;

    const [salesRows, purchaseRows, voucherRows, ledgerRows] = await Promise.all([
      this.prisma.$queryRaw<Array<{ month: string; total: Prisma.Decimal; count: bigint }>>(
        Prisma.sql`
          SELECT to_char(si."invoiceDate", 'YYYY-MM') AS month,
                 COALESCE(SUM(si."totalAmount"), 0) AS total,
                 COUNT(*) AS count
            FROM sales_invoices si
           WHERE si."companyId" = ${companyId}::uuid
             AND si."deletedAt" IS NULL
             AND si.status = 'POSTED'
             AND si."documentType" = 'INVOICE'
             AND si."invoiceDate" >= ${start}::date
             AND si."invoiceDate" < ${end}::date
             ${branchFilterDoc}
           GROUP BY 1
        `,
      ),
      this.prisma.$queryRaw<Array<{ month: string; total: Prisma.Decimal; count: bigint }>>(
        Prisma.sql`
          SELECT to_char(pi."invoiceDate", 'YYYY-MM') AS month,
                 COALESCE(SUM(pi."totalAmount"), 0) AS total,
                 COUNT(*) AS count
            FROM purchase_invoices pi
           WHERE pi."companyId" = ${companyId}::uuid
             AND pi."deletedAt" IS NULL
             AND pi.status = 'POSTED'
             AND pi."documentType" = 'INVOICE'
             AND pi."invoiceDate" >= ${start}::date
             AND pi."invoiceDate" < ${end}::date
             ${branchFilterPurchase}
           GROUP BY 1
        `,
      ),
      this.prisma.$queryRaw<
        Array<{ month: string; receipts: Prisma.Decimal; payments: Prisma.Decimal }>
      >(Prisma.sql`
          SELECT to_char(cv."voucherDate", 'YYYY-MM') AS month,
                 COALESCE(SUM(cv.amount) FILTER (WHERE cv.kind = 'RECEIPT'), 0) AS receipts,
                 COALESCE(SUM(cv.amount) FILTER (WHERE cv.kind = 'PAYMENT'), 0) AS payments
            FROM cash_vouchers cv
           WHERE cv."companyId" = ${companyId}::uuid
             AND cv."deletedAt" IS NULL
             AND cv.status = 'POSTED'
             AND cv."voucherDate" >= ${start}::date
             AND cv."voucherDate" < ${end}::date
             ${branchFilterVoucher}
           GROUP BY 1
        `,
      ),
      this.prisma.$queryRaw<
        Array<{ month: string; revenue: Prisma.Decimal; expenses: Prisma.Decimal }>
      >(Prisma.sql`
          SELECT to_char(e."entryDate", 'YYYY-MM') AS month,
                 COALESCE(SUM(CASE WHEN a.type = 'REVENUE' THEN l.credit - l.debit ELSE 0 END), 0) AS revenue,
                 COALESCE(SUM(CASE WHEN a.type = 'EXPENSE' THEN l.debit - l.credit ELSE 0 END), 0) AS expenses
            FROM journal_lines l
            JOIN journal_entries e ON e.id = l."journalEntryId"
            JOIN accounts a ON a.id = l."accountId"
           WHERE e."companyId" = ${companyId}::uuid
             AND e.status IN ('POSTED', 'REVERSED')
             AND (e."sourceType" IS NULL OR e."sourceType" <> 'YEAR_END_CLOSE')
             AND e."entryDate" >= ${start}::date
             AND e."entryDate" < ${end}::date
             ${branchFilter}
           GROUP BY 1
        `,
      ),
    ]);

    const key = (year: number, month: number) =>
      `${year}-${String(month + 1).padStart(2, '0')}`;
    const byMonth = new Map<
      string,
      {
        sales: Prisma.Decimal;
        salesCount: number;
        purchases: Prisma.Decimal;
        purchasesCount: number;
        receipts: Prisma.Decimal;
        payments: Prisma.Decimal;
        revenue: Prisma.Decimal;
        expenses: Prisma.Decimal;
      }
    >();
    for (let index = 0; index < months; index += 1) {
      const date = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + index, 1));
      byMonth.set(key(date.getUTCFullYear(), date.getUTCMonth()), {
        sales: new Prisma.Decimal(0),
        salesCount: 0,
        purchases: new Prisma.Decimal(0),
        purchasesCount: 0,
        receipts: new Prisma.Decimal(0),
        payments: new Prisma.Decimal(0),
        revenue: new Prisma.Decimal(0),
        expenses: new Prisma.Decimal(0),
      });
    }
    for (const row of salesRows) {
      const slot = byMonth.get(row.month);
      if (slot) {
        slot.sales = new Prisma.Decimal(row.total);
        slot.salesCount = Number(row.count);
      }
    }
    for (const row of purchaseRows) {
      const slot = byMonth.get(row.month);
      if (slot) {
        slot.purchases = new Prisma.Decimal(row.total);
        slot.purchasesCount = Number(row.count);
      }
    }
    for (const row of voucherRows) {
      const slot = byMonth.get(row.month);
      if (slot) {
        slot.receipts = new Prisma.Decimal(row.receipts);
        slot.payments = new Prisma.Decimal(row.payments);
      }
    }
    for (const row of ledgerRows) {
      const slot = byMonth.get(row.month);
      if (slot) {
        slot.revenue = new Prisma.Decimal(row.revenue);
        slot.expenses = new Prisma.Decimal(row.expenses);
      }
    }

    const monthlyPayload = {
      from: start.toISOString().slice(0, 10),
      months: [...byMonth.entries()].map(([month, slot]) => {
        const row: Record<string, string | number> = { month };
        if (sections.has('sales')) {
          row.sales = slot.sales.toFixed(MONEY_SCALE);
          row.salesCount = slot.salesCount;
        }
        if (sections.has('purchases')) {
          row.purchases = slot.purchases.toFixed(MONEY_SCALE);
          row.purchasesCount = slot.purchasesCount;
        }
        if (sections.has('movements')) {
          row.receipts = slot.receipts.toFixed(MONEY_SCALE);
          row.payments = slot.payments.toFixed(MONEY_SCALE);
        }
        if (sections.has('revenue')) {
          row.revenue = slot.revenue.toFixed(MONEY_SCALE);
          row.expenses = slot.expenses.toFixed(MONEY_SCALE);
        }
        if (sections.has('profit')) {
          row.result = slot.revenue.minus(slot.expenses).toFixed(MONEY_SCALE);
        }
        return row;
      }),
    };
    return filterDashboardMonthlyPayload(monthlyPayload, sections);
  }

  /// What is still owed on posted invoices, from the documents.
  private async openBalances(
    companyId: string,
    side: 'sales' | 'purchases',
    asOf: Date,
    branches: string[] | null,
  ) {
    // One aggregate in the database. The earlier version loaded every posted
    // invoice row into the API process to add them up, which made this the most
    // expensive part of the dashboard as the number of invoices grew. Same
    // filters, same exact decimal arithmetic.
    const table = side === 'sales' ? Prisma.sql`sales_invoices` : Prisma.sql`purchase_invoices`;
    const branchSql = branches ? Prisma.sql`AND "branchId" = ANY(${branches}::uuid[])` : Prisma.sql``;
    const customerSide = side === 'sales';
    // The document that takes money off what is owed: a credit note we issue, a debit note we receive back.
    const returnType = customerSide ? 'CREDIT_NOTE' : 'DEBIT_NOTE';
    const partyColumn = customerSide ? Prisma.sql`"customerId"` : Prisma.sql`"supplierId"`;
    const receiptKind = customerSide ? 'RECEIPT' : 'PAYMENT';
    const refundKind = customerSide ? 'PAYMENT' : 'RECEIPT';
    const voucherBranchSql = branches ? Prisma.sql`AND v."branchId" = ANY(${branches}::uuid[])` : Prisma.sql``;
    // Same arithmetic as the customer / supplier balances report, so the card and the report agree:
    // an invoice or debit note adds what is left to pay, a credit note takes it off, money paid on account that no
    // invoice claimed is a credit, and opening balances are part of what is owed.
    const rows = await this.prisma.$queryRaw<
      Array<{ docs: Prisma.Decimal; invoices: bigint; on_account: Prisma.Decimal; opening: Prisma.Decimal }>
    >(Prisma.sql`
      SELECT
        (SELECT COALESCE(SUM(CASE WHEN "documentType" = ${returnType}::"InvoiceDocumentType" THEN -("totalAmount" - "paidAmount")
                                  ELSE "totalAmount" - "paidAmount" END), 0)
           FROM ${table}
          WHERE "companyId" = ${companyId}::uuid AND "deletedAt" IS NULL AND status = 'POSTED'
            AND "invoiceDate" <= ${asOf}::date ${branchSql}) AS docs,
        (SELECT COUNT(*) FILTER (WHERE "totalAmount" <> "paidAmount")
           FROM ${table}
          WHERE "companyId" = ${companyId}::uuid AND "deletedAt" IS NULL AND status = 'POSTED'
            AND "invoiceDate" <= ${asOf}::date ${branchSql}) AS invoices,
        (SELECT COALESCE(SUM(CASE WHEN x.kind = ${receiptKind}::"CashVoucherKind" THEN x.loose ELSE -x.loose END), 0)
           FROM (SELECT v.kind,
                        GREATEST(v.amount - COALESCE((SELECT SUM(a.amount) FROM cash_voucher_allocations a WHERE a."voucherId" = v.id), 0), 0) AS loose
                   FROM cash_vouchers v
                  WHERE v."companyId" = ${companyId}::uuid AND v."deletedAt" IS NULL AND v.status = 'POSTED'
                    AND v."voucherDate" <= ${asOf}::date
                    AND v.${partyColumn} IS NOT NULL
                    AND v.kind IN (${receiptKind}::"CashVoucherKind", ${refundKind}::"CashVoucherKind")
                    ${voucherBranchSql}) x) AS on_account,
        (SELECT COALESCE(SUM(CASE WHEN j."reversalOfId" IS NULL THEN line.debit - line.credit ELSE line.credit - line.debit END), 0)
           FROM opening_balance_lines line
           JOIN opening_balances d ON d.id = line."openingBalanceId"
           JOIN journal_entries j ON j."companyId" = d."companyId"
            AND (j.id = d."journalEntryId" OR j."reversalOfId" = d."journalEntryId")
          WHERE d."companyId" = ${companyId}::uuid AND d."deletedAt" IS NULL AND d.status IN ('POSTED', 'REVERSED')
            AND j."entryDate" <= ${asOf}::date
            AND line.${partyColumn} IS NOT NULL
            ${branches ? Prisma.sql`AND d."branchId" = ANY(${branches}::uuid[])` : Prisma.sql``}) AS opening
    `);
    const row = rows[0];
    const opening = new Prisma.Decimal(row?.opening ?? 0);
    const total = new Prisma.Decimal(row?.docs ?? 0)
      .plus(customerSide ? opening : opening.negated())
      .minus(new Prisma.Decimal(row?.on_account ?? 0));
    return {
      total: total.toFixed(MONEY_SCALE),
      invoices: Number(row?.invoices ?? 0),
    };
  }
}
