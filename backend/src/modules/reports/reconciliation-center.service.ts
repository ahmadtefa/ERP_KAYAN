import { HttpException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { roleCodeFor } from '../accounting/account-map.service';
import { companyToday, dayInZone } from '../../common/time/company-today';
import { FixedAssetsService } from '../fixed-assets/fixed-assets.service';
import { PartyReconciliationService } from './party-reconciliation.service';

const MONEY_SCALE = 4;
const money = (value: Prisma.Decimal) => value.toFixed(MONEY_SCALE);
const isZero = (value: string) => new Prisma.Decimal(value).isZero();

export type SectionStatus = 'matched' | 'difference' | 'incomplete';

export interface Section {
  key: 'receivables' | 'payables' | 'inventory' | 'fixedAssets';
  status: SectionStatus;
  /// True when a nonzero difference is entirely accounted for by known
  /// items (advances held, postings without a subledger document). A
  /// difference can be real and explained, or real and unexplained —
  /// those are different conversations with the accountant.
  fullyExplained: boolean;
  subledger: string | null;
  control: string | null;
  difference: string | null;
  reason: string | null;
  details: Record<string, unknown>;
}

const incomplete = (
  key: Section['key'],
  error: unknown,
): Section => ({
  key,
  status: 'incomplete',
  fullyExplained: false,
  subledger: null,
  control: null,
  difference: null,
  reason:
    error instanceof HttpException
      ? String(
          (error.getResponse() as { message?: string })?.message ??
            error.message,
        )
      : 'This reconciliation could not be computed.',
  details: {},
});

/**
 * The reconciliation centre: every subledger the system keeps, held up
 * against the general-ledger account that is supposed to equal it, on
 * one page, as of one date.
 *
 * It composes the existing reconciliations rather than re-deriving
 * them — the party reconciliation, the fixed-asset register summary —
 * and reads inventory the same way the valuation report does (stock
 * balances against the inventory account). Each section stands or
 * falls on its own: a missing control account makes that section
 * "incomplete" with the reason, never a failed page and never a
 * silent zero dressed up as agreement. Nothing here adjusts a
 * balance; finding and explaining differences is the whole job.
 */
@Injectable()
export class ReconciliationCenterService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly parties: PartyReconciliationService,
    private readonly fixedAssets: FixedAssetsService,
  ) {}

  async center(companyId: string, query: { asOf?: string; branchId?: string }) {
    // The default day is the company's own calendar day, not the UTC day. Every
    // posting date in the system is a company day, so reading the window from
    // UTC left anything posted between local midnight and UTC midnight outside
    // it: in Cairo a reversal dated today sat a day after an as-of of
    // yesterday, and the centre reported an inventory difference the books did
    // not have. A caller that names a day still gets exactly that day.
    const asOf = query.asOf
      ? query.asOf.slice(0, 10)
      : await companyToday(this.prisma as never, companyId).catch(() => dayInZone(null));

    const [receivables, payables, inventory, fixedAssets] = await Promise.all([
      this.partySection(companyId, 'receivables', asOf, query.branchId),
      this.partySection(companyId, 'payables', asOf, query.branchId),
      this.inventorySection(companyId, asOf, query.branchId),
      this.fixedAssetsSection(companyId, query.branchId),
    ]);

    return { asOf, sections: [receivables, payables, inventory, fixedAssets] };
  }

  private async partySection(
    companyId: string,
    key: 'receivables' | 'payables',
    asOf: string,
    branchId?: string,
  ): Promise<Section> {
    try {
      const rec =
        key === 'receivables'
          ? await this.parties.receivables(companyId, { asOf, branchId })
          : await this.parties.payables(companyId, { asOf, branchId });
      const difference = rec.difference;
      const unexplained = rec.unexplained;
      return {
        key,
        status: isZero(difference) && isZero(unexplained) ? 'matched' : 'difference',
        fullyExplained: isZero(unexplained),
        subledger: rec.subledger.total,
        control: rec.controlBalance,
        difference,
        reason: this.partyReason(key, difference, unexplained, rec.otherPostings.length, rec.otherPostingsTotal, rec.advances),
        details: {
          controlCode: rec.controlAccount.code,
          invoiced: rec.subledger.invoiced,
          notes: rec.subledger.notes,
          paidApplied: rec.subledger.paidApplied,
          advances: rec.advances,
          settlements: rec.settlements,
          otherPostings: rec.otherPostings.length,
          otherPostingsTotal: rec.otherPostingsTotal,
          unexplained,
        },
      };
    } catch (error) {
      return incomplete(key, error);
    }
  }

  private async inventorySection(
    companyId: string,
    asOf: string,
    branchId?: string,
  ): Promise<Section> {
    try {
      const inventoryCode = await roleCodeFor(this.prisma, companyId, 'inventory');
      const account = await this.prisma.account.findFirst({
        where: { companyId, code: inventoryCode, deletedAt: null },
        select: { id: true, code: true },
      });
      if (!account) {
        return {
          ...incomplete(
            'inventory',
            new Error('missing'),
          ),
          reason: `Inventory account ${inventoryCode} does not exist in this company's chart`,
        };
      }
      const asOfDate = new Date(`${asOf}T23:59:59.999Z`);
      const [stock, ledgerRows, movementRows] = await Promise.all([
        this.prisma.stockBalance.aggregate({
          where: { companyId, ...(branchId ? { branchId } : {}) },
          _sum: { value: true },
        }),
        this.prisma.$queryRaw<Array<{ net: Prisma.Decimal }>>(Prisma.sql`
          SELECT COALESCE(SUM(l.debit - l.credit), 0) AS net
            FROM journal_lines l
            JOIN journal_entries e ON e.id = l."journalEntryId"
           WHERE e."companyId" = ${companyId}::uuid
             AND e.status IN ('POSTED', 'REVERSED')
             AND e."entryDate" <= ${asOfDate}::timestamp
             AND l."accountId" = ${account.id}::uuid
             ${branchId ? Prisma.sql`AND e."branchId" = ${branchId}::uuid` : Prisma.sql``}
        `),
        // What the movements themselves say the stock is worth. A balance that
        // does not equal its own movements is a difference the ledger check
        // cannot see, because both sides of that check can agree while the
        // movement history says something else.
        this.prisma.$queryRaw<Array<{ net: Prisma.Decimal }>>(Prisma.sql`
          SELECT COALESCE(SUM(CASE WHEN m.direction = 'IN' THEN m."totalCost" ELSE -m."totalCost" END), 0) AS net
            FROM stock_movements m
           WHERE m."companyId" = ${companyId}::uuid
             AND m."movementDate" <= ${asOfDate}::date
             ${branchId ? Prisma.sql`AND m."branchId" = ${branchId}::uuid` : Prisma.sql``}
        `),
      ]);
      const stockValue = new Prisma.Decimal(stock._sum.value ?? 0);
      const ledgerValue = new Prisma.Decimal(ledgerRows[0]?.net ?? 0);
      const movementValue = new Prisma.Decimal(movementRows[0]?.net ?? 0);
      const difference = stockValue.minus(ledgerValue);
      // The balance against its own movements, which is the other half of the
      // question: the books can agree with a balance the movements never built.
      const movementGap = stockValue.minus(movementValue);
      const matched = difference.isZero() && movementGap.isZero();
      const cause = matched
        ? { postings: [], movements: [], mismatches: [] }
        : await this.inventoryCause(companyId, account.id, asOf, branchId);
      // Which item carries the gap. A figure alone sends a person hunting
      // through a year of movements; the item and its two figures do not.
      const itemGaps = matched ? [] : await this.inventoryItemGaps(companyId, asOf, branchId);
      return {
        key: 'inventory',
        status: matched ? 'matched' : 'difference',
        // Stock has no "advances" story: a difference here is never
        // explained away inside this report; it is a posting to find.
        fullyExplained: matched,
        subledger: money(stockValue),
        control: money(ledgerValue),
        difference: money(difference),
        reason: matched
          ? null
          : this.inventoryReason(
              money(difference),
              money(movementGap),
              cause.postings,
              cause.movements,
              itemGaps,
              cause.mismatches,
            ),
        details: {
          controlCode: account.code,
          movementValue: money(movementValue),
          movementGap: money(movementGap),
          postingsWithoutStock: cause.postings,
          movementsWithoutPosting: cause.movements,
        },
      };
    } catch (error) {
      return incomplete('inventory', error);
    }
  }

  /// A party difference, said in words: the control account holds money no
  /// invoice explains, or a party carries a balance the account does not.
  private partyReason(
    key: 'receivables' | 'payables',
    difference: string,
    unexplained: string,
    otherPostings: number,
    otherPostingsTotal: string,
    advances: string,
  ): string | null {
    if (isZero(difference)) return null;
    const side = key === 'receivables' ? 'العملاء' : 'الموردين';
    const parts: string[] = [];
    if (!isZero(unexplained)) {
      parts.push(`فرق غير مفسّر ${unexplained}: قيود على حساب مراقبة ${side} لا يقابلها مستند`);
    }
    if (otherPostings > 0 && !isZero(otherPostingsTotal)) {
      parts.push(`${otherPostings} قيد بمبلغ ${otherPostingsTotal} على حساب المراقبة بدون فاتورة`);
    }
    if (!isZero(advances)) {
      parts.push(`دفعات مقدمة ${advances} محسوبة على الطرف لا على حساب المراقبة`);
    }
    return parts.length === 0 ? `فرق ${difference} بين دفتر ${side} وحساب المراقبة` : parts.join('؛ ');
  }

  /// The postings and the movements that do not face each other: the ledger
  /// entry on the inventory account whose document wrote no movement, and the
  /// movement whose document posted nothing.
  private async inventoryCause(
    companyId: string,
    accountId: string,
    asOf: string,
    branchId?: string,
  ): Promise<{
    postings: Array<{ entryNumber: string; amount: string }>;
    movements: Array<{ reference: string; amount: string }>;
    mismatches: Array<{ reference: string; moved: string; posted: string }>;
  }> {
    const asOfDate = new Date(`${asOf}T23:59:59.999Z`);
    const postings = await this.prisma.$queryRaw<
      Array<{ entryNumber: string; amount: Prisma.Decimal }>
    >(Prisma.sql`
      SELECT e."entryNumber", SUM(l.debit - l.credit) AS amount
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l."journalEntryId"
       WHERE e."companyId" = ${companyId}::uuid
         AND e.status IN ('POSTED', 'REVERSED')
         AND e."entryDate" <= ${asOfDate}::timestamp
         AND l."accountId" = ${accountId}::uuid
         ${branchId ? Prisma.sql`AND e."branchId" = ${branchId}::uuid` : Prisma.sql``}
         AND NOT EXISTS (
           SELECT 1 FROM stock_movements m
            WHERE m."companyId" = e."companyId"
              AND m."referenceId" = e."sourceId")
       GROUP BY e.id, e."entryNumber"
      HAVING SUM(l.debit - l.credit) <> 0
       ORDER BY ABS(SUM(l.debit - l.credit)) DESC
       LIMIT 5`);
    const movements = await this.prisma.$queryRaw<
      Array<{ reference: string | null; amount: Prisma.Decimal }>
    >(Prisma.sql`
      SELECT COALESCE(m."referenceNumber", m."referenceType") AS reference,
             SUM(CASE WHEN m.direction = 'IN' THEN m."totalCost" ELSE -m."totalCost" END) AS amount
        FROM stock_movements m
       WHERE m."companyId" = ${companyId}::uuid
         AND m."movementDate" <= ${asOfDate}::date
         ${branchId ? Prisma.sql`AND m."branchId" = ${branchId}::uuid` : Prisma.sql``}
         AND NOT EXISTS (
           SELECT 1 FROM journal_entries e
            WHERE e."companyId" = m."companyId"
              AND e."sourceId" = m."referenceId"
              AND e.status IN ('POSTED', 'REVERSED'))
       GROUP BY COALESCE(m."referenceNumber", m."referenceType")
      HAVING SUM(CASE WHEN m.direction = 'IN' THEN m."totalCost" ELSE -m."totalCost" END) <> 0
       ORDER BY ABS(SUM(CASE WHEN m.direction = 'IN' THEN m."totalCost" ELSE -m."totalCost" END)) DESC
       LIMIT 5`);
    // A document can be present on both sides and still disagree: the entry
    // moved one figure and the movements moved another. Pairing by source is
    // what catches that, and the pair is what a person has to look at.
    const mismatches = await this.prisma.$queryRaw<
      Array<{ reference: string | null; moved: Prisma.Decimal; posted: Prisma.Decimal }>
    >(Prisma.sql`
      SELECT COALESCE(m."referenceNumber", m."referenceType") AS reference,
             SUM(CASE WHEN m.direction = 'IN' THEN m."totalCost" ELSE -m."totalCost" END) AS moved,
             COALESCE(p.amount, 0) AS posted
        FROM stock_movements m
        LEFT JOIN (
          SELECT e."sourceId" AS source_id, SUM(l.debit - l.credit) AS amount
            FROM journal_lines l
            JOIN journal_entries e ON e.id = l."journalEntryId"
           WHERE e."companyId" = ${companyId}::uuid
             AND e.status IN ('POSTED', 'REVERSED')
             AND e."entryDate" <= ${asOfDate}::timestamp
             AND l."accountId" = ${accountId}::uuid
           GROUP BY e."sourceId"
        ) p ON p.source_id = m."referenceId"
       WHERE m."companyId" = ${companyId}::uuid
         AND m."movementDate" <= ${asOfDate}::date
         ${branchId ? Prisma.sql`AND m."branchId" = ${branchId}::uuid` : Prisma.sql``}
       GROUP BY m."referenceId", COALESCE(m."referenceNumber", m."referenceType"), p.amount
      HAVING SUM(CASE WHEN m.direction = 'IN' THEN m."totalCost" ELSE -m."totalCost" END) <> COALESCE(p.amount, 0)
       ORDER BY ABS(SUM(CASE WHEN m.direction = 'IN' THEN m."totalCost" ELSE -m."totalCost" END) - COALESCE(p.amount, 0)) DESC
       LIMIT 5`);
    return {
      postings: postings.map((row) => ({
        entryNumber: row.entryNumber,
        amount: money(new Prisma.Decimal(row.amount)),
      })),
      movements: movements.map((row) => ({
        reference: row.reference ?? '—',
        amount: money(new Prisma.Decimal(row.amount)),
      })),
      mismatches: mismatches.map((row) => ({
        reference: row.reference ?? '—',
        moved: money(new Prisma.Decimal(row.moved)),
        posted: money(new Prisma.Decimal(row.posted)),
      })),
    };
  }

  /// The items whose balance does not equal the movements that built it, with
  /// both figures, so the report names the shelf instead of only the total.
  private async inventoryItemGaps(
    companyId: string,
    asOf: string,
    branchId?: string,
  ): Promise<Array<{ code: string; balance: string; movements: string }>> {
    const asOfDate = new Date(`${asOf}T23:59:59.999Z`);
    const rows = await this.prisma.$queryRaw<Array<{ code: string; balance: Prisma.Decimal; movements: Prisma.Decimal }>>(Prisma.sql`
      SELECT i.code AS code,
             SUM(b.value) AS balance,
             COALESCE((
               SELECT SUM(CASE WHEN m.direction = 'IN' THEN m."totalCost" ELSE -m."totalCost" END)
                 FROM stock_movements m
                WHERE m."companyId" = ${companyId}::uuid
                  AND m."itemId" = b."itemId"
                  AND m."movementDate" <= ${asOfDate}::date
                  ${branchId ? Prisma.sql`AND m."branchId" = ${branchId}::uuid` : Prisma.sql``}
             ), 0) AS movements
        FROM stock_balances b
        JOIN items i ON i.id = b."itemId"
       WHERE b."companyId" = ${companyId}::uuid
         ${branchId ? Prisma.sql`AND b."branchId" = ${branchId}::uuid` : Prisma.sql``}
       GROUP BY b."itemId", i.code
      HAVING SUM(b.value) <> COALESCE((
               SELECT SUM(CASE WHEN m.direction = 'IN' THEN m."totalCost" ELSE -m."totalCost" END)
                 FROM stock_movements m
                WHERE m."companyId" = ${companyId}::uuid
                  AND m."itemId" = b."itemId"
                  AND m."movementDate" <= ${asOfDate}::date
                  ${branchId ? Prisma.sql`AND m."branchId" = ${branchId}::uuid` : Prisma.sql``}
             ), 0)
       ORDER BY ABS(SUM(b.value) - COALESCE((
               SELECT SUM(CASE WHEN m.direction = 'IN' THEN m."totalCost" ELSE -m."totalCost" END)
                 FROM stock_movements m
                WHERE m."companyId" = ${companyId}::uuid
                  AND m."itemId" = b."itemId"
                  AND m."movementDate" <= ${asOfDate}::date
                  ${branchId ? Prisma.sql`AND m."branchId" = ${branchId}::uuid` : Prisma.sql``}
             ), 0)) DESC
       LIMIT 5
    `);
    return rows.map((row) => ({
      code: row.code,
      balance: money(new Prisma.Decimal(row.balance)),
      movements: money(new Prisma.Decimal(row.movements)),
    }));
  }

  /// A stock difference, said in words: which postings have no movement behind
  /// them and which movements posted nothing. A number alone sends a person
  /// hunting through a year of entries.
  private inventoryReason(
    difference: string,
    movementGap: string,
    postings: Array<{ entryNumber: string; amount: string }>,
    movements: Array<{ reference: string; amount: string }>,
    itemGaps: Array<{ code: string; balance: string; movements: string }> = [],
    mismatches: Array<{ reference: string; moved: string; posted: string }> = [],
  ): string {
    const parts: string[] = [];
    if (!isZero(difference)) {
      parts.push(`فرق ${difference} بين قيمة المخزون وحساب المخزون`);
    }
    if (!isZero(movementGap)) {
      parts.push(
        `فرق ${movementGap} بين رصيد المخزون ومجموع حركاته: الرصيد لا يساوي ما بنته الحركات`,
      );
    }
    if (postings.length > 0) {
      const named = postings
        .map((row) => `قيد ${row.entryNumber} بمبلغ ${row.amount}`)
        .join('، ');
      parts.push(`قيود على حساب المخزون بدون حركة مخزون: ${named}`);
    }
    if (movements.length > 0) {
      const named = movements
        .map((row) => `حركة ${row.reference} بمبلغ ${row.amount}`)
        .join('، ');
      parts.push(`حركات مخزون بدون قيد: ${named}`);
    }
    if (postings.length === 0 && movements.length === 0) {
      parts.push('كل قيد له حركة وكل حركة لها قيد، فالفرق في قيمة الحركة نفسها لا في وجودها');
    }
    if (mismatches.length > 0) {
      const named = mismatches
        .map((row) => `${row.reference} (الحركة ${row.moved}، القيد ${row.posted})`)
        .join('، ');
      parts.push(`مستندات حركتها وقيدها مختلفين: ${named}`);
    }
    if (itemGaps.length > 0) {
      const named = itemGaps
        .map((row) => `${row.code} (رصيد ${row.balance}، حركات ${row.movements})`)
        .join('، ');
      parts.push(`الأصناف اللي عليها فرق: ${named}`);
    }
    return parts.join('؛ ');
  }

  private async fixedAssetsSection(companyId: string, branchId?: string): Promise<Section> {
    try {
      const summary = await this.fixedAssets.summary(companyId, branchId);
      const accountRows = [
        ...summary.assetAccounts,
        ...summary.accumulatedAccounts,
      ];
      const worst = accountRows.reduce(
        (max, row) => {
          const d = new Prisma.Decimal(row.difference).abs();
          return d.greaterThan(max) ? d : max;
        },
        new Prisma.Decimal(0),
      );
      const ledgerBookValue = accountRows
        .filter((_, i) => i < summary.assetAccounts.length)
        .reduce((s, r) => s.plus(r.ledger), new Prisma.Decimal(0))
        .minus(
          summary.accumulatedAccounts.reduce(
            (s, r) => s.plus(r.ledger),
            new Prisma.Decimal(0),
          ),
        );
      const registerBookValue = new Prisma.Decimal(summary.totals.bookValue);
      return {
        key: 'fixedAssets',
        status: worst.isZero() ? 'matched' : 'difference',
        fullyExplained: worst.isZero(),
        subledger: summary.totals.bookValue,
        control: money(ledgerBookValue),
        difference: money(ledgerBookValue.minus(registerBookValue)),
        reason: null,
        details: {
          cost: summary.totals.cost,
          accumulatedDepreciation: summary.totals.accumulatedDepreciation,
          counts: summary.counts,
          accountDifferences: accountRows
            .filter((r) => !isZero(r.difference))
            .map((r) => ({ code: r.code, difference: r.difference })),
        },
      };
    } catch (error) {
      return incomplete('fixedAssets', error);
    }
  }
}
