import { companyDayEnd } from '../../common/time/company-today';
import { strictDay } from '../reports/strict-date';
import { fieldError, fieldErrorsOf } from '../../common/validation/field-errors';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  DEFAULT_PAYMENT_TERM_METHOD,
  PaymentTerm,
  PaymentTermError,
  PaymentTermMethod,
  validatePaymentTerm,
} from './payment-terms';
import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';

const MONEY_SCALE = 4;
export type PartyKind = 'customer' | 'supplier';

type PartyRow = {
  id: string;
  paymentTermDays: number | null;
  companyId: string;
  code: string;
  nameEn: string;
  nameAr: string;
  phone: string | null;
  email: string | null;
  taxNumber: string | null;
  address: string | null;
  creditLimit?: Prisma.Decimal | null;
  salesRepId?: string | null;
  paymentTermMethod?: string | null;
  paymentTermConfig?: unknown;
  isActive: boolean;
  notes: string | null;
  createdAt: Date;
  deletedAt?: Date | null;
};

type PartyModel = {
  findMany(args: { where: object; orderBy?: object; skip?: number; take?: number }): Prisma.PrismaPromise<PartyRow[]>;
  count(args: { where: object }): Prisma.PrismaPromise<number>;
  findFirst(args: { where: object; select?: object }): Prisma.PrismaPromise<PartyRow | null>;
  create(args: { data: object }): Prisma.PrismaPromise<PartyRow>;
  update(args: { where: object; data: object }): Prisma.PrismaPromise<PartyRow>;
};

/**
 * Customers and suppliers differ only in a credit limit, so they share one
 * service and are separated by which table is addressed. Keeping the two code
 * paths identical avoids the classic bug where one learns a fix and the other
 * does not.
 */
