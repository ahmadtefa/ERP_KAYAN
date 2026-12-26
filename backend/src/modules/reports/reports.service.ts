import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AccountType, JournalStatus, Prisma } from '@prisma/client';
import { companyToday, dayInZone } from '../../common/time/company-today';
import { PrismaService } from '../../common/prisma/prisma.service';
import { buildTrialBalanceGroups } from './trial-balance-groups';
import { resolveCostOfSalesAccounts } from './cost-of-sales';

const MONEY_SCALE = 4;

/// One party's row as the subledger query returns it: money as text so the
/// decimals never pass through a float.
interface PartyBalanceRow {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  phone: string | null;
  invoiced: string;
  notes: string;
  paid: string;
  opening: string;
  on_account: string;
}

/// One ledger line as the window query returns it.
interface LedgerRow {
  entryId: string;
  entryNumber: string;
  entryDate: Date;
  description: string | null;
  lineDescription: string | null;
  debit: Prisma.Decimal;
  credit: Prisma.Decimal;
  running: Prisma.Decimal;
  sourceType: string | null;
  sourceId: string | null;
  sourceNumber: string | null;
  reversalOfId: string | null;
  total: number;
}

/**
 * Reporting reads every journal entry that has reached the ledger, i.e. POSTED
 * and REVERSED. Reversal in this system is additive: the original entry stays in
 * the books and a mirror entry cancels it, exactly as a paper ledger works. An
 * entry whose status is DRAFT is only a proposal and is never read.
 *
 * (Historical note: reading POSTED only made a reversed invoice look doubled.)
 * must never influence a figure anyone makes a decision on.
 */
