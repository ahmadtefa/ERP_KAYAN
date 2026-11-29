import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AccountType, JournalStatus, PeriodStatus, Prisma } from '@prisma/client';

import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { AccountMapService } from './account-map.service';
import { PostingService } from './posting.service';

const MONEY_SCALE = 4;

/**
 * Closing a year.
 *
 * Closing is two things that a reader expects to be one:
 *
 *  1. the profit or loss of the year is moved out of the revenue and expense
 *     accounts into retained earnings, so the new year starts with revenue and
 *     expenses at zero while the balance sheet carries the result forward;
 *  2. the year is locked, so nothing can be posted into it again.
 *
 * The closing entry is a normal journal entry with its own number. It is not
 * an adjustment to any document, and it can be reversed like anything else if
 * a company closes a year too early - by an administrator, with a reason, and
 * with the reversal visible in the ledger.
 */
@Injectable()
export class YearEndCloseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly posting: PostingService,
    private readonly accounts: AccountMapService,
    private readonly audit: AuditService,
  ) {}

  /** What closing this period would do, without doing any of it. */
  async preview(companyId: string, periodId: string) {
    const period = await this.requirePeriod(companyId, periodId);
    const balances = this.mergeByAccount(await this.accountBalances(companyId, period.startDate, period.endDate));

    const revenue = balances.filter((row) => row.type === AccountType.REVENUE);
    const expenses = balances.filter((row) => row.type === AccountType.EXPENSE);
    const totalRevenue = revenue.reduce((sum, row) => sum.plus(row.balance), new Prisma.Decimal(0));
    const totalExpenses = expenses.reduce((sum, row) => sum.plus(row.balance), new Prisma.Decimal(0));
    const result = totalRevenue.minus(totalExpenses);

    return {
      period: this.periodResponse(period),
      revenue: revenue.map((row) => this.balanceResponse(row)),
      expenses: expenses.map((row) => this.balanceResponse(row)),
      totals: {
        revenue: totalRevenue.toFixed(MONEY_SCALE),
        expenses: totalExpenses.toFixed(MONEY_SCALE),
        result: result.toFixed(MONEY_SCALE),
        resultLabel: result.isNegative() ? 'loss' : 'profit',
      },
      blockers: await this.blockers(companyId, period),
      warnings: await this.warnings(companyId, period),
    };
  }

  /**
   * Closes the year: posts the closing entry and locks the period.
   *
   * Anything that is still only a draft inside the period blocks the close,
   * because a draft that can never be posted would leave figures that can
   * never be corrected inside a locked year.
   */
  async close(companyId: string, userId: string, periodId: string, reason?: string) {
    return this.prisma.$transaction(async (tx) => {
      // The journal/stock period triggers take this same row lock before
      // allowing a posting. Acquire it BEFORE reading balances/blockers:
      // whichever transaction wins is reflected in the close or refused.
      // This does not by itself serialize creation of every kind of draft.
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM fiscal_periods
         WHERE id = ${periodId}::uuid AND "companyId" = ${companyId}::uuid
         FOR UPDATE
      `);
      const period = await this.requirePeriod(companyId, periodId, tx);
      if (period.status === PeriodStatus.CLOSED) {
        throw new BadRequestException({ code: 'PERIOD_ALREADY_CLOSED', message: 'This period is already closed' });
      }
      // Legacy data can contain overlapping periods from earlier releases.
      // The DB posting trigger locks only one matching row, so an ambiguous
      // range is not safe to close until the overlaps are corrected.
      const overlap = await tx.fiscalPeriod.findFirst({
        where: { companyId, id: { not: period.id },
          startDate: { lte: period.endDate }, endDate: { gte: period.startDate } },
        select: { id: true },
      });
      if (overlap) {
        throw new BadRequestException({ code: 'PERIOD_OVERLAP', message: 'This fiscal period overlaps another period; correct the ranges before closing.' });
      }
      const blockers = await this.blockers(companyId, period, tx);
      if (blockers.length > 0) {
        throw new BadRequestException({
          code: 'YEAR_END_BLOCKED',
          message: 'The year cannot be closed yet',
          errors: { blockers },
        });
      }

      const balances = await this.accountBalances(companyId, period.startDate, period.endDate, tx);
      const revenue = balances.filter((row) => row.type === AccountType.REVENUE);
      const expenses = balances.filter((row) => row.type === AccountType.EXPENSE);
      const totalRevenue = revenue.reduce((sum, row) => sum.plus(row.balance), new Prisma.Decimal(0));
      const totalExpenses = expenses.reduce((sum, row) => sum.plus(row.balance), new Prisma.Decimal(0));
      const result = totalRevenue.minus(totalExpenses);

      // A group can have rows but a zero net balance. Never post empty lines.
      const hasBalances = [...revenue, ...expenses].some((row) => !row.balance.isZero());
      if (!hasBalances) {
        const closed = await tx.fiscalPeriod.update({
          where: { id: period.id },
          data: { status: PeriodStatus.CLOSED, closedAt: new Date(), closedBy: userId },
        });
        await this.audit.recordRequired({
          companyId, userId, action: 'fiscal_year.close_empty',
          entity: 'fiscal_periods', entityId: period.id,
          after: { code: period.code, reason: reason ?? null },
        }, tx);
        return {
          period: this.periodResponse(closed),
          closingEntry: null,
          totals: { revenue: '0.0000', expenses: '0.0000', result: '0.0000' },
          note: 'There was no revenue or expense in this period, so no closing entry was needed.',
        };
      }

      const branch = await tx.branch.findFirst({
        where: { companyId, deletedAt: null, isActive: true },
        orderBy: [{ kind: 'asc' }, { code: 'asc' }],
        select: { id: true },
      });
      if (!branch) {
        throw new BadRequestException({ code: 'YEAR_CLOSE_NO_BRANCH', message: 'This company has no active branch to post the closing entry to' });
      }
      // One closing entry per branch: each branch's own revenue and expense is closed inside that
      // branch, so a branch report after the close shows zero for the year, and no branch carries
      // the other branches' figures. Rows without a branch fall back to the default branch.
      const byBranch = new Map<string, typeof balances>();
      for (const row of balances) {
        const key = row.branchId ?? branch.id;
        byBranch.set(key, [...(byBranch.get(key) ?? []), row]);
      }
      const retainedAccountId = result.isZero() && ![...byBranch.values()].some((rows) => !this.branchResult(rows).isZero())
        ? null
        : (await this.accounts.resolve(tx, companyId, ['retainedEarnings'])).retainedEarnings;
      const journals: Array<Awaited<ReturnType<PostingService['post']>>> = [];
      for (const [branchId, rows] of [...byBranch.entries()].sort(([x], [y]) => (x < y ? -1 : 1))) {
        const branchRevenue = rows.filter((row) => row.type === AccountType.REVENUE);
        const branchExpenses = rows.filter((row) => row.type === AccountType.EXPENSE);
        const branchNet = this.branchResult(rows);
        const lines: Array<{
          accountId: string;
          debit?: Prisma.Decimal;
          credit?: Prisma.Decimal;
          description: string;
        }> = [];
        for (const row of branchRevenue) {
          if (row.balance.isZero()) continue;
          lines.push(row.balance.greaterThan(0)
            ? { accountId: row.accountId, debit: row.balance, description: 'Closing revenue' }
            : { accountId: row.accountId, credit: row.balance.negated(), description: 'Closing revenue' });
        }
        for (const row of branchExpenses) {
          if (row.balance.isZero()) continue;
          lines.push(row.balance.greaterThan(0)
            ? { accountId: row.accountId, credit: row.balance, description: 'Closing expense' }
            : { accountId: row.accountId, debit: row.balance.negated(), description: 'Closing expense' });
        }
        if (lines.length === 0) continue;
        if (!branchNet.isZero() && retainedAccountId) {
          lines.push(branchNet.greaterThan(0)
            ? { accountId: retainedAccountId, credit: branchNet, description: 'Result of the year transferred to retained earnings' }
            : { accountId: retainedAccountId, debit: branchNet.negated(), description: 'Loss of the year transferred to retained earnings' });
        }
        journals.push(await this.posting.post(tx, {
          companyId, branchId, userId,
          entryDate: period.endDate,
          description: `Closing entry for ${period.code}`,
          sourceType: 'YEAR_END_CLOSE', sourceId: period.id, sourceNumber: period.code,
          entryDescription: reason
            ? `Closing entry for ${period.code} — ${reason}`
            : `Closing entry for ${period.code}`,
          lines,
        }));
      }
      const journal = journals[0];
      const closed = await tx.fiscalPeriod.update({
        where: { id: period.id },
        data: { status: PeriodStatus.CLOSED, closedAt: new Date(), closedBy: userId },
      });
      await this.audit.recordRequired({
        companyId, userId, action: 'fiscal_year.close', entity: 'fiscal_periods',
        entityId: period.id,
        after: { code: period.code, closingEntry: journal.entryNumber, closingEntries: journals.map((j) => j.entryNumber),
          result: result.toFixed(MONEY_SCALE), reason: reason ?? null },
      }, tx);
      return {
        period: this.periodResponse(closed), closingEntry: journal, closingEntries: journals,
        totals: {
          revenue: totalRevenue.toFixed(MONEY_SCALE),
          expenses: totalExpenses.toFixed(MONEY_SCALE),
          result: result.toFixed(MONEY_SCALE),
          resultLabel: result.isNegative() ? 'loss' : 'profit',
        },
      };
    });
  }

  private branchResult(rows: Array<{ type: AccountType; balance: Prisma.Decimal }>): Prisma.Decimal {
    return rows.reduce(
      (sum, row) => (row.type === AccountType.REVENUE ? sum.plus(row.balance) : sum.minus(row.balance)),
      new Prisma.Decimal(0),
    );
  }

  /** The same account across branches becomes one row (the preview shows the company, not a branch). */
  private mergeByAccount<T extends { accountId: string; balance: Prisma.Decimal }>(rows: T[]): T[] {
    const merged = new Map<string, T>();
    for (const row of rows) {
      const seen = merged.get(row.accountId);
      merged.set(row.accountId, seen ? { ...seen, balance: seen.balance.plus(row.balance) } : { ...row });
    }
    return [...merged.values()];
  }

  private async requirePeriod(companyId: string, periodId: string, db: Prisma.TransactionClient | PrismaService = this.prisma) {
    const period = await db.fiscalPeriod.findFirst({ where: { id: periodId, companyId } });
    if (!period) throw new NotFoundException({ code: 'FISCAL_PERIOD_NOT_FOUND', message: 'Fiscal period not found' });
    return period;
  }

  /** Everything that would make closing this year a mistake. */
  private async blockers(
    companyId: string,
    period: { id: string; startDate: Date; endDate: Date },
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<string[]> {
    const blockers: string[] = [];

    const notPosted = await db.journalEntry.groupBy({
      by: ['status'],
      where: {
        companyId,
        status: { in: [JournalStatus.DRAFT, JournalStatus.PENDING_APPROVAL, JournalStatus.APPROVED] },
        entryDate: { gte: period.startDate, lte: period.endDate },
      },
      _count: { _all: true },
    });
    for (const row of notPosted) {
      blockers.push(`${row._count._all} journal entr(ies) with status ${row.status} fall inside this period`);
    }

    const draftInvoices = await db.salesInvoice.count({
      where: {
        companyId,
        deletedAt: null,
        status: { in: ['DRAFT'] },
        invoiceDate: { gte: period.startDate, lte: period.endDate },
      },
    });
    if (draftInvoices > 0) {
      blockers.push(`${draftInvoices} draft sales invoice(s) fall inside this period`);
    }

    const draftPurchases = await db.purchaseInvoice.count({
      where: {
        companyId,
        deletedAt: null,
        status: { in: ['DRAFT'] },
        invoiceDate: { gte: period.startDate, lte: period.endDate },
      },
    });
    if (draftPurchases > 0) {
      blockers.push(`${draftPurchases} draft purchase invoice(s) fall inside this period`);
    }

    const draftVouchers = await db.cashVoucher.count({
      where: {
        companyId,
        deletedAt: null,
        status: 'DRAFT',
        voucherDate: { gte: period.startDate, lte: period.endDate },
      },
    });
    if (draftVouchers > 0) {
      blockers.push(`${draftVouchers} draft cash voucher(s) fall inside this period`);
    }

    const draftTransfers = await db.cashTransfer.count({
      where: {
        companyId,
        deletedAt: null,
        status: 'DRAFT',
        transferDate: { gte: period.startDate, lte: period.endDate },
      },
    });
    if (draftTransfers > 0) {
      blockers.push(`${draftTransfers} draft cash transfer(s) fall inside this period`);
    }

    const draftStock = await db.stockDocument.count({
      where: {
        companyId,
        deletedAt: null,
        status: 'DRAFT',
        documentDate: { gte: period.startDate, lte: period.endDate },
      },
    });
    if (draftStock > 0) {
      blockers.push(`${draftStock} draft stock document(s) fall inside this period`);
    }

    const draftOpening = await db.openingBalance.count({
      where: {
        companyId,
        deletedAt: null,
        status: 'DRAFT',
        asOfDate: { gte: period.startDate, lte: period.endDate },
      },
    });
    if (draftOpening > 0) {
      blockers.push(`${draftOpening} draft opening balance(s) fall inside this period`);
    }

    return blockers;
  }

  /**
   * Things an accountant should look at before closing, which do not by
   * themselves make the close wrong: closing stays possible, informed.
   * Kept separate from blockers on purpose — a warning that blocks is a
   * blocker that lies about its name.
   */
  private async warnings(
    companyId: string,
    period: { id: string; startDate: Date; endDate: Date },
  ): Promise<string[]> {
    const warnings: string[] = [];

    // Cash-flow classification still undecided for accounts that moved
    // cash in this period: they will sit in "unclassified" on the
    // statement until the accountant decides. Worth knowing before the
    // year is locked, not worth blocking for.
    const cashAccounts = await this.prisma.cashAccount.findMany({
      where: { companyId, deletedAt: null },
      select: { accountId: true },
    });
    const cashIds = cashAccounts.map((row) => row.accountId);
    if (cashIds.length > 0) {
      const unclassified = await this.prisma.$queryRaw<
        Array<{ code: string; nameEn: string }>
      >(Prisma.sql`
        SELECT DISTINCT a.code, a."nameEn"
          FROM journal_entries e
          JOIN journal_lines cl
            ON cl."journalEntryId" = e.id
           AND cl."accountId" IN (${Prisma.join(cashIds.map((id) => Prisma.sql`${id}::uuid`))})
          JOIN journal_lines l
            ON l."journalEntryId" = e.id
           AND l."accountId" NOT IN (${Prisma.join(cashIds.map((id) => Prisma.sql`${id}::uuid`))})
          JOIN accounts a ON a.id = l."accountId"
         WHERE e."companyId" = ${companyId}::uuid
           AND e.status IN ('POSTED', 'REVERSED')
           AND e."entryDate" >= ${period.startDate}::date
           AND e."entryDate" <= ${period.endDate}::date
           AND a."cashFlowClass" IS NULL
         ORDER BY a.code
      `);
      if (unclassified.length > 0) {
        warnings.push(
          `${unclassified.length} account(s) with cash movements have no cash-flow classification ` +
            `(${unclassified.slice(0, 3).map((a) => a.code).join(', ')}${unclassified.length > 3 ? ', …' : ''}); ` +
            'they will appear as "unclassified" on the cash-flow statement',
        );
      }
    }

    // Assets still depreciating that were not charged in the final
    // month of the period: closing now understates the year's expense.
    const lastMonth = period.endDate.toISOString().slice(0, 7);
    const activeAssets = await this.prisma.fixedAsset.findMany({
      where: {
        companyId,
        deletedAt: null,
        status: 'ACTIVE',
        inServiceDate: { lte: period.endDate },
      },
      select: { id: true, code: true, cost: true, salvageValue: true },
    });
    if (activeAssets.length > 0) {
      const [chargedLastMonth, accumulatedRows] = await Promise.all([
        this.prisma.assetDepreciation.findMany({
          where: {
            companyId,
            periodKey: lastMonth,
            assetId: { in: activeAssets.map((a) => a.id) },
          },
          select: { assetId: true },
        }),
        this.prisma.assetDepreciation.groupBy({
          by: ['assetId'],
          where: { companyId, assetId: { in: activeAssets.map((a) => a.id) } },
          _sum: { amount: true },
        }),
      ]);
      const charged = new Set(chargedLastMonth.map((r) => r.assetId));
      const accumulatedBy = new Map(
        accumulatedRows.map((r) => [r.assetId, new Prisma.Decimal(r._sum.amount ?? 0)]),
      );
      const missing = activeAssets.filter(
        (asset) =>
          !charged.has(asset.id) &&
          (accumulatedBy.get(asset.id) ?? new Prisma.Decimal(0)).lessThan(
            asset.cost.minus(asset.salvageValue),
          ),
      );
      if (missing.length > 0) {
        warnings.push(
          `${missing.length} active asset(s) have no depreciation charge for ${lastMonth} ` +
            `(${missing.slice(0, 3).map((a) => a.code).join(', ')}${missing.length > 3 ? ', …' : ''}); ` +
            'run depreciation for the final month or close knowing the expense is understated',
        );
      }
    }

    return warnings;
  }

  /** Money in each revenue and expense account over the period, by account type. */
  private async accountBalances(companyId: string, from: Date, to: Date, db: Prisma.TransactionClient | PrismaService = this.prisma) {
    const rows = await db.$queryRaw<
      Array<{ accountId: string; branchId?: string; code: string; nameEn: string; nameAr: string; type: AccountType; balance: Prisma.Decimal }>
    >(Prisma.sql`
      SELECT a.id                                  AS "accountId",
             e."branchId"                          AS "branchId",
             a.code                                AS code,
             a."nameEn"                            AS "nameEn",
             a."nameAr"                            AS "nameAr",
             a.type                                AS type,
             COALESCE(SUM(l.debit - l.credit), 0)  AS balance
        FROM accounts a
        JOIN journal_lines l ON l."accountId" = a.id
        JOIN journal_entries e ON e.id = l."journalEntryId"
       WHERE a."companyId" = ${companyId}::uuid
         AND e."companyId" = ${companyId}::uuid
         AND a.type IN ('REVENUE', 'EXPENSE')
         AND e.status IN ('POSTED', 'REVERSED')
         AND e."entryDate" >= ${from}::date
         AND e."entryDate" <= ${to}::date
       GROUP BY a.id, e."branchId", a.code, a."nameEn", a."nameAr", a.type
       ORDER BY a.code ASC, e."branchId" ASC
    `);

    return rows.map((row) => ({
      accountId: row.accountId,
      branchId: row.branchId,
      code: row.code,
      nameEn: row.nameEn,
      nameAr: row.nameAr,
      type: row.type,
      // Revenue balances are naturally negative (credit) in a debit-minus-credit
      // ledger, so they are flipped here to read the way an accountant says them.
      balance:
        row.type === AccountType.REVENUE
          ? new Prisma.Decimal(row.balance).negated()
          : new Prisma.Decimal(row.balance),
    }));
  }

  private balanceResponse(row: {
    accountId: string;
    code: string;
    nameEn: string;
    nameAr: string;
    balance: Prisma.Decimal;
  }) {
    return {
      accountId: row.accountId,
      code: row.code,
      nameEn: row.nameEn,
      nameAr: row.nameAr,
      balance: row.balance.toFixed(MONEY_SCALE),
    };
  }

  private periodResponse(period: {
    id: string;
    code: string;
    nameEn: string;
    nameAr: string;
    startDate: Date;
    endDate: Date;
    status: PeriodStatus;
  }) {
    return {
      id: period.id,
      code: period.code,
      nameEn: period.nameEn,
      nameAr: period.nameAr,
      startDate: period.startDate.toISOString().slice(0, 10),
      endDate: period.endDate.toISOString().slice(0, 10),
      status: period.status.toLowerCase(),
      isClosed: period.status === PeriodStatus.CLOSED,
    };
  }
}
