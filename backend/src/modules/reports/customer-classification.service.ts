import { Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { CompanySettingsService } from '../../common/settings/company-settings.module';
import { companyTodayDate } from '../../common/time/company-today';
import { ReportsService } from './reports.service';

const MONEY_SCALE = 2;

export type CustomerClass = 'REGULAR' | 'OVERDUE' | 'DORMANT' | 'UNCLASSIFIED';

export interface CustomerClassificationRow {
  customerId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  lastSaleDate: string | null;
  daysSinceLastSale: number;
  invoicesInWindow: number;
  balance: string;
  oldestDueDate: string | null;
  daysOverdue: number;
  classification: CustomerClass;
  reasonAr: string;
  reasonEn: string;
}

interface RawRow {
  customerId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  lastSaleDate: string | null;
  daysSinceLastSale: number | null;
  invoicesInWindow: bigint;
  oldestDueDate: string | null;
  daysOverdue: number | null;
  anyDueDate: string | null;
}

/**
 * Each customer in one of four states, with the numbers that put them there.
 *
 * The rules are written down and the sentence beside each row repeats them
 * with that customer's own figures, so a person can disagree with the
 * classification by pointing at a number instead of arguing with a verdict.
 * Everything comes from the invoices and balances the company already has.
 */
@Injectable()
export class CustomerClassificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reports: ReportsService,
    @Optional() private readonly settings?: CompanySettingsService,
  ) {}

  async report(
    companyId: string,
    query: { asOf?: string; branchId?: string } = {},
  ): Promise<{
    asOf: string;
    overdueDays: number;
    dormantDays: number;
    showReason: boolean;
    rows: CustomerClassificationRow[];
    counts: Record<CustomerClass, number>;
  }> {
    const config = this.settings ? await this.settings.get(companyId) : null;
    const asOf = query.asOf ?? (await this.companyDay(companyId));
    const overdueDays = Math.min(Math.max(config?.customerOverdueDays ?? 30, 1), 365);
    const dormantDays = Math.min(Math.max(config?.customerDormantDays ?? 90, 7), 730);
    const showReason = config?.customerClassificationReason ?? true;
    const enabled = config?.customerClassificationEnabled ?? true;

    if (!enabled) {
      return { asOf, overdueDays, dormantDays, showReason, rows: [], counts: { REGULAR: 0, OVERDUE: 0, DORMANT: 0, UNCLASSIFIED: 0 } };
    }

    const raw = await this.prisma.$queryRaw<RawRow[]>(Prisma.sql`
      WITH sales AS (
        SELECT i."customerId",
               MAX(i."invoiceDate")::text AS last_sale,
               (${asOf}::date - MAX(i."invoiceDate"))::int AS days_since,
               COUNT(*) FILTER (WHERE i."invoiceDate" >= ${asOf}::date - ${dormantDays}::int) AS in_window,
               MIN(i."dueDate") FILTER (WHERE i."dueDate" IS NOT NULL AND i."dueDate" < ${asOf}::date)::text AS oldest_due,
               MIN(i."dueDate") FILTER (WHERE i."dueDate" IS NOT NULL)::text AS any_due
          FROM sales_invoices i
         WHERE i."companyId" = ${companyId}::uuid
           AND i."deletedAt" IS NULL
           AND i.status = 'POSTED'
           AND i."documentType" = 'INVOICE'
           AND i."customerId" IS NOT NULL
           AND (${query.branchId ?? null}::uuid IS NULL OR i."branchId" = ${query.branchId ?? null}::uuid)
         GROUP BY i."customerId"
      )
      SELECT c.id AS "customerId", c.code, c."nameAr", c."nameEn",
             s.last_sale AS "lastSaleDate",
             s.days_since AS "daysSinceLastSale",
             COALESCE(s.in_window, 0) AS "invoicesInWindow",
             s.oldest_due AS "oldestDueDate",
             s.any_due AS "anyDueDate",
             (${asOf}::date - s.oldest_due::date)::int AS "daysOverdue"
        FROM customers c
        LEFT JOIN sales s ON s."customerId" = c.id
       WHERE c."companyId" = ${companyId}::uuid
         AND c."deletedAt" IS NULL
         AND c."isActive" = true
       ORDER BY c.code ASC
    `);

    // The balance comes from the balances report itself, so the statement a
    // person opens and this classification cannot disagree about who owes what.
    const balances = await this.reports.customerBalances(companyId, {
      asOf,
      branchId: query.branchId,
    });
    const owed = new Map(balances.rows.map((row) => [row.customerId, new Prisma.Decimal(row.balance)]));

    const counts: Record<CustomerClass, number> = { REGULAR: 0, OVERDUE: 0, DORMANT: 0, UNCLASSIFIED: 0 };
    const rows = raw.map((row) => {
      const balance = owed.get(row.customerId) ?? new Prisma.Decimal(0);
      const daysSince = row.daysSinceLastSale ?? 0;
      const daysOverdue = row.daysOverdue ?? 0;
      const classified = this.classify({
        hasSale: row.lastSaleDate !== null,
        daysSince,
        balance,
        // A customer with a due date still in the future has a due date; it is
        // simply not late. Only an invoice with none at all is "missing".
        hasDueDate: row.anyDueDate !== null,
        daysOverdue,
        overdueDays,
        dormantDays,
      });
      counts[classified.classification] += 1;
      return {
        customerId: row.customerId,
        code: row.code,
        nameAr: row.nameAr,
        nameEn: row.nameEn,
        lastSaleDate: row.lastSaleDate,
        daysSinceLastSale: row.lastSaleDate === null ? 0 : daysSince,
        invoicesInWindow: Number(row.invoicesInWindow),
        balance: balance.toFixed(MONEY_SCALE),
        oldestDueDate: row.oldestDueDate,
        daysOverdue,
        classification: classified.classification,
        reasonAr: classified.reasonAr,
        reasonEn: classified.reasonEn,
      };
    });
    return { asOf, overdueDays, dormantDays, showReason, rows, counts };
  }

  /// The order matters and is the specification's: dormant first, then late,
  /// then regular. A customer who stopped buying is described by that, even
  /// when they also owe money; the balance is shown beside the verdict rather
  /// than replacing it.
  private classify(input: {
    hasSale: boolean;
    daysSince: number;
    balance: Prisma.Decimal;
    hasDueDate: boolean;
    daysOverdue: number;
    overdueDays: number;
    dormantDays: number;
  }): { classification: CustomerClass; reasonAr: string; reasonEn: string } {
    const owes = input.balance.greaterThan(0);
    if (!input.hasSale) {
      return {
        classification: 'UNCLASSIFIED',
        reasonAr: 'مفيش بيع مسجل خالص.',
        reasonEn: 'No sale has ever been recorded.',
      };
    }
    if (input.daysSince >= input.dormantDays) {
      return {
        classification: 'DORMANT',
        reasonAr: `آخر بيع من ${input.daysSince} يوم، أكبر من ${input.dormantDays}.`,
        reasonEn: `Last sale was ${input.daysSince} days ago, more than ${input.dormantDays}.`,
      };
    }
    if (owes && input.hasDueDate && input.daysOverdue > input.overdueDays) {
      return {
        classification: 'OVERDUE',
        reasonAr: `رصيد مدين ${input.balance.toFixed(MONEY_SCALE)}، والتأخر ${input.daysOverdue} يوم أكبر من ${input.overdueDays}.`,
        reasonEn: `Owes ${input.balance.toFixed(MONEY_SCALE)}, and is ${input.daysOverdue} days late, more than ${input.overdueDays}.`,
      };
    }
    if (owes && !input.hasDueDate) {
      // Owing money with no due date on any invoice is not evidence of a good
      // customer, and it is not evidence of a late one either.
      return {
        classification: 'UNCLASSIFIED',
        reasonAr: 'تاريخ الاستحقاق ناقص مع رصيد مدين.',
        reasonEn: 'The due date is missing while a balance is owed.',
      };
    }
    return {
      classification: 'REGULAR',
      reasonAr: owes
        ? `بيع من ${input.daysSince} يوم، والتأخر ${input.daysOverdue} يوم مش أكبر من ${input.overdueDays}.`
        : `بيع من ${input.daysSince} يوم، ومفيش رصيد مدين.`,
      reasonEn: owes
        ? `Sold ${input.daysSince} days ago, and ${input.daysOverdue} days late is not more than ${input.overdueDays}.`
        : `Sold ${input.daysSince} days ago, and nothing is owed.`,
    };
  }

  private async companyDay(companyId: string): Promise<string> {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: { timezone: true },
    });
    return companyTodayDate(company?.timezone ?? null).toISOString().slice(0, 10);
  }
}