@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  private parseDate(value: string, field: string): Date {
    // Validate the calendar date before Date parses it (JS normalizes Feb 31).
    const datePrefix = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(value);
    if (!datePrefix) {
      throw new BadRequestException({ code: 'REPORT_DATE_INVALID', message: `"${field}" must be an ISO date or timestamp` });
    }

    const [, year, month, day] = datePrefix;
    const normalized = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    if (
      normalized.getUTCFullYear() !== Number(year) ||
      normalized.getUTCMonth() !== Number(month) - 1 ||
      normalized.getUTCDate() !== Number(day)
    ) {
      throw new BadRequestException({ code: 'REPORT_DATE_INVALID', message: `"${field}" must be a valid calendar date` });
    }

    const parsed = new Date(value);
    if (!Number.isFinite(parsed.getTime())) {
      throw new BadRequestException({ code: 'REPORT_DATE_INVALID', message: `"${field}" must be a valid date` });
    }
    return parsed;
  }

  /// The company's own day, read from its row, with the old hard-coded Cairo
  /// day kept only as a fallback when the row cannot be read.
  private async companyDay(companyId: string): Promise<string> {
    return companyToday(this.prisma as never, companyId).catch(() => dayInZone(null));
  }

  /// "Today" is the company's own calendar day (its stored timezone), not the
  /// Cairo day written into the code: a report opened just after midnight in a
  /// company on another clock must not still end yesterday.
  private async period(companyId: string, query: { from?: string; to?: string }) {
    const to = query.to
      ? this.parseDate(query.to, 'to')
      : new Date(`${await this.companyDay(companyId)}T00:00:00.000Z`);
    const from = query.from
      ? this.parseDate(query.from, 'from')
      : new Date(Date.UTC(to.getUTCFullYear(), 0, 1));
    if (from > to) {
      throw new BadRequestException({ code: 'DATE_RANGE_REVERSED', message: '"from" must not be after "to"' });
    }
    return { from, to };
  }

  /**
   * Trial balance: every account's opening balance, the movement inside the
   * period, and the closing balance.
   *
   * The result must balance - total closing debits equal total closing credits.
   * The totals are returned so the caller can see that for themselves rather
   * than taking it on trust.
   */
  async trialBalance(
    companyId: string,
    query: { from?: string; to?: string; branchId?: string },
    options: { excludeYearEndClose?: boolean } = {},
  ) {
    const { from, to } = await this.period(companyId, query);
    // The income statement reports what the business earned, so the closing entry that
    // sweeps the result into equity must not cancel it out. The trial balance is read the
    // same way by default: a closed year must still show the figures it earned instead of
    // zeroing them, exactly as the equity statement already does. A caller that wants the
    // closing movement has to ask for it.
    const excludeClose = options.excludeYearEndClose ?? true;
    const closeFilter = excludeClose
      ? Prisma.sql`AND (e."sourceType" IS NULL OR e."sourceType" <> 'YEAR_END_CLOSE')`
      : Prisma.sql``;
    const branchFilter = query.branchId ? Prisma.sql`AND e."branchId" = ${query.branchId}::uuid` : Prisma.sql``;

    const accounts = await this.prisma.account.findMany({
      where: { companyId, deletedAt: null },
      orderBy: { code: 'asc' },
      select: {
        id: true,
        code: true,
        nameEn: true,
        nameAr: true,
        type: true,
        parentId: true,
        isPostable: true,
      },
    });
    const postable = accounts.filter((a) => a.isPostable);

    const opening = await this.prisma.$queryRaw<
      Array<{ accountId: string; net: Prisma.Decimal }>
    >(Prisma.sql`
      SELECT l."accountId" AS "accountId",
             COALESCE(SUM(l.debit - l.credit), 0) AS net
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l."journalEntryId"
       WHERE e."companyId" = ${companyId}::uuid
         AND e.status IN ('POSTED', 'REVERSED')
         AND e."entryDate" < ${from}::date
         ${branchFilter}
       GROUP BY l."accountId"
    `);

    const movement = await this.prisma.$queryRaw<
      Array<{ accountId: string; debit: Prisma.Decimal; credit: Prisma.Decimal }>
    >(Prisma.sql`
      SELECT l."accountId" AS "accountId",
             COALESCE(SUM(l.debit), 0)  AS debit,
             COALESCE(SUM(l.credit), 0) AS credit
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l."journalEntryId"
       WHERE e."companyId" = ${companyId}::uuid
         AND e.status IN ('POSTED', 'REVERSED')
         AND e."entryDate" >= ${from}::date
         AND e."entryDate" <= ${to}::date
         ${branchFilter}
         ${closeFilter}
       GROUP BY l."accountId"
    `);

    const openingById = new Map(opening.map((r) => [r.accountId, new Prisma.Decimal(r.net)]));
    const movementById = new Map(
      movement.map((r) => [
        r.accountId,
        { debit: new Prisma.Decimal(r.debit), credit: new Prisma.Decimal(r.credit) },
      ]),
    );

    const valuesById = new Map(
      postable.map((a) => {
        const open = openingById.get(a.id) ?? new Prisma.Decimal(0);
        const mv = movementById.get(a.id) ?? {
          debit: new Prisma.Decimal(0),
          credit: new Prisma.Decimal(0),
        };
        return [
          a.id,
          {
            opening: open,
            debit: mv.debit,
            credit: mv.credit,
            closing: open.plus(mv.debit).minus(mv.credit),
          },
        ] as const;
      }),
    );

    const rows = postable
      .map((a) => {
        const v = valuesById.get(a.id)!;
        return {
          accountId: a.id,
          code: a.code,
          nameEn: a.nameEn,
          nameAr: a.nameAr,
          type: a.type.toLowerCase(),
          opening: v.opening.toFixed(MONEY_SCALE),
          debit: v.debit.toFixed(MONEY_SCALE),
          credit: v.credit.toFixed(MONEY_SCALE),
          closing: v.closing.toFixed(MONEY_SCALE),
        };
      })
      // An account with nothing in it and nothing carried forward is noise.
      .filter(
        (r) =>
          !new Prisma.Decimal(r.opening).isZero() ||
          !new Prisma.Decimal(r.debit).isZero() ||
          !new Prisma.Decimal(r.credit).isZero(),
      );

    const totalDebit = rows.reduce(
      (s, r) => s.plus(r.debit),
      new Prisma.Decimal(0),
    );
    const totalCredit = rows.reduce(
      (s, r) => s.plus(r.credit),
      new Prisma.Decimal(0),
    );
    const totalClosingDebit = rows.reduce(
      (s, r) => s.plus(new Prisma.Decimal(r.closing).greaterThan(0) ? r.closing : 0),
      new Prisma.Decimal(0),
    );
    const totalClosingCredit = rows.reduce(
      (s, r) => s.plus(new Prisma.Decimal(r.closing).lessThan(0) ? new Prisma.Decimal(r.closing).negated() : 0),
      new Prisma.Decimal(0),
    );

    return {
      from: from.toISOString().slice(0, 10),
      to: to.toISOString().slice(0, 10),
      rows,
      // Heading subtotals for readability. The totals below are computed
      // from the postable rows alone, so these never double-count.
      groups: buildTrialBalanceGroups(accounts, valuesById),
      totals: {
        debit: totalDebit.toFixed(MONEY_SCALE),
        credit: totalCredit.toFixed(MONEY_SCALE),
        closingDebit: totalClosingDebit.toFixed(MONEY_SCALE),
        closingCredit: totalClosingCredit.toFixed(MONEY_SCALE),
        // Zero here means the ledger balances. Anything else is a bug worth
        // investigating, not a rounding artefact.
        difference: totalClosingDebit.minus(totalClosingCredit).toFixed(MONEY_SCALE),
      },
    };
  }

  /**
   * The income statement for the period.
   *
   * Revenue less the cost of the goods sold gives the gross profit; less the
   * running expenses gives the net profit. The split between the two kinds of
   * expense is read from the company's chart of accounts - see
   * `cost-of-sales.ts` - never guessed from account names.
   */
  async profitAndLoss(
    companyId: string,
    query: { from?: string; to?: string; branchId?: string },
  ) {
    const tb = await this.trialBalance(companyId, query, { excludeYearEndClose: true });
    const rows = tb.rows.filter(
      (r) => r.type === AccountType.REVENUE.toLowerCase() || r.type === AccountType.EXPENSE.toLowerCase(),
    );

    const revenue = rows
      .filter((r) => r.type === AccountType.REVENUE.toLowerCase())
      .map((r) => ({
        ...r,
        // A revenue account debited more than credited is a return: it keeps
        // its negative amount so the statement reads as the ledger does.
        amount: new Prisma.Decimal(r.credit).minus(r.debit).toFixed(MONEY_SCALE),
      }));
    const expenseRows = rows
      .filter((r) => r.type === AccountType.EXPENSE.toLowerCase())
      .map((r) => ({
        ...r,
        amount: new Prisma.Decimal(r.debit).minus(r.credit).toFixed(MONEY_SCALE),
      }));

    const classification = await resolveCostOfSalesAccounts(
      this.prisma as unknown as Parameters<typeof resolveCostOfSalesAccounts>[0],
      companyId,
    );
    const costOfSales = expenseRows.filter((r) => classification.accountIds.has(r.accountId));
    const operatingExpenses = expenseRows.filter((r) => !classification.accountIds.has(r.accountId));
    // Every expense, however it is classified: the net profit is the same
    // number the dashboard and the trial balance already show for the period.
    const expenses = expenseRows;

    const sumOf = (list: Array<{ amount: string }>) =>
      list.reduce((s, r) => s.plus(r.amount), new Prisma.Decimal(0));
    const totalRevenue = sumOf(revenue);
    const totalCostOfSales = sumOf(costOfSales);
    const totalOperatingExpenses = sumOf(operatingExpenses);
    const totalExpenses = totalCostOfSales.plus(totalOperatingExpenses);
    const grossProfit = totalRevenue.minus(totalCostOfSales);
    const netProfit = totalRevenue.minus(totalExpenses);
    const prior = await this.priorPeriodReturns(companyId, tb.from, tb.to, query.branchId);

    return {
      from: tb.from,
      to: tb.to,
      revenue,
      costOfSales,
      operatingExpenses,
      expenses,
      /// How the two kinds of expense were told apart, so the screen can say
      /// where the split came from and what to move in the chart to change it.
      classification: {
        basis: classification.basis,
        group: classification.group,
        codes: classification.codes,
      },
      /// A return against a sale from an earlier period is not this period's
      /// trade: its revenue and its cost both belong to the period that sold
      /// the goods. It stays in the ledger figures below - the ledger is what
      /// it is - and is shown on its own line so the period's margin is not
      /// read against a sale that happened last month.
      priorPeriodReturns: {
        count: prior.count,
        revenue: prior.revenue.toFixed(MONEY_SCALE),
        cost: prior.cost.toFixed(MONEY_SCALE),
        profit: prior.profit.toFixed(MONEY_SCALE),
      },
      totals: {
        revenue: totalRevenue.toFixed(MONEY_SCALE),
        costOfSales: totalCostOfSales.toFixed(MONEY_SCALE),
        grossProfit: grossProfit.toFixed(MONEY_SCALE),
        operatingExpenses: totalOperatingExpenses.toFixed(MONEY_SCALE),
        expenses: totalExpenses.toFixed(MONEY_SCALE),
        netProfit: netProfit.toFixed(MONEY_SCALE),
        // The same profit with those returns taken out: what this period's own
        // sales and costs earned.
        periodNetProfit: netProfit.plus(prior.profit).toFixed(MONEY_SCALE),
        priorPeriodReturns: prior.profit.toFixed(MONEY_SCALE),
      },
    };
  }

  /**
   * Returns booked in this period against invoices dated before it.
   *
   * Only the return document knows which invoice it gives back, so this reads
   * the documents rather than the ledger: a credit note whose original invoice
   * is dated before the period start. The amount is net of tax, the way every
   * other revenue figure is.
   */
  private async priorPeriodReturns(
    companyId: string,
    from: string,
    to: string,
    branchId?: string,
  ): Promise<{ count: number; revenue: Prisma.Decimal; cost: Prisma.Decimal; profit: Prisma.Decimal }> {
    const branchFilter = branchId ? Prisma.sql`AND r."branchId" = ${branchId}::uuid` : Prisma.sql``;
    const rows = await this.prisma.$queryRaw<
      { count: number; revenue: string | null; cost: string | null }[]
    >(Prisma.sql`
      SELECT COUNT(*)::int AS "count",
             COALESCE(SUM(r."totalAmount" - r."taxAmount"), 0)::text AS revenue,
             COALESCE(SUM(r."costOfGoods"), 0)::text AS cost
        FROM sales_invoices r
        JOIN sales_invoices o ON o.id = r."originalInvoiceId"
       WHERE r."companyId" = ${companyId}::uuid
         AND r."deletedAt" IS NULL
         AND r.status = 'POSTED'
         AND r."documentType" = 'CREDIT_NOTE'::"InvoiceDocumentType"
         AND r."invoiceDate" >= ${from}::date
         AND r."invoiceDate" <= ${to}::date
         AND o."invoiceDate" < ${from}::date
         ${branchFilter}
    `);
    const row = rows[0];
    const revenue = new Prisma.Decimal(row?.revenue ?? 0);
    const cost = new Prisma.Decimal(row?.cost ?? 0);
    return { count: row?.count ?? 0, revenue, cost, profit: revenue.minus(cost) };
  }

  /**
   * What each customer still owes, from posted invoices.
   *
   * This is the document view, not the ledger view: it answers "which invoices
   * are unpaid", which is what a collections call needs.
   */
  /** What the opening-balance documents put on each customer or supplier, as an amount they owe (customer)
   * or that is owed to them (supplier), up to [asOf]. A reversed opening document is cancelled by its mirror
   * entry, so both are read and net to zero. Without this the report is short by the opening balances
   * while the party card and the control account include them. */
  /// The party subledger, added up in the database: one row per party with what
  /// was invoiced, what returns took off, what was paid, the opening balance and
  /// money paid on account. The report used to load every posted invoice, every
  /// voucher and every allocation into the API process and add them up there, so
  /// its cost grew with the number of documents instead of the number of parties.
  private async partyBalances(
    companyId: string,
    kind: 'customer' | 'supplier',
    asOf: Date,
    branchId?: string,
  ): Promise<PartyBalanceRow[]> {
    const customerSide = kind === 'customer';
    const invoiceTable = customerSide ? Prisma.sql`sales_invoices` : Prisma.sql`purchase_invoices`;
    const partyColumn = customerSide ? Prisma.sql`"customerId"` : Prisma.sql`"supplierId"`;
    const partyTable = customerSide ? Prisma.sql`customers` : Prisma.sql`suppliers`;
    const noteType = customerSide ? 'CREDIT_NOTE' : 'DEBIT_NOTE';
    const receiptKind = customerSide ? 'RECEIPT' : 'PAYMENT';
    const openingColumn = customerSide ? Prisma.sql`line."customerId"` : Prisma.sql`line."supplierId"`;
    const docBranch = branchId ? Prisma.sql`AND "branchId" = ${branchId}::uuid` : Prisma.sql``;
    const voucherBranch = branchId ? Prisma.sql`AND vv."branchId" = ${branchId}::uuid` : Prisma.sql``;
    const openingBranch = branchId ? Prisma.sql`AND document."branchId" = ${branchId}::uuid` : Prisma.sql``;

    return this.prisma.$queryRaw<PartyBalanceRow[]>(Prisma.sql`
      WITH docs AS (
        SELECT ${partyColumn} AS pid,
               SUM(CASE WHEN "documentType" = ${noteType}::"InvoiceDocumentType" THEN 0 ELSE "totalAmount" END) AS invoiced,
               SUM(CASE WHEN "documentType" = ${noteType}::"InvoiceDocumentType" THEN "totalAmount" ELSE 0 END) AS notes,
               SUM(CASE WHEN "documentType" = ${noteType}::"InvoiceDocumentType" THEN -"paidAmount" ELSE "paidAmount" END) AS paid
          FROM ${invoiceTable}
         WHERE "companyId" = ${companyId}::uuid AND "deletedAt" IS NULL AND status = 'POSTED'
           AND "invoiceDate" <= ${asOf}::date ${docBranch}
         GROUP BY 1
      ),
      -- Money paid that no invoice claimed is a credit on the party's account.
      loose AS (
        SELECT v.pid,
               SUM(CASE WHEN v.kind = ${receiptKind}::"CashVoucherKind" THEN v.loose ELSE -v.loose END) AS on_account
          FROM (SELECT vv.${partyColumn} AS pid, vv.kind,
                       GREATEST(vv.amount - COALESCE((SELECT SUM(a.amount) FROM cash_voucher_allocations a WHERE a."voucherId" = vv.id), 0), 0) AS loose
                  FROM cash_vouchers vv
                 WHERE vv."companyId" = ${companyId}::uuid AND vv."deletedAt" IS NULL AND vv.status = 'POSTED'
                   AND vv."voucherDate" <= ${asOf}::date
                   AND vv.${partyColumn} IS NOT NULL
                   AND vv.kind IN ('RECEIPT'::"CashVoucherKind", 'PAYMENT'::"CashVoucherKind")
                   ${voucherBranch}) v
         GROUP BY v.pid
      ),
      opening AS (
        SELECT ${openingColumn} AS pid,
               SUM(CASE WHEN journal."reversalOfId" IS NULL THEN line.debit - line.credit
                        ELSE line.credit - line.debit END) AS net
          FROM opening_balance_lines line
          JOIN opening_balances document ON document.id = line."openingBalanceId"
          JOIN journal_entries journal ON journal."companyId" = document."companyId"
            AND (journal.id = document."journalEntryId" OR journal."reversalOfId" = document."journalEntryId")
         WHERE document."companyId" = ${companyId}::uuid
           AND document."deletedAt" IS NULL
           AND document.status IN ('POSTED', 'REVERSED')
           AND journal."entryDate" <= ${asOf}::date
           ${openingBranch}
           AND ${openingColumn} IS NOT NULL
         GROUP BY 1
      )
      SELECT p.id, p.code, p."nameEn", p."nameAr", p.phone,
             COALESCE(docs.invoiced, 0)::text AS invoiced,
             COALESCE(docs.notes, 0)::text AS notes,
             COALESCE(docs.paid, 0)::text AS paid,
             COALESCE(opening.net, 0)::text AS opening,
             COALESCE(loose.on_account, 0)::text AS on_account
        FROM ${partyTable} p
        LEFT JOIN docs ON docs.pid = p.id
        LEFT JOIN loose ON loose.pid = p.id
        LEFT JOIN opening ON opening.pid = p.id
       WHERE p."companyId" = ${companyId}::uuid AND p."deletedAt" IS NULL
       ORDER BY p.code
    `);
  }

  /// What each customer still owes: an invoice adds what is left to pay, a
  /// credit note takes it off, money paid on account is a credit, and an
  /// opening balance is part of what is owed.
  async customerBalances(companyId: string, query: { asOf?: string | null; to?: string | null; branchId?: string; showZero?: boolean }) {
    // The balance is read as of the end of the period the person chose when no explicit date is sent.
    const asOfText = query.asOf || query.to;
    let asOf = asOfText
      ? this.parseDate(asOfText, query.asOf ? 'asOf' : 'to')
      : new Date(`${await this.companyDay(companyId)}T00:00:00.000Z`);
    // A bare date means the whole of that day: include documents stamped later that day.
    if (asOfText && /^\d{4}-\d{2}-\d{2}$/.test(asOfText)) asOf = new Date(asOf.getTime() + 24 * 60 * 60 * 1000 - 1);

    const rows = await this.partyBalances(companyId, 'customer', asOf, query.branchId);
    const mapped = rows.map((r) => {
          const invoiced = new Prisma.Decimal(r.invoiced);
          const notes = new Prisma.Decimal(r.notes);
          const paid = new Prisma.Decimal(r.paid);
          const opening = new Prisma.Decimal(r.opening);
          const onAccount = new Prisma.Decimal(r.on_account);
          const balance = invoiced.minus(notes).minus(paid).plus(opening);
          return {
            customerId: r.id,
            code: r.code,
            nameEn: r.nameEn,
            nameAr: r.nameAr,
            phone: r.phone,
            invoiced: invoiced.toFixed(MONEY_SCALE),
            notes: notes.toFixed(MONEY_SCALE),
            paid: paid.toFixed(MONEY_SCALE),
            openingBalance: opening.toFixed(MONEY_SCALE),
            balance: balance.toFixed(MONEY_SCALE),
            onAccount: onAccount.toFixed(MONEY_SCALE),
            netBalance: balance.minus(onAccount).toFixed(MONEY_SCALE),
          };
        });
    const kept = this.partiesWithMovement(mapped, query.showZero);
    return {
      asOf: asOf.toISOString().slice(0, 10),
      ...this.balanceTotals(kept),
      rows: kept,
    };
  }

  /** The mirror image: what the company still owes each supplier. */
  async supplierBalances(companyId: string, query: { asOf?: string | null; to?: string | null; branchId?: string; showZero?: boolean }) {
    // The balance is read as of the end of the period the person chose when no explicit date is sent.
    const asOfText = query.asOf || query.to;
    let asOf = asOfText
      ? this.parseDate(asOfText, query.asOf ? 'asOf' : 'to')
      : new Date(`${await this.companyDay(companyId)}T00:00:00.000Z`);
    // A bare date means the whole of that day: include documents stamped later that day.
    if (asOfText && /^\d{4}-\d{2}-\d{2}$/.test(asOfText)) asOf = new Date(asOf.getTime() + 24 * 60 * 60 * 1000 - 1);

    const rows = await this.partyBalances(companyId, 'supplier', asOf, query.branchId);
    const mapped = rows.map((r) => {
          const invoiced = new Prisma.Decimal(r.invoiced);
          const notes = new Prisma.Decimal(r.notes);
          const paid = new Prisma.Decimal(r.paid);
          // An opening balance line debits a receivable and credits a payable,
          // so the supplier's side is the same net with its sign flipped.
          const opening = new Prisma.Decimal(r.opening).negated();
          const onAccount = new Prisma.Decimal(r.on_account);
          const balance = invoiced.minus(notes).minus(paid).plus(opening);
          return {
            supplierId: r.id,
            code: r.code,
            nameEn: r.nameEn,
            nameAr: r.nameAr,
            phone: r.phone,
            invoiced: invoiced.toFixed(MONEY_SCALE),
            notes: notes.toFixed(MONEY_SCALE),
            paid: paid.toFixed(MONEY_SCALE),
            openingBalance: opening.toFixed(MONEY_SCALE),
            balance: balance.toFixed(MONEY_SCALE),
            onAccount: onAccount.toFixed(MONEY_SCALE),
            netBalance: balance.minus(onAccount).toFixed(MONEY_SCALE),
          };
        });
    const kept = this.partiesWithMovement(mapped, query.showZero);
    return {
      asOf: asOf.toISOString().slice(0, 10),
      ...this.balanceTotals(kept),
      rows: kept,
    };
  }

  /// A party stays in the balances report when anything moved on its account,
  /// even if the movements cancel out: a customer whose invoices are all paid
  /// still belongs in the list, at 0.00. Only a party with no document at all
  /// is left out, and `showZero` asks for those too, at zero.
  private partiesWithMovement<
    T extends { invoiced: string; notes: string; paid: string; openingBalance: string; onAccount: string },
  >(rows: T[], showZero?: boolean): T[] {
    if (showZero) return rows;
    const zero = (value: string) => new Prisma.Decimal(value).isZero();
    return rows.filter(
      (row) =>
        !zero(row.invoiced) ||
        !zero(row.notes) ||
        !zero(row.paid) ||
        !zero(row.openingBalance) ||
        !zero(row.onAccount),
    );
  }

  /// What the table says above its rows: how many parties it lists and what
  /// they add up to, so an empty table reads as a zero rather than as a screen
  /// nobody can tell from a failure.
  private balanceTotals<T extends { balance: string; onAccount: string }>(rows: T[]) {
    const balance = rows.reduce((sum, row) => sum.plus(new Prisma.Decimal(row.balance)), new Prisma.Decimal(0));
    const onAccount = rows.reduce((sum, row) => sum.plus(new Prisma.Decimal(row.onAccount)), new Prisma.Decimal(0));
    return {
      count: rows.length,
      totalBalance: balance.toFixed(MONEY_SCALE),
      totalOnAccount: onAccount.toFixed(MONEY_SCALE),
      totalNet: balance.minus(onAccount).toFixed(MONEY_SCALE),
    };
  }

  /** Every line of one account, so a figure can be traced to its documents. */
  async accountLedger(
    companyId: string,
    accountId: string,
    query: { from?: string; to?: string; branchId?: string; page?: number; pageSize?: number },
  ) {
    const { from, to } = await this.period(companyId, query);

    const account = await this.prisma.account.findFirst({
      where: { id: accountId, companyId, deletedAt: null },
      select: { id: true, code: true, nameEn: true, nameAr: true, type: true },
    });
    if (!account) {
      throw new NotFoundException({ code: 'REPORT_ACCOUNT_MISSING', message: 'The account does not exist in this company' });
    }

    const pageSize = Math.min(Math.max(Number(query.pageSize ?? 200) || 200, 1), 1000);
    const page = Math.max(Number(query.page ?? 1) || 1, 1);

    const branchFilter = query.branchId
      ? Prisma.sql`AND e."branchId" = ${query.branchId}::uuid`
      : Prisma.sql``;

    const openingRows = await this.prisma.$queryRaw<Array<{ net: Prisma.Decimal }>>(Prisma.sql`
      SELECT COALESCE(SUM(l.debit - l.credit), 0) AS net
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l."journalEntryId"
       WHERE e."companyId" = ${companyId}::uuid
         AND e.status IN ('POSTED', 'REVERSED')
         AND l."accountId" = ${accountId}::uuid
         AND e."entryDate" < ${from}::date
         ${branchFilter}
    `);
    const opening = new Prisma.Decimal(openingRows[0]?.net ?? 0);

    // The running balance is a window over the whole period, so a page starts
    // with the balance the previous page ended on, and the page itself is
    // limited in the database rather than in the API process.
    const rows = await this.prisma.$queryRaw<LedgerRow[]>(Prisma.sql`
      SELECT page."entryId", page."entryNumber", page."entryDate", page."description",
             page."lineDescription", page.debit, page.credit, page.running,
             page."sourceType", page."sourceId", page."sourceNumber", page."reversalOfId",
             page.total, page."lineNumber"
        FROM (
        SELECT l."journalEntryId" AS "entryId", e."entryNumber", e."entryDate",
               e."description", l."description" AS "lineDescription",
               l.debit, l.credit, l."lineNumber",
               SUM(l.debit - l.credit) OVER (ORDER BY e."entryDate", e."entryNumber", l."lineNumber") AS running,
               e."sourceType", e."sourceId", e."sourceNumber", e."reversalOfId",
               COUNT(*) OVER ()::int AS total
          FROM journal_lines l
          JOIN journal_entries e ON e.id = l."journalEntryId"
         WHERE e."companyId" = ${companyId}::uuid
           AND e.status IN ('POSTED', 'REVERSED')
           AND l."accountId" = ${accountId}::uuid
           AND e."entryDate" >= ${from}::date
           AND e."entryDate" <= ${to}::date
           ${branchFilter}
      ) page
      ORDER BY page."entryDate", page."entryNumber", page."lineNumber"
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
    `);

    const [periodTotals] = await this.prisma.$queryRaw<Array<{ net: Prisma.Decimal }>>(Prisma.sql`
      SELECT COALESCE(SUM(l.debit - l.credit), 0) AS net
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l."journalEntryId"
       WHERE e."companyId" = ${companyId}::uuid
         AND e.status IN ('POSTED', 'REVERSED')
         AND l."accountId" = ${accountId}::uuid
         AND e."entryDate" >= ${from}::date
         AND e."entryDate" <= ${to}::date
         ${branchFilter}
    `);

    const movements = rows.map((row) => ({
      entryId: row.entryId,
      entryNumber: row.entryNumber,
      entryDate: row.entryDate.toISOString().slice(0, 10),
      description: row.lineDescription ?? row.description,
      debit: row.debit.toFixed(MONEY_SCALE),
      credit: row.credit.toFixed(MONEY_SCALE),
      runningBalance: opening.plus(row.running).toFixed(MONEY_SCALE),
      /// Which document this line came from, so the reader can open it.
      source: row.sourceType
        ? { type: row.sourceType, id: row.sourceId, number: row.sourceNumber }
        : { type: 'JOURNAL_ENTRY', id: row.entryId, number: row.entryNumber },
      isReversal: Boolean(row.reversalOfId),
    }));

    const totalLines = rows[0]?.total ?? 0;
    return {
      account,
      from: from.toISOString().slice(0, 10),
      to: to.toISOString().slice(0, 10),
      opening: opening.toFixed(MONEY_SCALE),
      movements,
      closing: opening.plus(new Prisma.Decimal(periodTotals?.net ?? 0)).toFixed(MONEY_SCALE),
      paging: {
        page,
        pageSize,
        totalLines,
        totalPages: Math.max(Math.ceil(totalLines / pageSize), 1),
      },
    };
  }
}