@Injectable()
export class PartiesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private model(kind: PartyKind): PartyModel {
    const model = kind === 'customer' ? this.prisma.customer : this.prisma.supplier;
    return model as unknown as PartyModel;
  }

  async findAll(
    companyId: string,
    kind: PartyKind,
    query: {
      q?: string;
      includeInactive?: boolean;
      page?: number;
      pageSize?: number;
      sort?: string;
      dir?: string;
    },
  ) {
    const page = Math.max(query.page ?? 1, 1);
    const pageSize = Math.min(Math.max(query.pageSize ?? 50, 1), 200);

    const where: Prisma.CustomerWhereInput = { companyId, deletedAt: null };
    if (!query.includeInactive) where.isActive = true;
    if (query.q?.trim()) {
      const q = query.q.trim();
      where.OR = [
        { code: { contains: q, mode: 'insensitive' } },
        { nameEn: { contains: q, mode: 'insensitive' } },
        { nameAr: { contains: q } },
        { phone: { contains: q } },
      ];
    }

    const sortField =
      query.sort === 'name'
        ? 'nameEn'
        : query.sort === 'createdAt'
          ? 'createdAt'
          : 'code';
    const direction: 'asc' | 'desc' = query.dir === 'desc' ? 'desc' : 'asc';

    const model = this.model(kind);
    const [items, total] = await this.prisma.$transaction([
      model.findMany({
        where,
        orderBy: { [sortField]: direction },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      model.count({ where }),
    ]);

    return {
      items: items.map((i) => this.toResponse(i)),
      total,
      page,
      pageSize,
    };
  }

  async findOne(companyId: string, kind: PartyKind, id: string) {
    const model = this.model(kind);
    const row = await model.findFirst({ where: { id, companyId, deletedAt: null } });
    if (!row) throw new NotFoundException({ code: kind === 'customer' ? 'CUSTOMER_NOT_FOUND' : 'SUPPLIER_NOT_FOUND', message: `${kind} not found` });
    return this.toResponse(row);
  }

  /// Every voucher that touched this partner's account.
  ///
  /// Normally that is the voucher's own customerId/supplierId. A voucher
  /// written before the API learned to insist on a partner could settle this
  /// partner's invoices while naming nobody, and those invoices were reduced
  /// all the same. The second branch is what keeps such a row on the
  /// statement; `some` makes it one row however many invoices it settled,
  /// because the money moved once.
  private voucherPartyWhere(kind: PartyKind, id: string) {
    return kind === 'customer'
      ? {
          OR: [
            { customerId: id },
            {
              allocations: {
                some: { salesInvoice: { customerId: id, deletedAt: null } },
              },
            },
          ],
        }
      : {
          OR: [
            { supplierId: id },
            {
              allocations: {
                some: { purchaseInvoice: { supplierId: id, deletedAt: null } },
              },
            },
          ],
        };
  }

  /// The same relation, narrowed to the allocations that settled *this*
  /// partner's invoices, so the amounts can be read per partner.
  private voucherAllocationSelect(kind: PartyKind, id: string) {
    return {
      where:
        kind === 'customer'
          ? { salesInvoice: { customerId: id, deletedAt: null } }
          : { purchaseInvoice: { supplierId: id, deletedAt: null } },
      select: { id: true, amount: true },
    } as const;
  }

  /// A voucher on a foreign-currency cash account settles foreign-currency invoices, so its
  /// allocation amounts are in that currency. A statement and a balance run in company
  /// currency, so those allocations are read at what they settled in company currency.
  private async inCompanyCurrency<T extends { allocations: Array<{ id: string; amount: Prisma.Decimal }> }>(
    db: Prisma.TransactionClient | PrismaService,
    companyId: string,
    vouchers: T[],
  ): Promise<T[]> {
    const ids = vouchers.flatMap((v) => v.allocations.map((a) => a.id)).filter((x) => typeof x === 'string');
    if (ids.length === 0) return vouchers;
    const rows = (await db.$queryRaw(Prisma.sql`
      SELECT f."allocationId"::text AS id, f."baseSettled"::text AS base
        FROM voucher_allocation_fx f
        JOIN cash_voucher_allocations a ON a.id = f."allocationId"
        JOIN cash_vouchers v ON v.id = a."voucherId"
       WHERE v."companyId" = ${companyId}::uuid AND f."allocationId" = ANY(${ids}::uuid[])`)) as Array<{ id?: unknown; base?: unknown }>;
    const base = new Map<string, Prisma.Decimal>();
    for (const row of Array.isArray(rows) ? rows : []) {
      if (typeof row.id === 'string' && typeof row.base === 'string') base.set(row.id, new Prisma.Decimal(row.base));
    }
    if (base.size === 0) return vouchers;
    for (const voucher of vouchers) {
      for (const allocation of voucher.allocations) {
        const settled = base.get(allocation.id);
        if (settled) {
          allocation.amount = settled;
          // The voucher's own amount is in the account's foreign currency: statements must
          // read the settled company-currency allocations, not that raw figure.
          (voucher as { settledInCompanyCurrency?: boolean }).settledInCompanyCurrency = true;
        }
      }
    }
    return vouchers;
  }

  private async openingEntries(
    companyId: string,
    kind: PartyKind,
    id: string,
    branchId?: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    return db.$queryRaw<Array<{
      id: string; number: string; date: Date; description: string | null;
      debit: Prisma.Decimal; credit: Prisma.Decimal; type: string;
    }>>(Prisma.sql`
      SELECT document.id, document."documentNumber" AS number, journal."entryDate" AS date,
             line.description,
             CASE WHEN journal."reversalOfId" IS NULL THEN line.debit ELSE line.credit END AS debit,
             CASE WHEN journal."reversalOfId" IS NULL THEN line.credit ELSE line.debit END AS credit,
             CASE WHEN journal."reversalOfId" IS NULL THEN 'OPENING_BALANCE' ELSE 'OPENING_BALANCE_REVERSAL' END AS type
      FROM opening_balance_lines AS line
      JOIN opening_balances AS document ON document.id = line."openingBalanceId"
      JOIN journal_entries AS journal ON journal."companyId" = document."companyId"
        AND (journal.id = document."journalEntryId" OR journal."reversalOfId" = document."journalEntryId")
      WHERE document."companyId" = ${companyId}::uuid
        AND document."deletedAt" IS NULL
        AND document.status IN ('POSTED', 'REVERSED')
        ${branchId ? Prisma.sql`AND document."branchId" = ${branchId}::uuid` : Prisma.sql``}
        AND ${kind === 'customer' ? Prisma.sql`line."customerId"` : Prisma.sql`line."supplierId"`} = ${id}::uuid
    `);
  }

  /**
   * The one place a partner's money position is worked out. The party card, and
   * anything that must agree with it (such as a credit check at posting time),
   * read these figures. Pass a transaction client to read inside it.
   */
  async balanceFigures(
    companyId: string,
    kind: PartyKind,
    id: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    const invoices =
      kind === 'customer'
        ? await db.salesInvoice.findMany({
            where: {
              companyId,
              customerId: id,
              deletedAt: null,
              status: 'POSTED',
              // Both the invoices and the credit notes that came back against
              // them: a return reduces what the partner owes, and leaving it
              // out is how this card used to sit above the statement and the
              // control account by exactly the value of the returns.
              documentType: { in: ['INVOICE', 'CREDIT_NOTE'] },
            },
            select: {
              id: true,
              invoiceNumber: true,
              invoiceDate: true,
              dueDate: true,
              totalAmount: true,
              paidAmount: true,
              documentType: true,
              status: true,
            },
            orderBy: { invoiceDate: 'desc' },
          })
        : await db.purchaseInvoice.findMany({
            where: {
              companyId,
              supplierId: id,
              deletedAt: null,
              status: 'POSTED',
              documentType: { in: ['INVOICE', 'DEBIT_NOTE'] },
            },
            select: {
              id: true,
              invoiceNumber: true,
              invoiceDate: true,
              dueDate: true,
              totalAmount: true,
              paidAmount: true,
              documentType: true,
              status: true,
            },
            orderBy: { invoiceDate: 'desc' },
          });

    const vouchers = await this.inCompanyCurrency(db, companyId, await db.cashVoucher.findMany({
      where: {
        companyId,
        deletedAt: null,
        status: 'POSTED',
        ...this.voucherPartyWhere(kind, id),
      },
      select: {
        id: true,
        voucherNumber: true,
        voucherDate: true,
        kind: true,
        amount: true,
        status: true,
        customerId: true,
        supplierId: true,
        // What each voucher settled. Whatever it did not settle is money on
        // the partner's account, and leaving it out is how a card ends up
        // disagreeing with the statement and with the control account.
        // Narrowed to this partner's invoices: a legacy voucher that names
        // nobody may have settled two partners' invoices, and only the part
        // that settled this one belongs on this card.
        allocations: this.voucherAllocationSelect(kind, id),
      },
      orderBy: { voucherDate: 'desc' },
    }));

    /// A receipt is a customer's money in our hands; a payment to a customer is
    /// a refund and works the other way. For a supplier it is the mirror image.
    /// Everything below that has a direction is read through this one kind.
    const creditKind = kind === 'customer' ? 'RECEIPT' : 'PAYMENT';

    /// The money a voucher moved for this partner. A voucher that names them
    /// moved its whole amount on their account; one that reaches them only
    /// through allocations moved exactly what it settled here, and no more.
    const attributed = (voucher: (typeof vouchers)[number]) => {
      const named =
        kind === 'customer' ? voucher.customerId === id : voucher.supplierId === id;
      if (named && !(voucher as { settledInCompanyCurrency?: boolean }).settledInCompanyCurrency) return voucher.amount;
      return voucher.allocations.reduce(
        (sum, allocation) => sum.plus(allocation.amount),
        new Prisma.Decimal(0),
      );
    };

    /// A return is stored as an invoice with the opposite meaning. Read
    /// through this sign, both kinds of document land on the same balance.
    const signed = (document: { documentType: string; totalAmount: Prisma.Decimal }) =>
      document.documentType === 'CREDIT_NOTE' || document.documentType === 'DEBIT_NOTE'
        ? document.totalAmount.negated()
        : document.totalAmount;

    const totalInvoiced = invoices.reduce(
      (sum, inv) => sum.plus(signed(inv)),
      new Prisma.Decimal(0),
    );
    /// How much the partner's documents have been settled. Positive for both
    /// kinds: for a customer it is what they paid us, for a supplier what we
    /// paid them. A refund in the other direction reduces it.
    const totalPaid = vouchers.reduce(
      (sum, voucher) =>
        voucher.kind === creditKind
          ? sum.plus(attributed(voucher))
          : sum.minus(attributed(voucher)),
      new Prisma.Decimal(0),
    );
    const remaining = (document: { totalAmount: Prisma.Decimal; paidAmount: Prisma.Decimal }) =>
      document.totalAmount.minus(document.paidAmount);
    const outstanding = invoices.reduce(
      (sum, inv) => sum.plus(signed({ ...inv, totalAmount: remaining(inv) })),
      new Prisma.Decimal(0),
    );
    const overdue = invoices
      .filter(
        (inv) =>
          inv.documentType === 'INVOICE' &&
          inv.dueDate &&
          inv.dueDate.getTime() < Date.now() &&
          remaining(inv).isPositive(),
      )
      .reduce((sum, inv) => sum.plus(remaining(inv)), new Prisma.Decimal(0));

    /// Money this partner has with us (a customer receipt) or we have with them
    /// (a supplier payment) that no invoice claimed. It sits on the control
    /// account, so `outstanding` alone is not the balance: the balance is what
    /// is still owed on invoices less what has already been paid on account.
    const onAccount = vouchers.reduce((sum, voucher) => {
      const settled = voucher.allocations.reduce(
        (allocated, allocation) => allocated.plus(allocation.amount),
        new Prisma.Decimal(0),
      );
      const loose = attributed(voucher).minus(settled);
      if (!loose.isPositive()) return sum;
      return voucher.kind === creditKind ? sum.plus(loose) : sum.minus(loose);
    }, new Prisma.Decimal(0));
    /// What the settlements have taken off this partner to date. It is not
    /// money paid: a settlement closes an invoice against an invoice, so it is
    /// counted on its own line instead of hiding inside what was paid in cash.
    const settlements = await this.prisma.partyOffset.findMany({
      where: {
        companyId,
        deletedAt: null,
        status: { in: ['POSTED', 'REVERSED'] },
        ...(kind === 'customer' ? { customerId: id } : { supplierId: id }),
      },
      select: { amount: true, status: true },
    });
    const totalSettled = settlements.reduce(
      // A cancelled settlement nets to nothing: only the ones still standing count.
      (sum, offset) => (offset.status === 'POSTED' ? sum.plus(offset.amount) : sum),
      new Prisma.Decimal(0),
    );
    const openings = await this.openingEntries(companyId, kind, id, undefined, db);
    const openingBalance = openings.reduce(
      (sum, row) => sum.plus(kind === 'customer' ? row.debit.minus(row.credit) : row.credit.minus(row.debit)),
      new Prisma.Decimal(0),
    );
    const netBalance = outstanding.plus(openingBalance).minus(onAccount);
    return { signed, attributed, invoices, vouchers, totalInvoiced, totalPaid, totalSettled, outstanding, overdue, onAccount, openingBalance, netBalance };
  }

  /**
   * The partner's card: how much has been traded, what is still open, and the
   * last documents - everything the list screen shows when a row is opened.
   */
  async summary(companyId: string, kind: PartyKind, id: string) {
    const model = this.model(kind);
    const row = await model.findFirst({ where: { id, companyId, deletedAt: null } });
    if (!row) throw new NotFoundException({ code: kind === 'customer' ? 'CUSTOMER_NOT_FOUND' : 'SUPPLIER_NOT_FOUND', message: `${kind} not found` });

    const { signed, attributed, invoices, vouchers, totalInvoiced, totalPaid, totalSettled, outstanding, overdue, onAccount, openingBalance, netBalance } =
      await this.balanceFigures(companyId, kind, id);

    const recentDocuments = [
      ...invoices.slice(0, 5).map((inv) => ({
        // The kind a reader taps: a return opens the return dialog, not an
        // invoice dialog that would hunt for an invoice it cannot find.
        kind:
          inv.documentType === 'CREDIT_NOTE'
            ? 'CREDIT_NOTE'
            : inv.documentType === 'DEBIT_NOTE'
              ? 'DEBIT_NOTE'
              : kind === 'customer'
                ? 'SALES_INVOICE'
                : 'PURCHASE_INVOICE',
        id: inv.id,
        number: inv.invoiceNumber,
        date: inv.invoiceDate.toISOString().slice(0, 10),
        amount: signed(inv).toFixed(MONEY_SCALE),
        status: inv.status,
      })),
      ...vouchers.slice(0, 5).map((voucher) => ({
        kind: voucher.kind === 'RECEIPT' ? 'CASH_RECEIPT' : 'CASH_PAYMENT',
        id: voucher.id,
        number: voucher.voucherNumber,
        date: voucher.voucherDate.toISOString().slice(0, 10),
        amount: attributed(voucher).toFixed(MONEY_SCALE),
        status: voucher.status,
      })),
    ]
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
      .slice(0, 8);

    return {
      party: this.toResponse(row),
      totals: {
        invoiced: totalInvoiced.toFixed(MONEY_SCALE),
        // Cash and credit notes only: a settlement is not a payment and the
        // reader sees it on its own line.
        paid: totalPaid.toFixed(MONEY_SCALE),
        settled: totalSettled.toFixed(MONEY_SCALE),
        outstanding: outstanding.plus(openingBalance).toFixed(MONEY_SCALE),
        openingBalance: openingBalance.toFixed(MONEY_SCALE),
        /// Positive when the partner has left money with us (a customer
        /// credit or a supplier prepayment). Kept separate from `outstanding`
        /// so a reader can see both what is unpaid and what is already paid.
        onAccount: onAccount.toFixed(MONEY_SCALE),
        /// outstanding - onAccount: the figure the statement closes on and the
        /// one the control account carries.
        netBalance: netBalance.toFixed(MONEY_SCALE),
        overdue: overdue.toFixed(MONEY_SCALE),
        // Documents, not rows: the tile says "invoices", so a return counted
        // here would overstate how many there were.
        invoices: invoices.filter((inv) => inv.documentType === 'INVOICE').length,
        vouchers: vouchers.length,
        lastActivity:
          recentDocuments.length > 0 ? recentDocuments[0].date : null,
      },
      recentDocuments,
    };
  }

  /**
   * Statement of account (كشف حساب): every movement in the period with a
   * running balance, plus the opening balance from everything before it.
   *
   * For a customer, an invoice is a debit (they owe more) and a receipt is a
   * credit (they paid). For a supplier it is the other way round: a purchase
   * invoice is a credit (we owe more) and a payment is a debit.
   */
  async statement(
    companyId: string,
    kind: PartyKind,
    id: string,
    query: { from?: string; to?: string; branchId?: string },
  ) {
    const model = this.model(kind);
    const row = await model.findFirst({ where: { id, companyId, deletedAt: null } });
    if (!row) throw new NotFoundException({ code: kind === 'customer' ? 'CUSTOMER_NOT_FOUND' : 'SUPPLIER_NOT_FOUND', message: `${kind} not found` });

    // A read that defaults to "now" must default to the company's own day: at 22:32 UTC a Cairo
    // company is already on the next calendar day, and the documents posted for that day carry it.
    const to = query.to ? strictDay(query.to, 'to', true) : await companyDayEnd(this.prisma as never, companyId);
    const from = query.from ? strictDay(query.from, 'from', false) : new Date(0);
    if (from > to) {
      throw new BadRequestException({ code: 'DATE_RANGE_REVERSED', message: '"from" must not be after "to"' });
    }

    const invoiceWhere = {
      companyId,
      deletedAt: null,
      status: 'POSTED',
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(kind === 'customer' ? { customerId: id } : { supplierId: id }),
    } as const;

    const [invoices, offsets, vouchersRaw] = await Promise.all([
      kind === 'customer'
        ? this.prisma.salesInvoice.findMany({
            where: invoiceWhere,
            select: {
              id: true,
              invoiceNumber: true,
              invoiceDate: true,
              totalAmount: true,
              paidAmount: true,
              cashAccountId: true,
              documentType: true,
              status: true,
              notes: true,
            },
            orderBy: { invoiceDate: 'asc' },
          })
        : this.prisma.purchaseInvoice.findMany({
            where: invoiceWhere,
            select: {
              id: true,
              invoiceNumber: true,
              invoiceDate: true,
              totalAmount: true,
              paidAmount: true,
              cashAccountId: true,
              documentType: true,
              status: true,
              notes: true,
            },
            orderBy: { invoiceDate: 'asc' },
          }),
      // A settlement between this partner and itself is a movement on the statement
      // like any other: it lowers what a customer owes and what we owe a supplier.
      this.prisma.partyOffset.findMany({
        where: {
          companyId,
          deletedAt: null,
          // A cancelled settlement still happened, so it stays on the statement with
          // the mirror entry that cancelled it - the same way the journal keeps both.
          status: { in: ['POSTED', 'REVERSED'] },
          ...(query.branchId ? { branchId: query.branchId } : {}),
          ...(kind === 'customer' ? { customerId: id } : { supplierId: id }),
        },
        select: {
          id: true,
          offsetNumber: true,
          offsetDate: true,
          amount: true,
          reference: true,
          notes: true,
          status: true,
          journalEntryId: true,
        },
        orderBy: { offsetDate: 'asc' },
      }),
      this.prisma.cashVoucher.findMany({
        where: {
          companyId,
          deletedAt: null,
          status: 'POSTED',
          ...(query.branchId ? { branchId: query.branchId } : {}),
          ...this.voucherPartyWhere(kind, id),
        },
        select: {
          id: true,
          voucherNumber: true,
          voucherDate: true,
          kind: true,
          amount: true,
          description: true,
          status: true,
          customerId: true,
          supplierId: true,
          // Only the allocations that settled this partner's invoices; see
          // voucherAllocationSelect.
          allocations: this.voucherAllocationSelect(kind, id),
        },
        orderBy: { voucherDate: 'asc' },
      }),
    ]);
    const vouchers = await this.inCompanyCurrency(this.prisma, companyId, vouchersRaw);

    type Entry = {
      date: Date;
      type: string;
      id: string;
      number: string;
      description: string;
      debit: Prisma.Decimal;
      credit: Prisma.Decimal;
      /// Only posted documents reach a statement, and the status travels with
      /// the row so a printed sheet says so on its face.
      status: string;
    };
    const openings = await this.openingEntries(companyId, kind, id, query.branchId);
    const all: Entry[] = openings.map((row) => ({
      ...row, description: row.description ?? '', status: 'POSTED',
    }));
    for (const invoice of invoices) {
      const isReturn = invoice.documentType !== 'INVOICE';
      const amount = invoice.totalAmount;
      const debit =
        kind === 'customer'
          ? isReturn
            ? new Prisma.Decimal(0)
            : amount
          : isReturn
            ? amount
            : new Prisma.Decimal(0);
      const credit =
        kind === 'customer'
          ? isReturn
            ? amount
            : new Prisma.Decimal(0)
          : isReturn
            ? new Prisma.Decimal(0)
            : amount;
      all.push({
        date: invoice.invoiceDate,
        type: isReturn
          ? kind === 'customer'
            ? 'CREDIT_NOTE'
            : 'DEBIT_NOTE'
          : kind === 'customer'
            ? 'SALES_INVOICE'
            : 'PURCHASE_INVOICE',
        id: invoice.id,
        number: invoice.invoiceNumber,
        description: invoice.notes ?? '',
        debit,
        credit,
        status: invoice.status,
      });

      // A «كاش» invoice settles in the entry that posts it: the box is debited
      // and this partner credited in the same posting. The statement prints
      // that movement beside the document, so a page that shows the invoice
      // also shows it was paid - and the closing balance is zero instead of a
      // debt nobody ever owed.
      const paidWithTheInvoice =
        invoice.cashAccountId && invoice.documentType === 'INVOICE'
          ? invoice.paidAmount
          : new Prisma.Decimal(0);
      if (paidWithTheInvoice.greaterThan(0)) {
        const isReceipt = kind === 'customer';
        all.push({
          date: invoice.invoiceDate,
          // The same type a receipt or payment voucher writes: the summary
          // line «المسدَّد» counts it without a second kind of money.
          type: isReceipt ? 'CASH_RECEIPT' : 'CASH_PAYMENT',
          id: `${invoice.id}-cash`,
          number: invoice.invoiceNumber,
          description: 'سداد فوري مع الفاتورة / Paid with the invoice',
          debit: isReceipt ? new Prisma.Decimal(0) : paidWithTheInvoice,
          credit: isReceipt ? paidWithTheInvoice : new Prisma.Decimal(0),
          status: invoice.status,
        });
      }
    }
    // A cancelled settlement is mirrored by a journal entry, and that entry carries the
    // date the cancellation happened. The statement reads it so the offset and its
    // cancellation both stand on the page instead of the line quietly disappearing.
    const reversedEntryIds = offsets
      .filter((offset) => offset.status === 'REVERSED' && offset.journalEntryId)
      .map((offset) => offset.journalEntryId as string);
    const mirrors = reversedEntryIds.length
      ? await this.prisma.journalEntry.findMany({
          where: { companyId, reversalOfId: { in: reversedEntryIds } },
          select: { entryNumber: true, entryDate: true, reversalOfId: true },
        })
      : [];
    const mirrorOf = new Map(mirrors.map((row) => [row.reversalOfId as string, row]));
    for (const offset of offsets) {
      // The settlement posts Dr payables / Cr receivables, so it credits a customer's
      // statement and debits a supplier's - the same side the ledger moved.
      const amount = offset.amount;
      const debit = kind === 'supplier' ? amount : new Prisma.Decimal(0);
      const credit = kind === 'customer' ? amount : new Prisma.Decimal(0);
      all.push({
        date: offset.offsetDate,
        type: 'PARTY_OFFSET',
        id: offset.id,
        number: offset.offsetNumber,
        // The reference the shop wrote on the voucher and the note beside it both
        // travel to the statement, so the page names the paper the settlement was
        // typed from instead of only a number the program made up.
        description: [offset.reference?.trim(), offset.notes?.trim()]
          .filter((part): part is string => !!part)
          .join(' - '),
        debit,
        credit,
        status: offset.status,
      });
      if (offset.status !== 'REVERSED') continue;
      const mirror = offset.journalEntryId ? mirrorOf.get(offset.journalEntryId) : undefined;
      all.push({
        date: mirror?.entryDate ?? offset.offsetDate,
        type: 'PARTY_OFFSET_REVERSAL',
        id: `${offset.id}-reversal`,
        number: mirror?.entryNumber ?? offset.offsetNumber,
        description: `عكس مقاصة ${offset.offsetNumber}`,
        debit: credit,
        credit: debit,
        status: 'POSTED',
      });
    }
    for (const voucher of vouchers) {
      // The ledger moves the party's account the same way for both kinds of
      // partner: a receipt credits them (they paid / we received), a payment
      // debits them (we paid / they received). See the voucher posting.
      const isReceipt = voucher.kind === 'RECEIPT';
      const named = kind === 'customer' ? voucher.customerId === id : voucher.supplierId === id;
      const amount = named && !(voucher as { settledInCompanyCurrency?: boolean }).settledInCompanyCurrency
        ? voucher.amount
        : voucher.allocations.reduce(
            (sum, allocation) => sum.plus(allocation.amount),
            new Prisma.Decimal(0),
          );
      // A legacy voucher that names nobody is on the statement for the part
      // that settled this partner's invoices. If that part is nothing, there
      // is no movement to print.
      if (!amount.isPositive()) continue;
      const debit = isReceipt ? new Prisma.Decimal(0) : amount;
      const credit = isReceipt ? amount : new Prisma.Decimal(0);
      all.push({
        date: voucher.voucherDate,
        type: isReceipt ? 'CASH_RECEIPT' : 'CASH_PAYMENT',
        id: voucher.id,
        number: voucher.voucherNumber,
        description: voucher.description ?? '',
        debit,
        credit,
        status: voucher.status,
      });
    }
    // Two documents can share a day, and the order they come back in decides
    // the running balance line by line. Without a tiebreaker the same
    // statement could print two different ways, so equal dates fall back to
    // the document number and then to the id.
    all.sort(
      (a, b) =>
        a.date.getTime() - b.date.getTime() ||
        a.number.localeCompare(b.number) ||
        a.id.localeCompare(b.id),
    );

    // Everything before the period is the opening balance; Decimal is
    // immutable, so it is one explicit sum.
    const openingBalance = all
      .filter((entry) => entry.date.getTime() < from.getTime())
      .reduce((sum, entry) => sum.plus(entry.debit).minus(entry.credit), new Prisma.Decimal(0));

    const period = all.filter(
      (entry) =>
        entry.date.getTime() >= from.getTime() && entry.date.getTime() <= to.getTime(),
    );

    let running = openingBalance;
    const rows = period.map((entry) => {
      running = running.plus(entry.debit).minus(entry.credit);
      return {
        date: entry.date.toISOString().slice(0, 10),
        type: entry.type,
        id: entry.id,
        number: entry.number,
        description: entry.description,
        status: entry.status,
        debit: entry.debit.toFixed(MONEY_SCALE),
        credit: entry.credit.toFixed(MONEY_SCALE),
        balance: running.toFixed(MONEY_SCALE),
      };
    });

    const totalDebit = period.reduce((sum, entry) => sum.plus(entry.debit), new Prisma.Decimal(0));
    const totalCredit = period.reduce((sum, entry) => sum.plus(entry.credit), new Prisma.Decimal(0));

    // What moved the balance, split by what moved it. A settlement is not a
    // payment: it closes invoices against invoices, so it gets its own figure
    // instead of leaving «المسدَّد» at zero beside a balance that fell.
    const raises = (entry: { type: string; debit: Prisma.Decimal; credit: Prisma.Decimal }) =>
      kind === 'customer' ? entry.debit.minus(entry.credit) : entry.credit.minus(entry.debit);
    const sumOf = (types: string[], sign: 1 | -1) =>
      period
        .filter((entry) => types.includes(entry.type))
        .reduce((sum, entry) => sum.plus(raises(entry).mul(sign)), new Prisma.Decimal(0));
    const periodInvoiced = sumOf(
      ['SALES_INVOICE', 'PURCHASE_INVOICE', 'CREDIT_NOTE', 'DEBIT_NOTE'],
      1,
    );
    const periodPaid = sumOf(['CASH_RECEIPT', 'CASH_PAYMENT'], -1);
    const periodSettled = sumOf(['PARTY_OFFSET', 'PARTY_OFFSET_REVERSAL'], -1);

    return {
      party: this.toResponse(row),
      from: from.toISOString().slice(0, 10),
      to: to.toISOString().slice(0, 10),
      openingBalance: openingBalance.toFixed(MONEY_SCALE),
      totalDebit: totalDebit.toFixed(MONEY_SCALE),
      totalCredit: totalCredit.toFixed(MONEY_SCALE),
      totals: {
        invoiced: periodInvoiced.toFixed(MONEY_SCALE),
        paid: periodPaid.toFixed(MONEY_SCALE),
        settled: periodSettled.toFixed(MONEY_SCALE),
        closingBalance: running.toFixed(MONEY_SCALE),
      },
      closingBalance: running.toFixed(MONEY_SCALE),
      rows,
    };
  }

  async create(
    companyId: string,
    userId: string,
    kind: PartyKind,
    body: object,
  ) {
    const dto = body as Record<string, unknown>;
    const code = String(dto.code ?? '').trim();
    if (!code) throw fieldError('code', 'هذا الحقل مطلوب');

    const nameEn = String(dto.nameEn ?? '').trim();
    const nameAr = String(dto.nameAr ?? '').trim();
    if (!nameEn && !nameAr) throw fieldErrorsOf({ nameAr: 'اكتب الاسم بالعربية أو بالإنجليزية', nameEn: 'اكتب الاسم بالعربية أو بالإنجليزية' });

    const model = this.model(kind);
    const existing = await model.findFirst({
      where: { companyId, code },
      select: { id: true, deletedAt: true },
    });
    // A deleted party keeps its code: the unique index holds it so old documents and the audit
    // trail always point to one party. Reusing it would fail at save with a raw database error.
    if (existing && existing.deletedAt) {
      throw new ConflictException({ code: kind === 'customer' ? 'CUSTOMER_CODE_RETIRED' : 'SUPPLIER_CODE_RETIRED', message: `${kind} code ${code} belonged to a deleted ${kind}`, params: { code: code } });
    }
    if (existing && !existing.deletedAt) {
      throw new ConflictException({ code: kind === 'customer' ? 'CUSTOMER_CODE_TAKEN' : 'SUPPLIER_CODE_TAKEN', message: `${kind} code ${code} is already used`, params: { code: code } });
    }

    const data: Record<string, unknown> = {
      companyId,
      code,
      nameEn: nameEn || nameAr,
      nameAr: nameAr || nameEn,
      phone: (dto.phone as string) ?? null,
      email: (dto.email as string) ?? null,
      taxNumber: (dto.taxNumber as string) ?? null,
      address: (dto.address as string) ?? null,
      notes: (dto.notes as string) ?? null,
      paymentTermDays: this.paymentTerm(dto.paymentTermDays),
      createdBy: userId,
      updatedBy: userId,
    };
    if (kind === 'customer' && dto.creditLimit !== undefined) {
      data.creditLimit = this.money(dto.creditLimit, 'creditLimit');
    }
    if (kind === 'customer' && dto.salesRepId !== undefined) {
      data.salesRepId = await this.repFor(companyId, dto.salesRepId);
    }
    let chosenMethod: string | null = null;
    if (kind === 'customer') {
      const method = (dto.paymentTermMethod as string | undefined) ?? (await this.lastTermMethod(companyId));
      const term = this.checkedTerm(method, data.paymentTermDays as number, dto.paymentTermConfig);
      data.paymentTermMethod = term.method;
      data.paymentTermConfig = term.config ?? Prisma.DbNull;
      chosenMethod = term.method;
    }

    const created = await model.create({ data });
    if (chosenMethod) await this.rememberTermMethod(companyId, userId, chosenMethod);

    await this.audit.record({
      companyId,
      userId,
      action: 'CREATE',
      entity: kind === 'customer' ? 'customers' : 'suppliers',
      entityId: created.id,
      after: { code: created.code, nameEn: created.nameEn },
    });

    return this.toResponse(created);
  }

  async update(
    companyId: string,
    userId: string,
    kind: PartyKind,
    id: string,
    body: object,
  ) {
    const dto = body as Record<string, unknown>;
    const model = this.model(kind);
    const before = await model.findFirst({ where: { id, companyId, deletedAt: null } });
    if (!before) throw new NotFoundException({ code: kind === 'customer' ? 'CUSTOMER_NOT_FOUND' : 'SUPPLIER_NOT_FOUND', message: `${kind} not found` });
    if (dto.nameEn !== undefined || dto.nameAr !== undefined) {
      const nameEn = String(dto.nameEn ?? '').trim() || before.nameEn.trim();
      const nameAr = String(dto.nameAr ?? '').trim() || before.nameAr.trim();
      if (!nameEn && !nameAr) throw fieldErrorsOf({ nameAr: 'اكتب الاسم بالعربية أو بالإنجليزية', nameEn: 'اكتب الاسم بالعربية أو بالإنجليزية' });
      dto.nameEn = nameEn || nameAr;
      dto.nameAr = nameAr || nameEn;
    }

    const data: Record<string, unknown> = { updatedBy: userId };
    for (const key of [
      'nameEn',
      'nameAr',
      'phone',
      'email',
      'taxNumber',
      'address',
      'notes',
      'isActive',
    ]) {
      if (dto[key] !== undefined) data[key] = dto[key];
    }
    if (kind === 'customer' && dto.creditLimit !== undefined) {
      data.creditLimit = this.money(dto.creditLimit, 'creditLimit');
    }
    if (kind === 'customer' && dto.salesRepId !== undefined) {
      data.salesRepId = await this.repFor(companyId, dto.salesRepId);
    }
    if (dto.paymentTermDays !== undefined) {
      data.paymentTermDays = this.paymentTerm(dto.paymentTermDays);
    }
    let chosenMethod: string | null = null;
    if (
      kind === 'customer' &&
      (dto.paymentTermMethod !== undefined || dto.paymentTermConfig !== undefined || dto.paymentTermDays !== undefined)
    ) {
      const current = (await model.findFirst({ where: { id, companyId, deletedAt: null } })) as PartyRow | null;
      const method = (dto.paymentTermMethod as string | undefined) ?? current?.paymentTermMethod ?? DEFAULT_PAYMENT_TERM_METHOD;
      const days = (data.paymentTermDays as number | undefined) ?? current?.paymentTermDays ?? 0;
      const config = dto.paymentTermConfig !== undefined ? dto.paymentTermConfig : dto.paymentTermMethod !== undefined ? undefined : current?.paymentTermConfig;
      const term = this.checkedTerm(method, days, config);
      data.paymentTermMethod = term.method;
      data.paymentTermConfig = term.config ?? Prisma.DbNull;
      if (dto.paymentTermMethod !== undefined) chosenMethod = term.method;
    }

    const updated = await model.update({ where: { id }, data });
    if (chosenMethod) await this.rememberTermMethod(companyId, userId, chosenMethod);

    await this.audit.record({
      companyId,
      userId,
      action: 'UPDATE',
      entity: kind === 'customer' ? 'customers' : 'suppliers',
      entityId: id,
      before: { nameEn: before.nameEn, isActive: before.isActive, ...this.creditFigures(kind, before) },
      after: { nameEn: updated.nameEn, isActive: updated.isActive, ...this.creditFigures(kind, updated) },
    });

    return this.toResponse(updated);
  }

  /** The credit figures of a customer, so a change to the limit is traceable to whoever made it. */
  private creditFigures(kind: PartyKind, row: unknown): Record<string, string | number | null> {
    if (kind !== 'customer') return {};
    const r = row as { creditLimit?: { toString(): string } | null; paymentTermDays?: number | null };
    return { creditLimit: r.creditLimit == null ? null : r.creditLimit.toString(), paymentTermDays: r.paymentTermDays ?? null };
  }

  /**
   * Deactivates rather than deletes. A partner that has been invoiced must
   * stay readable forever, otherwise old documents lose their counterparty.
   */
  async deactivate(
    companyId: string,
    userId: string,
    kind: PartyKind,
    id: string,
  ) {
    const model = this.model(kind);
    const row = await model.findFirst({ where: { id, companyId, deletedAt: null } });
    if (!row) throw new NotFoundException({ code: kind === 'customer' ? 'CUSTOMER_NOT_FOUND' : 'SUPPLIER_NOT_FOUND', message: `${kind} not found` });
    if (!row.isActive) return this.toResponse(row);

    const updated = await model.update({
      where: { id },
      data: { isActive: false, updatedBy: userId },
    });

    await this.audit.record({
      companyId,
      userId,
      action: 'DEACTIVATE',
      entity: kind === 'customer' ? 'customers' : 'suppliers',
      entityId: id,
      before: { isActive: true },
      after: { isActive: false },
    });

    return this.toResponse(updated);
  }

  /// Payment terms are whole days. They are validated here as well as in the
  /// DTO because the service is also called from the import path.
  private paymentTerm(value: unknown): number {
    if (value === undefined || value === null || value === '') return 0;
    const days = Number(value);
    if (!Number.isInteger(days) || days < 0 || days > 3650) {
      throw fieldError('paymentTermDays', 'القيمة يجب أن تكون رقمًا صحيحًا بين 0 و3650');
    }
    return days;
  }

  private checkedTerm(method: string, days: number, config: unknown): PaymentTerm {
    try {
      return validatePaymentTerm({
        method: method as PaymentTermMethod,
        days,
        config: (config ?? null) as PaymentTerm['config'],
      });
    } catch (error) {
      if (error instanceof PaymentTermError) {
        throw fieldError(error.field.startsWith('payment') ? error.field : 'paymentTermMethod', error.message);
      }
      throw error;
    }
  }

  /** The method the company chose for its last customer, for the next new one. */
  async lastTermMethod(companyId: string): Promise<string> {
    const rows = await this.prisma.$queryRaw<Array<{ m: string | null }>>(Prisma.sql`
      SELECT "lastPaymentTermMethod" AS m FROM company_settings WHERE "companyId" = ${companyId}::uuid`);
    return rows[0]?.m ?? DEFAULT_PAYMENT_TERM_METHOD;
  }

  async termDefaults(companyId: string) {
    return { paymentTermMethod: await this.lastTermMethod(companyId) };
  }

  private async rememberTermMethod(companyId: string, userId: string, method: string) {
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO company_settings ("companyId", "lastPaymentTermMethod", "updatedAt", "updatedBy")
      VALUES (${companyId}::uuid, ${method}, now(), ${userId}::uuid)
      ON CONFLICT ("companyId") DO UPDATE SET "lastPaymentTermMethod" = EXCLUDED."lastPaymentTermMethod"`);
  }

  private money(value: unknown, field: string): Prisma.Decimal {
    let d: Prisma.Decimal;
    try {
      d = new Prisma.Decimal(String(value)).toDecimalPlaces(MONEY_SCALE);
    } catch {
      throw fieldError(field, 'القيمة يجب أن تكون رقمًا');
    }
    if (!d.isFinite()) throw fieldError(field, 'القيمة يجب أن تكون رقمًا');
    if (d.isNegative()) throw fieldError(field, 'القيمة يجب ألا تقل عن 0');
    return d;
  }

  /// The rep a customer is put under: an active rep of this company, or none.
  private async repFor(companyId: string, value: unknown): Promise<string | null> {
    const raw = value === null || value === undefined ? '' : String(value).trim();
    if (!raw) return null;
    const [rep] = await this.prisma.$queryRaw<{ id: string; active: boolean }[]>(Prisma.sql`
      SELECT id, active FROM sales_reps WHERE id = ${raw}::uuid AND "companyId" = ${companyId}::uuid`);
    if (!rep) throw fieldErrorsOf({ salesRepId: 'هذا المندوب غير موجود' });
    if (!rep.active) throw fieldErrorsOf({ salesRepId: 'هذا المندوب متوقف' });
    return rep.id;
  }

  private toResponse(row: PartyRow) {
    return {
      id: row.id,
      paymentTermDays: row.paymentTermDays ?? 0,
      paymentTermMethod: row.paymentTermMethod ?? DEFAULT_PAYMENT_TERM_METHOD,
      paymentTermConfig: row.paymentTermConfig ?? null,
      companyId: row.companyId,
      code: row.code,
      nameEn: row.nameEn,
      nameAr: row.nameAr,
      phone: row.phone,
      email: row.email,
      taxNumber: row.taxNumber,
      address: row.address,
      creditLimit:
        row.creditLimit !== undefined && row.creditLimit !== null
          ? row.creditLimit.toFixed(MONEY_SCALE)
          : undefined,
      salesRepId: row.salesRepId ?? null,
      isActive: row.isActive,
      notes: row.notes,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
