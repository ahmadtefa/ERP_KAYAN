import { companyDayEnd } from '../../common/time/company-today';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InvoiceStatus, Prisma } from '@prisma/client';

import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { AccountMapService } from '../accounting/account-map.service';
import { DocumentNumberService } from '../accounting/document-number.service';
import { PostingService } from '../accounting/posting.service';

const SCALE = 4;

export interface CreatePartyOffsetDto {
  customerId: string;
  supplierId: string;
  offsetDate: string;
  amount: string;
  reference?: string | null;
  notes?: string | null;
  branchId?: string | null;
}

type Side = 'SALES' | 'PURCHASE';

/// One firm kept as a customer and as a supplier, settled against itself.
///
/// The document posts Dr payables / Cr receivables for one amount and marks the
/// invoices it settles as paid, oldest first, so the aging buckets keep telling
/// the truth and the two control accounts agree with the two subledgers. A
/// posted settlement is never edited: cancelling it mirrors the entry and gives
/// the invoices their open amount back.
@Injectable()
export class PartyOffsetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly numbers: DocumentNumberService,
    private readonly posting: PostingService,
    private readonly accounts: AccountMapService,
    private readonly audit: AuditService,
  ) {}

  async list(companyId: string, query: { from?: string; to?: string; customerId?: string; supplierId?: string } = {}) {
    const where: Prisma.PartyOffsetWhereInput = { companyId, deletedAt: null };
    if (query.customerId) where.customerId = query.customerId;
    if (query.supplierId) where.supplierId = query.supplierId;
    if (query.from || query.to) {
      where.offsetDate = {
        ...(query.from ? { gte: new Date(`${query.from.slice(0, 10)}T00:00:00.000Z`) } : {}),
        ...(query.to ? { lte: new Date(`${query.to.slice(0, 10)}T00:00:00.000Z`) } : {}),
      };
    }
    const rows = await this.prisma.partyOffset.findMany({
      where,
      orderBy: [{ offsetDate: 'desc' }, { offsetNumber: 'desc' }],
      take: 500,
      include: { lines: true },
    });
    // The names travel with the list: a row that only carries ids makes the screen
    // show a settlement nobody can recognise. The settlement table holds no
    // relation to the two parties, so the names are read in one pass beside it.
    const customerIds = [...new Set(rows.map((row) => row.customerId))];
    const supplierIds = [...new Set(rows.map((row) => row.supplierId))];
    const [customers, suppliers] = await Promise.all([
      customerIds.length
        ? this.prisma.customer.findMany({
            where: { companyId, id: { in: customerIds } },
            select: { id: true, code: true, nameAr: true, nameEn: true },
          })
        : [],
      supplierIds.length
        ? this.prisma.supplier.findMany({
            where: { companyId, id: { in: supplierIds } },
            select: { id: true, code: true, nameAr: true, nameEn: true },
          })
        : [],
    ]);
    const customerOf = new Map(customers.map((row) => [row.id, row]));
    const supplierOf = new Map(suppliers.map((row) => [row.id, row]));
    // The list answers the shape every other collection answers ({items, total}):
    // a client that reads {items} would otherwise show an empty list while the
    // settlements sit there, which is exactly what a person sees as "no
    // settlements yet" right after posting one.
    return {
      items: rows.map((row) => ({
        id: row.id,
        offsetNumber: row.offsetNumber,
        offsetDate: row.offsetDate.toISOString().slice(0, 10),
        customerId: row.customerId,
        supplierId: row.supplierId,
        customerCode: customerOf.get(row.customerId)?.code ?? null,
        customerName: customerOf.get(row.customerId)?.nameAr || customerOf.get(row.customerId)?.nameEn || null,
        supplierCode: supplierOf.get(row.supplierId)?.code ?? null,
        supplierName: supplierOf.get(row.supplierId)?.nameAr || supplierOf.get(row.supplierId)?.nameEn || null,
        amount: new Prisma.Decimal(row.amount).toFixed(SCALE),
        currency: row.currency,
        reference: row.reference,
        notes: row.notes,
        status: row.status.toLowerCase(),
        journalEntryId: row.journalEntryId,
        lines: row.lines.length,
      })),
      total: rows.length,
    };
  }

  /// What the two sides still hold for this pair, and what the settlement may
  /// take: the smaller of the two, never the sum.
  async preview(companyId: string, query: { customerId: string; supplierId: string; asOf?: string }) {
    const asOf = query.asOf
      ? new Date(`${query.asOf.slice(0, 10)}T23:59:59.999Z`)
      : await companyDayEnd(this.prisma as never, companyId);
    const [customerOpen, supplierOpen, customerDocuments, supplierDocuments] = await Promise.all([
      this.openOf(this.prisma as never, companyId, 'SALES', query.customerId, asOf),
      this.openOf(this.prisma as never, companyId, 'PURCHASE', query.supplierId, asOf),
      this.openDocuments(companyId, 'SALES', query.customerId, asOf),
      this.openDocuments(companyId, 'PURCHASE', query.supplierId, asOf),
    ]);
    return {
      asOf: asOf.toISOString().slice(0, 10),
      // The documents the settlement will mark paid, oldest first, so the screen can
      // show what the money is going against instead of only a total.
      customerDocuments,
      supplierDocuments,
      // What the balance reports and the aging show, notes and all.
      customerOpen: customerOpen.net.toFixed(SCALE),
      supplierOpen: supplierOpen.net.toFixed(SCALE),
      // What an invoice can still take. Never more than the net, so a note the
      // party holds never lets the settlement overshoot its own balance.
      customerSettleable: customerOpen.invoices.toFixed(SCALE),
      supplierSettleable: supplierOpen.invoices.toFixed(SCALE),
      settleable: Prisma.Decimal.min(customerOpen.net, supplierOpen.net).toFixed(SCALE),
    };
  }

  async findOne(companyId: string, id: string) {
    const row = await this.prisma.partyOffset.findFirst({
      where: { id, companyId, deletedAt: null },
      include: { lines: true },
    });
    if (!row) {
      throw new NotFoundException({ code: 'PARTY_OFFSET_MISSING', message: 'المقاصة غير موجودة. / The settlement does not exist.' });
    }
    return {
      id: row.id,
      offsetNumber: row.offsetNumber,
      offsetDate: row.offsetDate.toISOString().slice(0, 10),
      customerId: row.customerId,
      supplierId: row.supplierId,
      amount: new Prisma.Decimal(row.amount).toFixed(SCALE),
      currency: row.currency,
      reference: row.reference,
      notes: row.notes,
      status: row.status.toLowerCase(),
      journalEntryId: row.journalEntryId,
      lines: row.lines.map((line) => ({
        side: line.side.toLowerCase(),
        invoiceId: line.invoiceId,
        amount: new Prisma.Decimal(line.amount).toFixed(SCALE),
      })),
    };
  }

  async create(companyId: string, userId: string, dto: CreatePartyOffsetDto) {
    const amount = this.money(dto.amount, 'amount');
    if (!amount.greaterThan(0)) {
      throw new BadRequestException({ code: 'PARTY_OFFSET_AMOUNT_INVALID', message: 'المبلغ لازم يكون أكبر من صفر. / The amount must be more than zero.' });
    }
    const day = this.day(dto.offsetDate, 'offsetDate');
    const [customer, supplier] = await Promise.all([
      this.prisma.customer.findFirst({ where: { id: dto.customerId, companyId, deletedAt: null }, select: { id: true } }),
      this.prisma.supplier.findFirst({ where: { id: dto.supplierId, companyId, deletedAt: null }, select: { id: true } }),
    ]);
    if (!customer) throw new NotFoundException({ code: 'PARTY_OFFSET_CUSTOMER_MISSING', message: 'العميل غير موجود. / The customer does not exist.' });
    if (!supplier) throw new NotFoundException({ code: 'PARTY_OFFSET_SUPPLIER_MISSING', message: 'المورد غير موجود. / The supplier does not exist.' });
    // A settlement belongs to one branch. The caller may name it; otherwise the
    // company's first active branch carries it, the same way a document typed at
    // the office lands on the branch the office works from.
    const branch = await this.prisma.branch.findFirst({
      where: { ...(dto.branchId ? { id: dto.branchId } : {}), companyId, deletedAt: null, isActive: true },
      orderBy: { code: 'asc' },
      select: { id: true },
    });
    if (!branch) {
      throw new BadRequestException({ code: 'PARTY_OFFSET_BRANCH_MISSING', message: 'حدّد الفرع. / Name the branch.' });
    }
    const branchId = branch.id;

    const created = await this.prisma.$transaction(async (tx) => {
      const offsetNumber = await this.numbers.next(tx, companyId, 'party-offset', 'POF');
      return tx.partyOffset.create({
        data: {
          companyId,
          branchId,
          offsetNumber,
          offsetDate: day,
          customerId: dto.customerId,
          supplierId: dto.supplierId,
          amount,
          reference: dto.reference?.trim() || null,
          notes: dto.notes?.trim() || null,
          createdBy: userId,
        },
        select: { id: true, offsetNumber: true },
      });
    });
    await this.audit.record({
      companyId,
      userId,
      action: 'CREATE',
      entity: 'party_offsets',
      entityId: created.id,
      after: { offsetNumber: created.offsetNumber, amount: amount.toFixed(SCALE) },
    });
    return created;
  }

  /// Posts the settlement: refuses an amount the two sides cannot cover, marks
  /// the oldest open invoices paid first, and writes the one entry that moves
  /// the money from one side of the books to the other.
  async post(companyId: string, userId: string, id: string) {
    const offset = await this.prisma.partyOffset.findFirst({ where: { id, companyId, deletedAt: null } });
    if (!offset) throw new NotFoundException({ code: 'PARTY_OFFSET_MISSING', message: 'المقاصة غير موجودة. / The settlement does not exist.' });
    if (offset.status !== InvoiceStatus.DRAFT) {
      throw new BadRequestException({ code: 'PARTY_OFFSET_NOT_DRAFT', message: 'المقاصة مرحّلة بالفعل. / This settlement is already posted.' });
    }
    const settings = await this.prisma.companySetting.findUnique({ where: { companyId }, select: { partyOffsetEnabled: true } });
    if (settings && settings.partyOffsetEnabled === false) {
      throw new BadRequestException({ code: 'PARTY_OFFSET_DISABLED', message: 'المقاصة مقفولة من الإعدادات. / Settling a party against itself is turned off in the settings.' });
    }

    const amount = new Prisma.Decimal(offset.amount);
    const accounts = await this.accounts.resolve(this.prisma as never, companyId, ['accountsReceivable', 'accountsPayable']);

    const result = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.partyOffset.updateMany({
        where: { id: offset.id, status: InvoiceStatus.DRAFT, deletedAt: null },
        data: { status: InvoiceStatus.POSTED, postedAt: new Date() },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException({ code: 'PARTY_OFFSET_CHANGED_RELOAD', message: 'المقاصة اتغيّرت من حد تاني. / This settlement was just changed by someone else.' });
      }

      const customerOpen = await this.openOf(tx as never, companyId, 'SALES', offset.customerId, offset.offsetDate);
      const supplierOpen = await this.openOf(tx as never, companyId, 'PURCHASE', offset.supplierId, offset.offsetDate);
      const settleable = Prisma.Decimal.min(customerOpen.net, supplierOpen.net);
      if (amount.greaterThan(settleable)) {
        throw new BadRequestException({
          code: 'PARTY_OFFSET_EXCEEDS_BALANCE',
          message: `المبلغ أكبر من المتاح للمقاصة. المتاح ${settleable.toFixed(SCALE)} (العميل ${customerOpen.net.toFixed(SCALE)} والمورد ${supplierOpen.net.toFixed(SCALE)}). / The amount is more than the two sides can settle.`,
          params: { settleable: settleable.toFixed(SCALE), customerOpen: customerOpen.net.toFixed(SCALE), supplierOpen: supplierOpen.net.toFixed(SCALE) },
        });
      }
      // A note the party holds lowers the balance without leaving an invoice to
      // settle, so the amount has to fit inside the open invoices as well. The
      // two subledgers and the aging then drop by exactly what the entry moved.
      for (const [label, side] of [['customer', customerOpen], ['supplier', supplierOpen]] as const) {
        if (amount.greaterThan(side.invoices)) {
          throw new BadRequestException({
            code: 'PARTY_OFFSET_NO_OPEN_DOCUMENT',
            message: `المبلغ أكبر من المستندات المفتوحة للطرف (${label}). المفتوح ${side.invoices.toFixed(SCALE)} والرصيد ${side.net.toFixed(SCALE)}. / The amount is more than the open documents on one side.`,
            params: { side: label, openDocuments: side.invoices.toFixed(SCALE), balance: side.net.toFixed(SCALE) },
          });
        }
      }

      // Oldest first, so the buckets age the way the shop reads them.
      const customerLines = await this.settle(tx as never, companyId, 'SALES', offset.customerId, amount, offset.offsetDate);
      const supplierLines = await this.settle(tx as never, companyId, 'PURCHASE', offset.supplierId, amount, offset.offsetDate);
      const customerTaken = customerLines.reduce((sum, line) => sum.plus(line.amount), new Prisma.Decimal(0));
      const supplierTaken = supplierLines.reduce((sum, line) => sum.plus(line.amount), new Prisma.Decimal(0));
      if (!customerTaken.equals(amount) || !supplierTaken.equals(amount)) {
        throw new BadRequestException({
          code: 'PARTY_OFFSET_PARTIAL_SETTLE',
          message: 'المستندات المفتوحة اتغيّرت. راجع المقاصة. / The open documents moved while the settlement was being posted.',
        });
      }

      const entry = await this.posting.post(tx as never, {
        companyId,
        branchId: offset.branchId,
        userId,
        entryDate: offset.offsetDate,
        description: `مقاصة طرف ${offset.offsetNumber}`,
        sourceType: 'PARTY_OFFSET',
        sourceId: offset.id,
        sourceNumber: offset.offsetNumber,
        lines: [
          { accountId: accounts.accountsPayable, debit: amount, credit: new Prisma.Decimal(0), description: `مقاصة ${offset.offsetNumber}` },
          { accountId: accounts.accountsReceivable, debit: new Prisma.Decimal(0), credit: amount, description: `مقاصة ${offset.offsetNumber}` },
        ],
      });

      await tx.partyOffsetLine.createMany({
        data: [
          ...customerLines.map((line) => ({ offsetId: offset.id, side: 'SALES' as const, invoiceId: line.invoiceId, amount: line.amount })),
          ...supplierLines.map((line) => ({ offsetId: offset.id, side: 'PURCHASE' as const, invoiceId: line.invoiceId, amount: line.amount })),
        ],
      });
      await tx.partyOffset.update({ where: { id: offset.id }, data: { journalEntryId: entry.id } });

      return { id: offset.id, offsetNumber: offset.offsetNumber, journalEntryId: entry.id, customerLines, supplierLines };
    });

    await this.audit.record({
      companyId,
      userId,
      action: 'POST',
      entity: 'party_offsets',
      entityId: offset.id,
      after: {
        amount: amount.toFixed(SCALE),
        customerId: offset.customerId,
        supplierId: offset.supplierId,
        journalEntryId: result.journalEntryId,
        lines: [...result.customerLines, ...result.supplierLines].map((line) => `${line.invoiceId}:${line.amount}`),
      },
    });
    return { id: result.id, offsetNumber: result.offsetNumber, journalEntryId: result.journalEntryId };
  }

  /// Cancelling a posted settlement: the entry is mirrored, and every invoice it
  /// marked paid gets its open amount back. The document itself is untouched.
  async reverse(companyId: string, userId: string, id: string, reason?: string | null) {
    const offset = await this.prisma.partyOffset.findFirst({ where: { id, companyId, deletedAt: null }, include: { lines: true } });
    if (!offset) throw new NotFoundException({ code: 'PARTY_OFFSET_MISSING', message: 'المقاصة غير موجودة. / The settlement does not exist.' });
    if (offset.status !== InvoiceStatus.POSTED || !offset.journalEntryId) {
      throw new BadRequestException({ code: 'ONLY_POSTED_REVERSE', message: 'مينفعش تلغي غير مقاصة مرحّلة. / Only a posted settlement can be cancelled.' });
    }
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.partyOffset.updateMany({
        where: { id: offset.id, status: InvoiceStatus.POSTED },
        data: { status: InvoiceStatus.REVERSED },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException({ code: 'PARTY_OFFSET_CHANGED_RELOAD', message: 'المقاصة اتغيّرت من حد تاني. / This settlement was just changed by someone else.' });
      }
      for (const line of offset.lines) {
        const amount = new Prisma.Decimal(line.amount);
        if (line.side === 'SALES') {
          await tx.salesInvoice.update({ where: { id: line.invoiceId }, data: { paidAmount: { decrement: amount } } });
        } else {
          await tx.purchaseInvoice.update({ where: { id: line.invoiceId }, data: { paidAmount: { decrement: amount } } });
        }
      }
      await this.posting.reverse(
        tx as never,
        companyId,
        userId,
        offset.journalEntryId as string,
        `إلغاء مقاصة ${offset.offsetNumber}${reason ? `: ${reason}` : ''}`,
        new Date(),
      );
    });
    await this.audit.record({
      companyId,
      userId,
      action: 'REVERSE',
      entity: 'party_offsets',
      entityId: offset.id,
      after: { reason: reason ?? null, amount: new Prisma.Decimal(offset.amount).toFixed(SCALE) },
    });
    return { id: offset.id, status: 'reversed' };
  }

  /// The open documents on one side, oldest first: what a settlement marks paid.
  private async openDocuments(companyId: string, side: Side, partyId: string, asOf: Date) {
    const table = side === 'SALES' ? Prisma.sql`sales_invoices` : Prisma.sql`purchase_invoices`;
    const column = side === 'SALES' ? Prisma.sql`"customerId"` : Prisma.sql`"supplierId"`;
    const rows = await this.prisma.$queryRaw<Array<{ id: string; number: string; date: Date; total: string; paid: string; open: string }>>(Prisma.sql`
      SELECT id, "invoiceNumber" AS number, "invoiceDate" AS date,
             "totalAmount"::text AS total, "paidAmount"::text AS paid,
             ("totalAmount" - "paidAmount")::text AS open
        FROM ${table}
       WHERE "companyId" = ${companyId}::uuid AND ${column} = ${partyId}::uuid
         AND status = 'POSTED' AND "deletedAt" IS NULL
         AND "documentType" = 'INVOICE' AND "totalAmount" > "paidAmount"
         AND "invoiceDate" <= ${asOf}::date
       ORDER BY "invoiceDate" ASC, "invoiceNumber" ASC
       LIMIT 200`);
    return rows.map((row) => ({
      id: row.id,
      number: row.number,
      date: row.date instanceof Date ? row.date.toISOString().slice(0, 10) : String(row.date).slice(0, 10),
      total: new Prisma.Decimal(row.total).toFixed(SCALE),
      paid: new Prisma.Decimal(row.paid).toFixed(SCALE),
      open: new Prisma.Decimal(row.open).toFixed(SCALE),
    }));
  }

  /// The open amount on one side, as the aging report reads it: an invoice
  /// leaves what is left to pay, a note takes its own paid amount off.
  private async openOf(
    tx: Prisma.TransactionClient,
    companyId: string,
    side: Side,
    partyId: string,
    asOf: Date,
  ): Promise<{ net: Prisma.Decimal; invoices: Prisma.Decimal }> {
    const table = side === 'SALES' ? Prisma.sql`sales_invoices` : Prisma.sql`purchase_invoices`;
    const column = side === 'SALES' ? Prisma.sql`"customerId"` : Prisma.sql`"supplierId"`;
    // The two figures the aging report reads, side by side: the net balance a
    // note is allowed to lower, and the part of it sitting on an invoice that a
    // settlement can mark paid.
    const rows = await tx.$queryRaw<Array<{ net: string; invoices: string }>>(Prisma.sql`
      SELECT COALESCE(SUM(CASE WHEN "documentType" = 'INVOICE' THEN "totalAmount" - "paidAmount"
                               ELSE "paidAmount" - "totalAmount" END), 0)::text AS net,
             COALESCE(SUM(CASE WHEN "documentType" = 'INVOICE' AND "totalAmount" > "paidAmount"
                               THEN "totalAmount" - "paidAmount" ELSE 0 END), 0)::text AS invoices
        FROM ${table}
       WHERE "companyId" = ${companyId}::uuid AND ${column} = ${partyId}::uuid
         AND status = 'POSTED' AND "deletedAt" IS NULL AND "invoiceDate" <= ${asOf}::date`);
    return {
      net: new Prisma.Decimal(rows[0]?.net ?? 0),
      invoices: new Prisma.Decimal(rows[0]?.invoices ?? 0),
    };
  }

  /// Marks the oldest open invoices paid, one after the other, and answers what
  /// it took from each. The caller has already proved the amount is available.
  private async settle(
    tx: Prisma.TransactionClient,
    companyId: string,
    side: Side,
    partyId: string,
    amount: Prisma.Decimal,
    asOf: Date,
  ): Promise<Array<{ invoiceId: string; amount: Prisma.Decimal }>> {
    const table = side === 'SALES' ? Prisma.sql`sales_invoices` : Prisma.sql`purchase_invoices`;
    const column = side === 'SALES' ? Prisma.sql`"customerId"` : Prisma.sql`"supplierId"`;
    const rows = await tx.$queryRaw<Array<{ id: string; open: string }>>(Prisma.sql`
      SELECT id, ("totalAmount" - "paidAmount")::text AS open
        FROM ${table}
       WHERE "companyId" = ${companyId}::uuid AND ${column} = ${partyId}::uuid
         AND status = 'POSTED' AND "deletedAt" IS NULL AND "documentType" = 'INVOICE'
         AND "invoiceDate" <= ${asOf}::date AND "totalAmount" > "paidAmount"
       ORDER BY "invoiceDate" ASC, "invoiceNumber" ASC, id ASC`);
    const taken: Array<{ invoiceId: string; amount: Prisma.Decimal }> = [];
    let left = amount;
    for (const row of rows) {
      if (!left.greaterThan(0)) break;
      const open = new Prisma.Decimal(row.open);
      const take = Prisma.Decimal.min(open, left);
      if (!take.greaterThan(0)) continue;
      if (side === 'SALES') {
        await tx.salesInvoice.update({ where: { id: row.id }, data: { paidAmount: { increment: take } } });
      } else {
        await tx.purchaseInvoice.update({ where: { id: row.id }, data: { paidAmount: { increment: take } } });
      }
      taken.push({ invoiceId: row.id, amount: take });
      left = left.minus(take);
    }
    return taken;
  }

  private money(value: string | number | undefined, field: string): Prisma.Decimal {
    try {
      return new Prisma.Decimal(value ?? 0).toDecimalPlaces(SCALE, Prisma.Decimal.ROUND_HALF_UP);
    } catch {
      throw new BadRequestException({ code: 'PARTY_OFFSET_AMOUNT_INVALID', message: `"${field}" must be a number`, params: { field } });
    }
  }

  private day(value: string | undefined, field: string): Date {
    if (!value || !/^\d{4}-\d{2}-\d{2}/.test(value)) {
      throw new BadRequestException({ code: 'PARTY_OFFSET_DATE_INVALID', message: `"${field}" must be a date`, params: { field } });
    }
    return new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
  }
}
