import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { companyToday } from '../../common/time/company-today';
import { PrismaService } from '../../common/prisma/prisma.service';

const SCALE = 4;

export interface VatReturnQuery {
  from?: string;
  to?: string;
  branchId?: string;
}

export interface VatRateRow {
  rate: string;
  taxableBase: string;
  tax: string;
  documents: number;
}

type RawRow = { documentType: string; taxRate: Prisma.Decimal; base: Prisma.Decimal; tax: Prisma.Decimal; docs: bigint | number };

/**
 * Folds raw per-type rows into per-rate rows. The note that is a *return* subtracts: on the
 * sales side that is the credit note, on the purchase side the debit note sent back to the
 * supplier. Any other note adds.
 */
export function foldVatRows(rows: RawRow[], side: 'sales' | 'purchases' = 'sales') {
  const returnType = side === 'sales' ? 'CREDIT_NOTE' : 'DEBIT_NOTE';
  const byRate = new Map<string, { base: Prisma.Decimal; tax: Prisma.Decimal; docs: number }>();
  for (const r of rows) {
    const sign = r.documentType === returnType ? -1 : 1;
    const key = new Prisma.Decimal(r.taxRate).toFixed(2);
    const cur = byRate.get(key) ?? { base: new Prisma.Decimal(0), tax: new Prisma.Decimal(0), docs: 0 };
    cur.base = cur.base.plus(new Prisma.Decimal(r.base).mul(sign));
    cur.tax = cur.tax.plus(new Prisma.Decimal(r.tax).mul(sign));
    cur.docs += Number(r.docs);
    byRate.set(key, cur);
  }
  const rates = [...byRate.entries()]
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([rate, v]): VatRateRow => ({
      rate,
      taxableBase: v.base.toFixed(SCALE),
      tax: v.tax.toFixed(SCALE),
      documents: v.docs,
    }));
  const total = [...byRate.values()].reduce(
    (acc, v) => ({ base: acc.base.plus(v.base), tax: acc.tax.plus(v.tax) }),
    { base: new Prisma.Decimal(0), tax: new Prisma.Decimal(0) },
  );
  return { rates, taxableBase: total.base, tax: total.tax };
}

/**
 * The VAT return for a period, read from posted documents: output VAT on
 * sales less credit notes, input VAT on purchases less credit notes, and the
 * net due to (or refundable from) the tax authority. Draft and reversed
 * documents are not counted; a reversed document has already been cancelled.
 */
@Injectable()
export class VatReturnService {
  constructor(private readonly prisma: PrismaService) {}

  private async period(companyId: string, query: VatReturnQuery) {
    const iso = /^\d{4}-\d{2}-\d{2}/;
    // "Today" is the company's own calendar day, not the server's UTC day, and it
    // is only read when the caller left a side of the period open.
    let companyDay: string | null = null;
    const today = async () => (companyDay ??= await companyToday(this.prisma as never, companyId));
    const to = query.to ? query.to.slice(0, 10) : await today();
    const from = query.from ? query.from.slice(0, 10) : `${(await today()).slice(0, 4)}-01-01`;
    if (!iso.test(from) || !iso.test(to)) throw new BadRequestException({ code: 'REPORT_DATE_INVALID', message: 'Dates must be YYYY-MM-DD' });
    if (from > to) throw new BadRequestException({ code: 'DATE_RANGE_REVERSED', message: '"from" must not be after "to"' });
    return { from, to };
  }

  private side(table: 'sales' | 'purchases', companyId: string, from: string, to: string, branchId?: string) {
    const invoices = Prisma.raw(table === 'sales' ? 'sales_invoices' : 'purchase_invoices');
    const lines = Prisma.raw(table === 'sales' ? 'sales_invoice_lines' : 'purchase_invoice_lines');
    const branch = branchId ? Prisma.sql`AND i."branchId" = ${branchId}::uuid` : Prisma.empty;
    // A reversed document stays in the month it was issued (that month's return was already filed on it)
    // and its reversal is a negative line in the month the reversal was made.
    return this.prisma.$queryRaw<RawRow[]>(Prisma.sql`
      SELECT x."documentType", x."taxRate", SUM(x.base * x.sign) AS base, SUM(x.tax * x.sign) AS tax,
             COUNT(DISTINCT CASE WHEN x.sign = 1 THEN x.id END) AS docs
        FROM (
          SELECT i.id, i."documentType"::text AS "documentType", l."taxRate" AS "taxRate",
                 l."lineTotal" AS base, l."taxAmount" AS tax, 1 AS sign
            FROM ${invoices} i JOIN ${lines} l ON l."invoiceId" = i.id
           WHERE i."companyId" = ${companyId}::uuid AND i.status IN ('POSTED', 'REVERSED') AND i."deletedAt" IS NULL
             AND i."invoiceDate" >= ${from}::date AND i."invoiceDate" <= ${to}::date ${branch}
          UNION ALL
          SELECT i.id, i."documentType"::text, l."taxRate", l."lineTotal", l."taxAmount", -1
            FROM ${invoices} i JOIN ${lines} l ON l."invoiceId" = i.id
            JOIN journal_entries r ON r."reversalOfId" = i."journalEntryId" AND r."companyId" = i."companyId"
           WHERE i."companyId" = ${companyId}::uuid AND i.status = 'REVERSED' AND i."deletedAt" IS NULL
             AND r."entryDate" >= ${from}::date AND r."entryDate" <= ${to}::date ${branch}
        ) x
       GROUP BY x."documentType", x."taxRate"`);
  }

  async report(companyId: string, query: VatReturnQuery) {
    const { from, to } = await this.period(companyId, query);
    const [sales, purchases] = await Promise.all([
      this.side('sales', companyId, from, to, query.branchId),
      this.side('purchases', companyId, from, to, query.branchId),
    ]);
    const output = foldVatRows(sales, 'sales');
    const input = foldVatRows(purchases, 'purchases');
    const net = output.tax.minus(input.tax);
    // Flat rows and totals so the report table can show it like the others.
    const rows = [
      ...output.rates.map((r) => ({ side: 'OUTPUT', ...r })),
      ...input.rates.map((r) => ({ side: 'INPUT', ...r })),
    ];
    return {
      from,
      to,
      // What the figures cover, so nobody reads them as the whole VAT ledger.
      scope: 'POSTED_INVOICES_AND_NOTES',
      scopeNote: {
        ar: 'الأرقام من الفواتير والإشعارات المرحّلة فقط. قيود اليومية اليدوية على حسابات الضريبة غير مشمولة؛ راجعها في دفتر الأستاذ.',
        en: 'Figures come from posted invoices and credit or debit notes only. Manual journal entries on the VAT accounts are not included; check them in the ledger.',
      },
      rows,
      totals: {
        outputTax: output.tax.toFixed(SCALE),
        inputTax: input.tax.toFixed(SCALE),
        net: net.toFixed(SCALE),
      },
      output: { rates: output.rates, taxableBase: output.taxableBase.toFixed(SCALE), tax: output.tax.toFixed(SCALE) },
      input: { rates: input.rates, taxableBase: input.taxableBase.toFixed(SCALE), tax: input.tax.toFixed(SCALE) },
      net: net.toFixed(SCALE),
      // Positive: owed to the tax authority. Negative: a refundable credit.
      position: net.greaterThan(0) ? 'PAYABLE' : net.lessThan(0) ? 'REFUNDABLE' : 'NIL',
    };
  }
}
