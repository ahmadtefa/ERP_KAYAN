import { Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { CompanySettingsService } from '../../common/settings/company-settings.module';
import { companyTodayDate } from '../../common/time/company-today';
import { ReportsService } from './reports.service';

const MONEY_SCALE = 2;

export interface DailySummaryRow {
  labelAr: string;
  labelEn: string;
  value: string;
}

export interface DailySummaryTopItem {
  itemId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  quantity: string;
  value: string;
}

export interface DailySummaryReport {
  date: string;
  branchNameAr: string | null;
  branchNameEn: string | null;
  /** The Arabic paragraph the report opens with. */
  textAr: string;
  textEn: string;
  rows: DailySummaryRow[];
  topItems: DailySummaryTopItem[];
  topDebtors: { customerId: string; code: string; nameAr: string; nameEn: string; balance: string }[];
  /** True when the day has no posted sales or purchase invoice at all. */
  quiet: boolean;
}

interface SalesTotals {
  gross: string;
  returns: string;
  discounts: string;
  invoices: number;
}

interface PurchaseTotals {
  gross: string;
  returns: string;
}

interface TopItemRow {
  itemId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  quantity: string;
  value: string;
}

/**
 * One day, said in a paragraph and shown as a table.
 *
 * Every figure is read from the documents of that day and the balances the
 * company already holds; nothing is estimated and nothing leaves the machine.
 * The paragraph is the point: a person who has just closed a shift wants one
 * sentence they can read out, not nine numbers to add up in their head.
 */
@Injectable()
export class DailySummaryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reports: ReportsService,
    @Optional() private readonly settings?: CompanySettingsService,
  ) {}

  async report(
    companyId: string,
    query: { date?: string; branchId?: string } = {},
  ): Promise<DailySummaryReport> {
    const date = query.date ?? (await this.companyDay(companyId));
    const branchId = query.branchId ?? null;
    const config = this.settings ? await this.settings.get(companyId) : null;
    const topItemCount = Math.min(Math.max(config?.dailySummaryTopItems ?? 5, 1), 20);
    const topDebtorCount = Math.min(Math.max(config?.dailySummaryTopDebtors ?? 1, 1), 20);

    const sales = await this.salesTotals(companyId, date, branchId);
    const purchases = await this.purchaseTotals(companyId, date, branchId);
    const topItems = await this.topItems(companyId, date, branchId, topItemCount);
    const debtors = await this.debtors(companyId, date, branchId, topDebtorCount);
    const branch = branchId ? await this.branch(companyId, branchId) : null;

    const gross = new Prisma.Decimal(sales.gross);
    const returns = new Prisma.Decimal(sales.returns);
    const discounts = new Prisma.Decimal(sales.discounts);
    const net = gross.minus(returns).minus(discounts);
    const average = sales.invoices === 0 ? new Prisma.Decimal(0) : net.div(sales.invoices);
    const purchaseNet = new Prisma.Decimal(purchases.gross).minus(purchases.returns);

    const rows: DailySummaryRow[] = [
      { labelAr: 'إجمالي البيع', labelEn: 'Gross sales', value: gross.toFixed(MONEY_SCALE) },
      { labelAr: 'المرتجعات', labelEn: 'Returns', value: returns.toFixed(MONEY_SCALE) },
      { labelAr: 'الخصومات', labelEn: 'Discounts', value: discounts.toFixed(MONEY_SCALE) },
      { labelAr: 'صافي المبيعات', labelEn: 'Net sales', value: net.toFixed(MONEY_SCALE) },
      { labelAr: 'عدد الفواتير', labelEn: 'Invoices', value: String(sales.invoices) },
      {
        labelAr: 'متوسط الفاتورة',
        labelEn: 'Average invoice',
        value: average.toFixed(MONEY_SCALE),
      },
      {
        labelAr: 'إجمالي فواتير الشراء',
        labelEn: 'Gross purchases',
        value: new Prisma.Decimal(purchases.gross).toFixed(MONEY_SCALE),
      },
      {
        labelAr: 'مرتجع الشراء',
        labelEn: 'Purchase returns',
        value: new Prisma.Decimal(purchases.returns).toFixed(MONEY_SCALE),
      },
      { labelAr: 'صافي المشتريات', labelEn: 'Net purchases', value: purchaseNet.toFixed(MONEY_SCALE) },
    ];

    const quiet = sales.invoices === 0 && new Prisma.Decimal(purchases.gross).isZero();
    return {
      date,
      branchNameAr: branch?.nameAr ?? null,
      branchNameEn: branch?.nameEn ?? null,
      textAr: this.arabicText(date, branch?.nameAr ?? null, quiet, net, sales.invoices, average, purchaseNet, topItems, debtors),
      textEn: this.englishText(date, branch?.nameEn ?? null, quiet, net, sales.invoices, average, purchaseNet, topItems, debtors),
      rows,
      topItems,
      topDebtors: debtors.rows,
      quiet,
    };
  }

  private arabicText(
    date: string,
    branch: string | null,
    quiet: boolean,
    net: Prisma.Decimal,
    invoices: number,
    average: Prisma.Decimal,
    purchases: Prisma.Decimal,
    topItems: DailySummaryTopItem[],
    debtors: { rows: { nameAr: string; nameEn: string; balance: string }[]; total: Prisma.Decimal },
  ): string {
    if (quiet) {
      return `ملخص يوم ${date}${branch ? `، ${branch}` : ''}: مفيش حركة مسجلة في اليوم.`;
    }
    const parts = [
      `ملخص يوم ${date}${branch ? `، ${branch}` : ''}: المبيعات ${money(net)} ج.م في ${invoices} فاتورة، ` +
        `ومتوسط الفاتورة ${money(average)} ج.م.`,
      `المشتريات ${money(purchases)} ج.م.`,
    ];
    const first = topItems[0];
    if (first) {
      parts.push(
        `أعلى صنف «${first.nameAr || first.code}» بـ ${money(first.value)} ج.م من ${first.quantity} وحدة.`,
      );
    }
    const debtor = debtors.rows[0];
    if (debtor) {
      parts.push(
        `أكبر مديونية «${debtor.nameAr || debtor.nameEn}» بـ ${money(debtor.balance)} ج.م، ` +
          `وإجمالي مديونية العملاء ${money(debtors.total)} ج.م.`,
      );
    }
    return parts.join(' ');
  }

  private englishText(
    date: string,
    branch: string | null,
    quiet: boolean,
    net: Prisma.Decimal,
    invoices: number,
    average: Prisma.Decimal,
    purchases: Prisma.Decimal,
    topItems: DailySummaryTopItem[],
    debtors: { rows: { nameAr: string; nameEn: string; balance: string }[]; total: Prisma.Decimal },
  ): string {
    if (quiet) {
      return `Summary for ${date}${branch ? `, ${branch}` : ''}: nothing was recorded that day.`;
    }
    const parts = [
      `Summary for ${date}${branch ? `, ${branch}` : ''}: sales of ${money(net)} in ${invoices} invoices, ` +
        `an average of ${money(average)} per invoice.`,
      `Purchases ${money(purchases)}.`,
    ];
    const first = topItems[0];
    if (first) {
      parts.push(`Top item "${first.nameEn || first.code}" at ${money(first.value)} for ${first.quantity} units.`);
    }
    const debtor = debtors.rows[0];
    if (debtor) {
      parts.push(
        `Largest balance "${debtor.nameEn || debtor.nameAr}" at ${money(debtor.balance)}, ` +
          `with ${money(debtors.total)} owed by customers in all.`,
      );
    }
    return parts.join(' ');
  }

  private async salesTotals(companyId: string, date: string, branchId: string | null): Promise<SalesTotals> {
    const rows = await this.prisma.$queryRaw<{ gross: string; returns: string; discounts: string; invoices: bigint }[]>(
      Prisma.sql`
        SELECT
          -- totalAmount is the invoice after its discount, so the gross the
          -- paragraph quotes puts the discount back before taking it off again.
          COALESCE(SUM(CASE WHEN "documentType" = 'INVOICE' THEN "totalAmount" + "discountAmount" ELSE 0 END), 0)::text AS gross,
          COALESCE(SUM(CASE WHEN "documentType" = 'CREDIT_NOTE' THEN "totalAmount" ELSE 0 END), 0)::text AS returns,
          COALESCE(SUM(CASE WHEN "documentType" = 'INVOICE' THEN "discountAmount" ELSE 0 END), 0)::text AS discounts,
          COUNT(*) FILTER (WHERE "documentType" = 'INVOICE') AS invoices
          FROM sales_invoices
         WHERE "companyId" = ${companyId}::uuid
           AND "deletedAt" IS NULL
           AND status = 'POSTED'
           AND "invoiceDate" = ${date}::date
           AND (${branchId}::uuid IS NULL OR "branchId" = ${branchId}::uuid)
      `,
    );
    const row = rows[0];
    return {
      gross: row?.gross ?? '0',
      returns: row?.returns ?? '0',
      discounts: row?.discounts ?? '0',
      invoices: Number(row?.invoices ?? 0),
    };
  }

  private async purchaseTotals(companyId: string, date: string, branchId: string | null): Promise<PurchaseTotals> {
    const rows = await this.prisma.$queryRaw<{ gross: string; returns: string }[]>(Prisma.sql`
      SELECT
        COALESCE(SUM(CASE WHEN "documentType" = 'INVOICE' THEN "totalAmount" ELSE 0 END), 0)::text AS gross,
        COALESCE(SUM(CASE WHEN "documentType" = 'CREDIT_NOTE' THEN "totalAmount" ELSE 0 END), 0)::text AS returns
        FROM purchase_invoices
       WHERE "companyId" = ${companyId}::uuid
         AND "deletedAt" IS NULL
         AND status = 'POSTED'
         AND "invoiceDate" = ${date}::date
         AND (${branchId}::uuid IS NULL OR "branchId" = ${branchId}::uuid)
    `);
    const row = rows[0];
    return { gross: row?.gross ?? '0', returns: row?.returns ?? '0' };
  }

  private async topItems(
    companyId: string,
    date: string,
    branchId: string | null,
    limit: number,
  ): Promise<DailySummaryTopItem[]> {
    const rows = await this.prisma.$queryRaw<TopItemRow[]>(Prisma.sql`
      SELECT l."itemId", it.code, it."nameAr", it."nameEn",
             SUM(l.quantity)::text AS quantity, SUM(l."lineTotal")::text AS value
        FROM sales_invoice_lines l
        JOIN sales_invoices i ON i.id = l."invoiceId"
        JOIN items it ON it.id = l."itemId"
       WHERE i."companyId" = ${companyId}::uuid
         AND i."deletedAt" IS NULL
         AND i.status = 'POSTED'
         AND i."documentType" = 'INVOICE'
         AND i."invoiceDate" = ${date}::date
         AND l."itemId" IS NOT NULL
         AND (${branchId}::uuid IS NULL OR i."branchId" = ${branchId}::uuid)
       GROUP BY l."itemId", it.code, it."nameAr", it."nameEn"
       ORDER BY SUM(l."lineTotal") DESC, SUM(l.quantity) DESC, it.code ASC
       LIMIT ${limit}
    `);
    return rows.map((row) => ({
      itemId: row.itemId,
      code: row.code,
      nameAr: row.nameAr,
      nameEn: row.nameEn,
      quantity: new Prisma.Decimal(row.quantity).toFixed(3),
      value: new Prisma.Decimal(row.value).toFixed(MONEY_SCALE),
    }));
  }

  /// Who is owed, and by how much. Read through the balances report so the
  /// summary and the report a person can open cannot disagree.
  private async debtors(
    companyId: string,
    date: string,
    branchId: string | null,
    limit: number,
  ): Promise<{
    rows: { customerId: string; code: string; nameAr: string; nameEn: string; balance: string }[];
    total: Prisma.Decimal;
  }> {
    const balances = await this.reports.customerBalances(companyId, {
      asOf: date,
      branchId: branchId ?? undefined,
    });
    const debtors = balances.rows
      .map((row) => ({
        customerId: row.customerId,
        code: row.code,
        nameAr: row.nameAr,
        nameEn: row.nameEn,
        balance: new Prisma.Decimal(row.balance),
      }))
      .filter((row) => row.balance.greaterThan(0))
      .sort((a, b) => b.balance.comparedTo(a.balance));
    const total = debtors.reduce((sum, row) => sum.plus(row.balance), new Prisma.Decimal(0));
    return {
      rows: debtors.slice(0, limit).map((row) => ({
        customerId: row.customerId,
        code: row.code,
        nameAr: row.nameAr,
        nameEn: row.nameEn,
        balance: row.balance.toFixed(MONEY_SCALE),
      })),
      total,
    };
  }

  private async branch(companyId: string, branchId: string) {
    return this.prisma.branch.findFirst({
      where: { id: branchId, companyId },
      select: { nameAr: true, nameEn: true },
    });
  }

  private async companyDay(companyId: string): Promise<string> {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: { timezone: true },
    });
    return companyTodayDate(company?.timezone ?? null).toISOString().slice(0, 10);
  }
}

/// 1,234.50 - a figure a person reads out, never 1234.5.
function money(value: Prisma.Decimal | string): string {
  const decimal = value instanceof Prisma.Decimal ? value : new Prisma.Decimal(value);
  const fixed = decimal.toFixed(MONEY_SCALE);
  const [whole, fraction] = fixed.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${grouped}.${fraction}`;
}
