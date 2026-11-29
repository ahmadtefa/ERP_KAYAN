import { dayInZone } from '../../common/time/company-today';
import { branchWhere } from '../../common/auth/branch-read-scope';
import { zonesOnSheet } from './quotation-background-media';
import { QuotationBackgroundsService } from './quotation-backgrounds.service';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  Prisma,
  QuotationEventType,
  QuotationStatus,
} from '@prisma/client';

import { AuditService } from '../../common/audit/audit.service';
import {
  allocateDocumentDiscount,
  assertDiscountLimit,
  DiscountError,
  effectiveDiscountPercent,
  ResolvedDiscount,
  resolveDiscount,
} from '../../common/pricing/discount';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CompanySettingsService } from '../../common/settings/company-settings.module';
import { DocumentNumberService } from '../accounting/document-number.service';
import { SalesInvoicesService } from './sales-invoices.service';
import {
  CreateQuotationDto,
  ListQuotationsDto,
  QuotationTableDto,
  UpdateQuotationDto,
} from './dto/quotation.dto';
import {
  COLUMN_KEY_MAX_LENGTH,
  COLUMN_LABELS,
  normalizeColumns,
  QuotationColumn,
  standardColumns,
} from './quotation-columns';
import {
  backgroundPageNumber,
  PageNumberInk,
  QUOTATION_PAGE_NUMBER,
  QuotationSnapshot,
  quotationPageNumberInk,
  renderQuotationDocument,
} from './quotation-document';

const MONEY_SCALE = 4;
const RATE_SCALE = 4;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const QUOTATION_INCLUDE = {
  customer: { select: { id: true, code: true, nameEn: true, nameAr: true, phone: true, email: true, taxNumber: true, address: true } },
  tables: {
    orderBy: { sortOrder: 'asc' as const },
    include: {
      lines: {
        orderBy: { lineNumber: 'asc' as const },
        include: { item: { select: { code: true, nameEn: true, nameAr: true, unit: true } } },
      },
    },
  },
  events: { orderBy: { createdAt: 'desc' as const } },
  convertedInvoice: { select: { id: true, invoiceNumber: true, totalAmount: true, status: true } },
} satisfies Prisma.QuotationInclude;

type QuotationWithRelations = Prisma.QuotationGetPayload<{ include: typeof QUOTATION_INCLUDE }>;

interface PreparedQuotationLine {
  lineNumber: number;
  itemId: string | null;
  description: string;
  countryOfOrigin: string | null;
  unit: string | null;
  quantity: Prisma.Decimal;
  unitPrice: Prisma.Decimal;
  lineTotal: Prisma.Decimal;
  customValues: Record<string, string>;
}

interface PreparedQuotationTable {
  title: string;
  sortOrder: number;
  /// This table's own validated column layout, or null to inherit the
  /// quotation-level one.
  columns: QuotationColumn[] | null;
  discount: ResolvedDiscount;
  subTotal: Prisma.Decimal;
  netTotal: Prisma.Decimal;
  lines: PreparedQuotationLine[];
}

interface PreparedQuotation {
  tables: PreparedQuotationTable[];
  documentDiscount: ResolvedDiscount;
  subTotal: Prisma.Decimal;
  discountTotal: Prisma.Decimal;
  totalAmount: Prisma.Decimal;
  /// The company's VAT rate in force when the offer is prepared, snapshotted
  /// so an issued offer never changes retroactively.
  taxRate: Prisma.Decimal;
  /// VAT charged exactly once on the discounted net value.
  taxAmount: Prisma.Decimal;
}

/// Quotations: priced offers that are deliberately not invoices.
///
/// Nothing in this service writes a journal entry, issues stock or touches a
/// customer balance. The only path from a quotation to the ledger is
/// `convert`, which asks the ordinary invoice service to raise a draft - and
/// posting that draft is still a separate, permissioned act.
@Injectable()
export class QuotationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly numbers: DocumentNumberService,
    private readonly settings: CompanySettingsService,
    private readonly invoices: SalesInvoicesService,
    private readonly audit: AuditService,
    @Optional() private readonly backgrounds?: QuotationBackgroundsService,
  ) {}

  // ------------------------------------------------------------------ lists

  async findAll(companyId: string, query: ListQuotationsDto, branchScope: string[] | null = null) {
    await this.expireOverdue(companyId);

    const page = Math.max(query.page ?? 1, 1);
    const pageSize = Math.min(Math.max(query.pageSize ?? 50, 1), 200);
    const where: Prisma.QuotationWhereInput = { companyId, deletedAt: null, ...branchWhere(branchScope) };
    if (query.customerId) where.customerId = query.customerId;
    if (query.status) {
      const status = this.status(query.status);
      if (!status) throw new BadRequestException({ code: 'QUOTE_STATUS_UNKNOWN', message: `Unknown quotation status "${query.status}"` });
      where.status = status;
    }
    if (query.from || query.to) {
      where.quotationDate = {};
      if (query.from) where.quotationDate.gte = new Date(query.from);
      if (query.to) where.quotationDate.lte = new Date(query.to);
    }
    if (query.search?.trim()) {
      const search = query.search.trim();
      where.OR = [
        { quotationNumber: { contains: search, mode: 'insensitive' } },
        { customer: { nameEn: { contains: search, mode: 'insensitive' } } },
        { customer: { nameAr: { contains: search, mode: 'insensitive' } } },
      ];
    }

    const [items, total] = await Promise.all([
      this.prisma.quotation.findMany({
        where,
        orderBy: [{ quotationDate: 'desc' }, { quotationNumber: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          customer: { select: { id: true, code: true, nameEn: true, nameAr: true } },
          _count: { select: { tables: true } },
        },
      }),
      this.prisma.quotation.count({ where }),
    ]);

    return {
      items: items.map((quotation) => ({
        id: quotation.id,
        quotationNumber: quotation.quotationNumber,
        quotationDate: quotation.quotationDate.toISOString().slice(0, 10),
        validUntil: quotation.validUntil?.toISOString().slice(0, 10) ?? null,
        status: quotation.status.toLowerCase(),
        currency: quotation.currency,
        version: quotation.version,
        customer: quotation.customer,
        subject: quotation.subject,
        subTotal: quotation.subTotal.toFixed(MONEY_SCALE),
        discountTotal: quotation.discountTotal.toFixed(MONEY_SCALE),
        totalAmount: quotation.totalAmount.toFixed(MONEY_SCALE),
        tableCount: quotation._count.tables,
        convertedInvoiceId: quotation.convertedInvoiceId,
      })),
      total,
      page,
      pageSize,
    };
  }

  async findOne(companyId: string, id: string, branchScope: string[] | null = null) {
    await this.expireOverdue(companyId);
    const quotation = await this.prisma.quotation.findFirst({
      where: { id, companyId, deletedAt: null, ...branchWhere(branchScope) },
      include: QUOTATION_INCLUDE,
    });
    if (!quotation) throw new NotFoundException({ code: 'QUOTATION_NOT_FOUND', message: 'Quotation not found' });
    return this.toResponse(quotation, true);
  }

  // ----------------------------------------------------------------- create

  async create(
    companyId: string,
    branchId: string | null,
    userId: string,
    dto: CreateQuotationDto,
  ) {
    if (!branchId) {
      throw new BadRequestException({ code: 'USER_NO_BRANCH', message: 'The signed-in user is not assigned to a branch' });
    }
    const customer = await this.activeCustomer(companyId, dto.customerId);
    const settings = await this.settings.get(companyId);
    const currency = (dto.currency ?? customer.currency ?? 'EGP').toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) {
      throw new BadRequestException({ code: 'CURRENCY_CODE_INVALID', message: 'The currency must be a three-letter code' });
    }

    const prepared = await this.prepare(
      companyId,
      dto,
      settings.maxDiscountPercent,
      settings.taxRate,
    );

    const created = await this.prisma.$transaction(async (tx) => {
      const quotationNumber = await this.numbers.next(tx, companyId, 'SALES_QUOTATION', 'QT');
      const quotation = await tx.quotation.create({
        data: {
          companyId,
          branchId,
          quotationNumber,
          quotationDate: this.date(dto.quotationDate, 'quotationDate'),
          validUntil: dto.validUntil ? this.date(dto.validUntil, 'validUntil') : null,
          customerId: dto.customerId,
          currency,
          notes: this.text(dto.notes),
          terms: this.text(dto.terms),
          subject: this.text(dto.subject),
          columns: this.columnData(dto.columns) as unknown as Prisma.InputJsonValue,
          discountType: prepared.documentDiscount.type,
          discountPercent: prepared.documentDiscount.percent,
          discountAmount: prepared.documentDiscount.amount,
          subTotal: prepared.subTotal,
          discountTotal: prepared.discountTotal,
          totalAmount: prepared.totalAmount,
          taxRate: prepared.taxRate,
          taxAmount: prepared.taxAmount,
          design: dto.design as Prisma.InputJsonValue ?? {},
          managerName: this.text(dto.managerName) ?? settings.managerName,
          responsibleName: this.text(dto.responsibleName) ?? settings.salesManagerName,
          responsiblePhone: this.text(dto.responsiblePhone) ?? settings.salesManagerPhone,
          // The offer's own switch wins; omitting it keeps the company default.
          showTaxId: dto.showTaxId ?? settings.showTaxIdOnQuotations,
          createdBy: userId,
          updatedBy: userId,
          tables: {
            create: prepared.tables.map((table) => ({
              title: table.title,
              sortOrder: table.sortOrder,
              columns: table.columns
                ? (table.columns as unknown as Prisma.InputJsonValue)
                : Prisma.DbNull,
              discountType: table.discount.type,
              discountPercent: table.discount.percent,
              discountAmount: table.discount.amount,
              subTotal: table.subTotal,
              discountTotal: table.discount.amount,
              netTotal: table.netTotal,
              lines: {
                create: table.lines.map((line) => ({
                  lineNumber: line.lineNumber,
                  itemId: line.itemId,
                  description: line.description,
                  countryOfOrigin: line.countryOfOrigin,
                  unit: line.unit,
                  quantity: line.quantity,
                  unitPrice: line.unitPrice,
                  lineTotal: line.lineTotal,
                  customValues: line.customValues as Prisma.InputJsonValue ?? {},
                })),
              },
            })),
          },
        },
      });
      await tx.quotationEvent.create({
        data: {
          quotationId: quotation.id,
          type: QuotationEventType.CREATED,
          toStatus: QuotationStatus.DRAFT,
          userId,
        },
      });
      return quotation;
    });

    await this.audit.record({
      companyId,
      userId,
      action: 'CREATE',
      entity: 'quotations',
      entityId: created.id,
      after: {
        quotationNumber: created.quotationNumber,
        totalAmount: created.totalAmount.toFixed(MONEY_SCALE),
      },
    });
    return this.findOne(companyId, created.id);
  }

  // ----------------------------------------------------------------- update

  async update(
    companyId: string,
    userId: string,
    id: string,
    dto: UpdateQuotationDto,
  ) {
    const quotation = await this.draft(companyId, id);
    const customer = await this.activeCustomer(companyId, dto.customerId);
    const settings = await this.settings.get(companyId);
    const currency = (dto.currency ?? customer.currency ?? quotation.currency).toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) {
      throw new BadRequestException({ code: 'CURRENCY_CODE_INVALID', message: 'The currency must be a three-letter code' });
    }
    const prepared = await this.prepare(
      companyId,
      dto,
      settings.maxDiscountPercent,
      settings.taxRate,
    );

    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.quotation.updateMany({
        where: { id, companyId, status: QuotationStatus.DRAFT, deletedAt: null },
        data: {
          quotationDate: this.date(dto.quotationDate, 'quotationDate'),
          validUntil: dto.validUntil ? this.date(dto.validUntil, 'validUntil') : null,
          customerId: dto.customerId,
          currency,
          notes: this.text(dto.notes),
          terms: this.text(dto.terms),
          subject: this.text(dto.subject),
          columns: this.columnData(dto.columns) as unknown as Prisma.InputJsonValue,
          discountType: prepared.documentDiscount.type,
          discountPercent: prepared.documentDiscount.percent,
          discountAmount: prepared.documentDiscount.amount,
          subTotal: prepared.subTotal,
          discountTotal: prepared.discountTotal,
          totalAmount: prepared.totalAmount,
          taxRate: prepared.taxRate,
          taxAmount: prepared.taxAmount,
          design: dto.design as Prisma.InputJsonValue ?? {},
          managerName: this.text(dto.managerName),
          responsibleName: this.text(dto.responsibleName),
          responsiblePhone: this.text(dto.responsiblePhone),
          // Only touch the switch when the client sent it; otherwise a partial
          // update would silently reset the offer's own choice.
          ...(dto.showTaxId === undefined ? {} : { showTaxId: dto.showTaxId }),
          updatedBy: userId,
        },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException({ code: 'QUOTE_NOT_DRAFT_EDIT', message: 'Only a draft quotation can be edited' });
      }

      // The line set is replaced wholesale: it is a draft, and a partial edit
      // that leaves the stored totals describing the old lines would be worse
      // than an explicit replacement.
      await tx.quotationTable.deleteMany({ where: { quotationId: id } });
      for (const table of prepared.tables) {
        await tx.quotationTable.create({
          data: {
            quotationId: id,
            title: table.title,
            sortOrder: table.sortOrder,
            columns: table.columns
              ? (table.columns as unknown as Prisma.InputJsonValue)
              : Prisma.DbNull,
            discountType: table.discount.type,
            discountPercent: table.discount.percent,
            discountAmount: table.discount.amount,
            subTotal: table.subTotal,
            discountTotal: table.discount.amount,
            netTotal: table.netTotal,
            lines: {
              create: table.lines.map((line) => ({
                lineNumber: line.lineNumber,
                itemId: line.itemId,
                description: line.description,
                countryOfOrigin: line.countryOfOrigin,
                unit: line.unit,
                quantity: line.quantity,
                unitPrice: line.unitPrice,
                lineTotal: line.lineTotal,
                customValues: line.customValues as Prisma.InputJsonValue ?? {},
              })),
            },
          },
        });
      }
      await tx.quotationEvent.create({
        data: {
          quotationId: id,
          type: QuotationEventType.UPDATED,
          fromStatus: QuotationStatus.DRAFT,
          toStatus: QuotationStatus.DRAFT,
          userId,
        },
      });
    });

    await this.audit.record({
      companyId,
      userId,
      action: 'UPDATE',
      entity: 'quotations',
      entityId: id,
      before: { totalAmount: quotation.totalAmount.toFixed(MONEY_SCALE) },
      after: { totalAmount: prepared.totalAmount.toFixed(MONEY_SCALE) },
    });
    return this.findOne(companyId, id);
  }

  // -------------------------------------------------------------- lifecycle

  async send(companyId: string, userId: string, id: string, note?: string) {
    await this.prisma.$transaction(async (tx) => {
      // Claim the draft row before reading the content to freeze. A concurrent
      // editor is serialized on this row, not allowed to change lines between
      // the snapshot and the status transition.
      const claim = await tx.quotation.updateMany({
        where: { id, companyId, status: QuotationStatus.DRAFT, deletedAt: null },
        data: { updatedBy: userId },
      });
      if (claim.count !== 1) {
        const existing = await tx.quotation.findFirst({ where: { id, companyId, deletedAt: null }, select: { id: true } });
        if (!existing) throw new NotFoundException({ code: 'QUOTATION_NOT_FOUND', message: 'Quotation not found' });
        throw new BadRequestException({ code: 'QUOTE_NOT_DRAFT_ISSUE', message: 'Only a draft quotation can be issued' });
      }
      const quotation = await tx.quotation.findFirst({
        where: { id, companyId, deletedAt: null }, include: QUOTATION_INCLUDE,
      });
      if (!quotation) throw new NotFoundException({ code: 'QUOTATION_NOT_FOUND', message: 'Quotation not found' });
      const content = await this.snapshotContent(companyId, quotation, tx);
      const now = new Date();
      await tx.quotation.update({
        where: { id },
        data: {
          status: QuotationStatus.SENT, issuedAt: now, sentAt: now,
          contentSnapshot: content as unknown as Prisma.InputJsonValue,
          snapshotAt: now, showTaxId: content.showTaxId, updatedBy: userId,
        },
      });
      await tx.quotationEvent.create({
        data: {
          quotationId: id, type: QuotationEventType.SENT,
          fromStatus: QuotationStatus.DRAFT, toStatus: QuotationStatus.SENT,
          note: this.text(note), userId,
        },
      });
      await this.audit.recordRequired({
        companyId, userId, action: 'POST', entity: 'quotations', entityId: id,
        after: { status: QuotationStatus.SENT, quotationNumber: quotation.quotationNumber },
      }, tx);
    });
    return this.findOne(companyId, id);
  }

  async accept(companyId: string, userId: string, id: string, note?: string) {
    return this.decide(companyId, userId, id, QuotationStatus.ACCEPTED, note);
  }

  async reject(companyId: string, userId: string, id: string, note?: string) {
    return this.decide(companyId, userId, id, QuotationStatus.REJECTED, note);
  }

  private async decide(
    companyId: string,
    userId: string,
    id: string,
    outcome: QuotationStatus,
    note?: string,
  ) {
    // A quotation past its validity date is expired before anyone can accept
    // it: the customer's yes to an offer that has lapsed is not an order.
    await this.expireOverdue(companyId);
    await this.prisma.$transaction(async (tx) => {
      // Lock the row before selecting its status, lines and snapshot. If it
      // was sent just before this request, reuse that exact issued snapshot.
      const claim = await tx.quotation.updateMany({
        where: { id, companyId, status: { in: [QuotationStatus.DRAFT, QuotationStatus.SENT] }, deletedAt: null },
        data: { updatedBy: userId },
      });
      if (claim.count !== 1) {
        const existing = await tx.quotation.findFirst({ where: { id, companyId, deletedAt: null }, select: { status: true } });
        if (!existing) throw new NotFoundException({ code: 'QUOTATION_NOT_FOUND', message: 'Quotation not found' });
        if (existing.status === QuotationStatus.CONVERTED) {
          throw new BadRequestException({ code: 'QUOTE_CONVERTED_LOCKED', message: 'A converted quotation can no longer change status' });
        }
        if (existing.status === QuotationStatus.EXPIRED) {
          throw new BadRequestException({ code: 'QUOTE_EXPIRED_NO_DECISION', message: 'This quotation has expired, so a decision can no longer be recorded on it' });
        }
        throw new BadRequestException({ code: 'QUOTE_ALREADY_STATUS', message: `This quotation is already ${existing.status.toLowerCase()}` });
      }
      const quotation = await tx.quotation.findFirst({
        where: { id, companyId, deletedAt: null }, include: QUOTATION_INCLUDE,
      });
      if (!quotation) throw new NotFoundException({ code: 'QUOTATION_NOT_FOUND', message: 'Quotation not found' });
      // The sweep only expires SENT quotations. A draft (for example a revision
      // copied from an expired offer) keeps its old validity date, so acceptance
      // checks it here on the company's calendar day. Rejecting a lapsed offer
      // stays allowed. Throwing rolls back the claim above.
      if (outcome === QuotationStatus.ACCEPTED && quotation.validUntil && quotation.validUntil.toISOString().slice(0, 10) < dayInZone(null)) {
        throw new BadRequestException({ code: 'QUOTE_EXPIRED_NO_DECISION', message: 'This quotation has expired, so a decision can no longer be recorded on it' });
      }
      // A decision recorded straight on a draft has no issued snapshot yet. The
      // one built here is the document the decision refers to, so it carries the
      // decision; otherwise the printed page keeps saying "Draft" on an offer the
      // customer has already accepted. An offer that was issued keeps the exact
      // snapshot it was sent with.
      const snapshot =
        quotation.contentSnapshot ??
        ({
          ...(await this.snapshotContent(companyId, quotation, tx)),
          status: outcome,
        } as unknown as Prisma.InputJsonValue);
      const now = new Date();
      await tx.quotation.update({
        where: { id },
        data: {
          status: outcome, contentSnapshot: snapshot, snapshotAt: quotation.snapshotAt ?? now,
          showTaxId: (snapshot as unknown as { showTaxId?: boolean }).showTaxId ?? quotation.showTaxId,
          issuedAt: quotation.issuedAt ?? now,
          acceptedAt: outcome === QuotationStatus.ACCEPTED ? now : quotation.acceptedAt,
          rejectedAt: outcome === QuotationStatus.REJECTED ? now : quotation.rejectedAt,
          updatedBy: userId,
        },
      });
      await tx.quotationEvent.create({
        data: {
          quotationId: id,
          type: outcome === QuotationStatus.ACCEPTED ? QuotationEventType.ACCEPTED : QuotationEventType.REJECTED,
          fromStatus: quotation.status, toStatus: outcome, note: this.text(note), userId,
        },
      });
      await this.audit.recordRequired({
        companyId, userId, action: 'UPDATE', entity: 'quotations', entityId: id,
        after: { status: outcome },
      }, tx);
    });
    return this.findOne(companyId, id);
  }

  /// Copies an issued offer into a fresh draft. The original keeps its content
  /// and its status; the new version points back at it.
  async revise(companyId: string, branchId: string | null, userId: string, id: string) {
    if (!branchId) {
      throw new BadRequestException({ code: 'USER_NO_BRANCH', message: 'The signed-in user is not assigned to a branch' });
    }
    const quotation = await this.prisma.quotation.findFirst({
      where: { id, companyId, deletedAt: null },
      include: QUOTATION_INCLUDE,
    });
    if (!quotation) throw new NotFoundException({ code: 'QUOTATION_NOT_FOUND', message: 'Quotation not found' });
    if (quotation.status === QuotationStatus.DRAFT) {
      throw new BadRequestException({ code: 'QUOTE_DRAFT_NOT_REVISED', message: 'A draft is edited directly; revision is for issued quotations' });
    }

    const created = await this.prisma.$transaction(async (tx) => {
      const quotationNumber = await this.numbers.next(tx, companyId, 'SALES_QUOTATION', 'QT');
      const revision = await tx.quotation.create({
        data: {
          companyId,
          branchId: quotation.branchId,
          quotationNumber,
          // The revision is dated on the company's calendar day. Cairo is UTC+2,
          // so a revision started between 00:00 and 02:00 used to carry the
          // previous (UTC) day into a document the customer reads.
          quotationDate: new Date(`${dayInZone(null)}T00:00:00.000Z`),
          validUntil: quotation.validUntil,
          customerId: quotation.customerId,
          currency: quotation.currency,
          version: quotation.version + 1,
          revisionOfId: quotation.id,
          notes: quotation.notes,
          terms: quotation.terms,
          subject: quotation.subject,
          columns: quotation.columns === null ? Prisma.DbNull : (quotation.columns as Prisma.InputJsonValue),
          design: quotation.design == null ? Prisma.DbNull : (quotation.design as Prisma.InputJsonValue),
          discountType: quotation.discountType,
          discountPercent: quotation.discountPercent,
          discountAmount: quotation.discountAmount,
          subTotal: quotation.subTotal,
          discountTotal: quotation.discountTotal,
          // A revision starts from the issued price snapshot, not today's
          // company settings. Copy the VAT alongside the total it explains.
          taxRate: quotation.taxRate,
          taxAmount: quotation.taxAmount,
          totalAmount: quotation.totalAmount,
          managerName: quotation.managerName,
          responsibleName: quotation.responsibleName,
          responsiblePhone: quotation.responsiblePhone,
          // A revision continues the same offer, so it keeps the tax-number
          // choice that offer was sent with rather than today's default.
          showTaxId: quotation.showTaxId,
          createdBy: userId,
          updatedBy: userId,
          tables: {
            create: quotation.tables.map((table) => ({
              title: table.title,
              sortOrder: table.sortOrder,
              columns: table.columns == null ? Prisma.DbNull : (table.columns as Prisma.InputJsonValue),
              discountType: table.discountType,
              discountPercent: table.discountPercent,
              discountAmount: table.discountAmount,
              subTotal: table.subTotal,
              discountTotal: table.discountTotal,
              netTotal: table.netTotal,
              lines: {
                create: table.lines.map((line) => ({
                  lineNumber: line.lineNumber,
                  itemId: line.itemId,
                  description: line.description,
                  countryOfOrigin: line.countryOfOrigin,
                  unit: line.unit,
                  quantity: line.quantity,
                  unitPrice: line.unitPrice,
                  lineTotal: line.lineTotal,
                  customValues: line.customValues as Prisma.InputJsonValue ?? {},
                })),
              },
            })),
          },
        },
      });
      await tx.quotationEvent.create({
        data: {
          quotationId: revision.id,
          type: QuotationEventType.CREATED,
          toStatus: QuotationStatus.DRAFT,
          note: `Revision of ${quotation.quotationNumber}`,
          userId,
        },
      });
      await tx.quotationEvent.create({
        data: {
          quotationId: quotation.id,
          type: QuotationEventType.REVISED,
          note: `Revised as ${quotationNumber}`,
          userId,
        },
      });
      return revision;
    });

    await this.audit.record({
      companyId,
      userId,
      action: 'CREATE',
      entity: 'quotations',
      entityId: created.id,
      after: { quotationNumber: created.quotationNumber, revisionOf: quotation.quotationNumber },
    });
    return this.findOne(companyId, created.id);
  }

  async followUp(companyId: string, userId: string, id: string, note?: string) {
    const text = this.text(note);
    if (!text) throw new BadRequestException({ code: 'QUOTE_FOLLOWUP_TEXT', message: 'Write what was discussed before saving the follow-up' });
    const quotation = await this.prisma.quotation.findFirst({
      where: { id, companyId, deletedAt: null },
      select: { id: true },
    });
    if (!quotation) throw new NotFoundException({ code: 'QUOTATION_NOT_FOUND', message: 'Quotation not found' });
    await this.prisma.quotationEvent.create({
      data: {
        quotationId: id,
        type: QuotationEventType.FOLLOW_UP,
        note: text,
        userId,
      },
    });
    return this.findOne(companyId, id);
  }

  async remove(companyId: string, userId: string, id: string) {
    const quotation = await this.draft(companyId, id);
    await this.prisma.$transaction(async (tx) => {
      // The draft may have been issued after the earlier read. Claim only a
      // still-live draft, so concurrent send/accept can never be hidden.
      const deleted = await tx.quotation.updateMany({
        where: { id, companyId, status: QuotationStatus.DRAFT, deletedAt: null },
        data: { deletedAt: new Date(), updatedBy: userId },
      });
      if (deleted.count !== 1) {
        throw new BadRequestException({ code: 'QUOTE_NOT_DRAFT_DELETE', message: 'Only a draft quotation can be deleted' });
      }
      await this.audit.recordRequired({
        companyId,
        userId,
        action: 'DELETE',
        entity: 'quotations',
        entityId: id,
        before: { quotationNumber: quotation.quotationNumber },
      }, tx);
    });
    return { id, deleted: true };
  }

  // -------------------------------------------------------------- conversion

  /**
   * Turns an accepted offer into a draft sales invoice.
   *
   * The quotation is claimed before the invoice is created, so two people
   * pressing Convert at the same moment cannot both succeed. If the invoice
   * service refuses (a retired customer, a missing item), the claim is put
   * back and the quotation is left exactly as it was.
   *
   * Table discounts become line discounts (their exact allocated share), and
   * the quotation-wide discount becomes the invoice's document discount, so
   * the net the customer accepted is the net the invoice starts from. The
   * stored offer tax is carried into each line. If invoice pricing, rounding
   * or discounts cannot reproduce the accepted totals, conversion is refused.
   */
  async convert(
    companyId: string,
    branchId: string | null,
    userId: string,
    id: string,
    dto: { invoiceDate?: string; warehouseId?: string; notes?: string } = {},
    stockView: { mayReadStock: boolean } = { mayReadStock: false },
  ) {
    if (!branchId) {
      throw new BadRequestException({ code: 'USER_NO_BRANCH', message: 'The signed-in user is not assigned to a branch' });
    }
    await this.expireOverdue(companyId);
    const quotation = await this.prisma.quotation.findFirst({
      where: { id, companyId, deletedAt: null },
      include: { tables: { orderBy: { sortOrder: 'asc' }, include: { lines: { orderBy: { lineNumber: 'asc' } } } } },
    });
    if (!quotation) throw new NotFoundException({ code: 'QUOTATION_NOT_FOUND', message: 'Quotation not found' });
    if (quotation.status === QuotationStatus.CONVERTED || quotation.convertedInvoiceId) {
      throw new BadRequestException({ code: 'QUOTE_ALREADY_CONVERTED', message: 'This quotation has already been converted to an invoice' });
    }
    if (quotation.status !== QuotationStatus.ACCEPTED) {
      throw new BadRequestException({ code: 'QUOTE_NOT_ACCEPTED', message: 'Only an accepted quotation can become an invoice; record the customer decision first' });
    }
    if (quotation.tables.length === 0) {
      throw new BadRequestException({ code: 'QUOTE_NO_LINES', message: 'This quotation has no lines to convert' });
    }

    const lines: Array<{
      itemId?: string;
      description: string;
      quantity: string;
      unitPrice: string;
      taxRate: string;
      discountType: 'AMOUNT';
      discountAmount: string;
    }> = [];

    for (const table of quotation.tables) {
      const tableDiscount = table.discountAmount;
      if (tableDiscount.greaterThan(0)) {
        const shares = allocateDocumentDiscount(
          table.lines.map((line) => line.lineTotal),
          { type: 'AMOUNT', amount: tableDiscount.toFixed(MONEY_SCALE) },
        ).shares;
        table.lines.forEach((line, index) => {
          lines.push({
            itemId: line.itemId ?? undefined,
            description: line.description,
            quantity: line.quantity.toFixed(MONEY_SCALE),
            unitPrice: line.unitPrice.toFixed(MONEY_SCALE),
            taxRate: quotation.taxRate.toFixed(RATE_SCALE),
            discountType: 'AMOUNT',
            discountAmount: shares[index].toFixed(MONEY_SCALE),
          });
        });
      } else {
        for (const line of table.lines) {
          lines.push({
            itemId: line.itemId ?? undefined,
            description: line.description,
            quantity: line.quantity.toFixed(MONEY_SCALE),
            unitPrice: line.unitPrice.toFixed(MONEY_SCALE),
            taxRate: quotation.taxRate.toFixed(RATE_SCALE),
            discountType: 'AMOUNT',
            discountAmount: '0.0000',
          });
        }
      }
    }

    // Free-text lines are allowed on a quotation, and on a sales invoice
    // too; an item-less line is described by its text.
    if (lines.length === 0) throw new BadRequestException({ code: 'QUOTE_NO_LINES', message: 'This quotation has no lines to convert' });

    // Claim, create the draft invoice, link it, and write both audit records
    // under one database transaction. In particular, do not release the
    // claim after a separately committed invoice has already been created.
    const created = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.quotation.updateMany({
        where: { id, companyId, status: QuotationStatus.ACCEPTED, convertedInvoiceId: null, deletedAt: null },
        data: { status: QuotationStatus.CONVERTED, convertedAt: new Date(), updatedBy: userId },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException({ code: 'QUOTE_ALREADY_CONVERTED', message: 'This quotation was converted by someone else a moment ago' });
      }
      // The invoice is built in the company currency; a foreign-currency offer would silently become the same
      // numbers in the company currency. Refuse until the order of work for foreign invoices is explicit.
      const [{ currency: baseCurrency }] = await tx.$queryRaw<{ currency: string }[]>(Prisma.sql`SELECT currency FROM companies WHERE id = ${companyId}::uuid`);
      if (quotation.currency.toUpperCase() !== (baseCurrency ?? 'EGP').toUpperCase()) {
        throw new BadRequestException({ code: 'CONVERT_FOREIGN_CURRENCY', message: 'This document is in a foreign currency and cannot be converted to an invoice automatically', params: { currency: quotation.currency } });
      }
      const invoice = await this.invoices.createInTransaction(companyId, branchId, userId, {
        // The invoice is dated on the company's calendar day, like every other
        // invoice the app raises. The clock instant is a UTC timestamp: between
        // 00:00 and 02:00 in Cairo it named the previous day, and the payment
        // terms counted from it.
        invoiceDate: dto.invoiceDate
          ? this.date(dto.invoiceDate, 'invoiceDate').toISOString()
          : `${dayInZone(null)}T00:00:00.000Z`,
        customerId: quotation.customerId,
        warehouseId: dto.warehouseId,
        notes: this.text(dto.notes) ?? `From quotation ${quotation.quotationNumber}` +
          (quotation.tables.length ? ` — tables: ${quotation.tables.map((table) => table.title).join(' | ')}` : ''),
        discountType: quotation.discountType ?? undefined,
        discountPercent: quotation.discountType === 'PERCENT' ? quotation.discountPercent.toFixed(RATE_SCALE) : undefined,
        discountAmount: quotation.discountAmount.toFixed(MONEY_SCALE),
        lines,
      }, tx, undefined, { pricesExcludeTax: true, stockCheck: stockView });
      // Do not silently create a different debt if prices-including-tax,
      // discount allocation, or line rounding changes the accepted offer.
      // A discrepancy aborts the entire transaction for explicit correction.
      const acceptedNet = quotation.subTotal.minus(quotation.discountTotal);
      // The invoice rounds its totals to the cent (decision D-7) while the quotation
      // keeps four decimals, so a gap of up to half a cent is rounding, not a
      // different debt.
      const tolerance = new Prisma.Decimal('0.005').plus(new Prisma.Decimal('0.0001').mul(lines.length));
      const off = (a: Prisma.Decimal, b: Prisma.Decimal) => a.minus(b).abs().greaterThan(tolerance);
      if (off(invoice.subTotal, acceptedNet) || off(invoice.taxAmount, quotation.taxAmount) ||
          off(invoice.totalAmount, quotation.totalAmount)) {
        throw new BadRequestException({ code: 'QUOTE_TOTALS_DIFFER', message: 'Invoice totals differ from the accepted quotation; review tax and discounts before conversion' });
      }
      await tx.quotation.update({
        where: { id },
        data: { convertedInvoiceId: invoice.id, convertedAt: new Date(), updatedBy: userId },
      });
      await tx.quotationEvent.create({
        data: { quotationId: id, type: QuotationEventType.CONVERTED, note: `Invoice ${invoice.invoiceNumber}`, userId },
      });
      await this.audit.recordRequired({
        companyId, userId, action: 'CREATE', entity: 'sales_invoices', entityId: invoice.id,
        after: { invoiceNumber: invoice.invoiceNumber, totalAmount: invoice.totalAmount.toFixed(MONEY_SCALE) },
      }, tx);
      await this.audit.recordRequired({
        companyId, userId, action: 'UPDATE', entity: 'quotations', entityId: id,
        after: { convertedInvoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber },
      }, tx);
      return invoice;
    });
    return {
      quotation: await this.findOne(companyId, id),
      invoice: await this.invoices.findOne(companyId, created.id),
      note: 'Draft invoice created. Review its tax and totals before posting.',
    };
  }

  // --------------------------------------------------------------- printing

  /** The HTML behind the print preview and the PDF. Uses the snapshot once issued. */
  /// The document as HTML, together with the number a saved file must carry.
  /// The print route serves the HTML; the PDF route renders it in a browser
  /// and names the file after the real quotation, not the database id.
  async printDocument(
    companyId: string,
    id: string,
    lang: 'en' | 'ar',
    autoPrint = false,
  ): Promise<{
    html: string;
    quotationNumber: string;
    /// The ink the stamped page number must be drawn in, decided by the design
    /// the snapshot carries: the quotation's bottom band is brand navy unless
    /// the offer overrode it, and a number stamped in the wrong colour is a
    /// number nobody can read.
    pageNumberInk: PageNumberInk;
    /// The one-page letterhead the design sits on, when it names one.
    backgroundPdf: Buffer | null;
    /// How the letterhead is fitted to the page (keeps its proportions by default).
    backgroundFit: 'contain' | 'stretch';
    /// Height and size the page number is stamped at.
    pageNumber: { y: number; size: number };
  }> {
    const quotation = await this.prisma.quotation.findFirst({
      where: { id, companyId, deletedAt: null },
      include: QUOTATION_INCLUDE,
    });
    if (!quotation) throw new NotFoundException({ code: 'QUOTATION_NOT_FOUND', message: 'Quotation not found' });
    const company = await this.companyHeader(companyId);
    const stored =
      quotation.status !== QuotationStatus.DRAFT && quotation.contentSnapshot
        ? (quotation.contentSnapshot as unknown as QuotationSnapshot)
        : await this.snapshotContent(companyId, quotation);
    const backgroundId = (stored.design as Record<string, unknown> | null | undefined)?.backgroundId;
    const backgroundPdf = (await this.backgrounds?.bytes(companyId, backgroundId)) ?? null;
    // The letterhead's measured artwork zones travel with this one render only;
    // they are not saved into the quotation's design.
    const fit: 'contain' | 'stretch' =
      (stored.design as Record<string, unknown> | null | undefined)?.backgroundFit === 'stretch' ? 'stretch' : 'contain';
    const measured = backgroundPdf ? await this.backgrounds?.meta(companyId, backgroundId) : null;
    const zones = measured ? zonesOnSheet(measured, fit) : null;
    const content = zones
      ? ({
          ...stored,
          design: { ...(stored.design as Record<string, unknown>), backgroundTopMm: zones.topInsetMm, backgroundBottomMm: zones.bottomInsetMm },
        } as unknown as QuotationSnapshot)
      : stored;
    const design = content.design as Record<string, unknown> | null | undefined;
    const hideFooter = design?.hideFooter === true;
    return {
      html: renderQuotationDocument(content, company, lang, autoPrint),
      quotationNumber: content.quotationNumber,
      pageNumberInk:
        backgroundPdf && hideFooter
          ? { r: 0.086, g: 0.161, b: 0.29 }
          : quotationPageNumberInk(design),
      pageNumber: backgroundPdf && zones ? backgroundPageNumber(zones.bottomInsetMm, hideFooter) : QUOTATION_PAGE_NUMBER,
      backgroundPdf,
      backgroundFit: fit,
    };
  }

  async printHtml(companyId: string, id: string, lang: 'en' | 'ar', autoPrint = false) {
    const document = await this.printDocument(companyId, id, lang, autoPrint);
    return document.html;
  }

  private async companyHeader(companyId: string, client: Pick<Prisma.TransactionClient, 'company'> = this.prisma) {
    const company = await client.company.findUnique({
      where: { id: companyId },
      select: {
        nameEn: true,
        nameAr: true,
        taxId: true,
        commercialRegistration: true,
        phone: true,
        email: true,
        address: true,
        addressEn: true,
        addressAr: true,
        logoData: true,
        logoMime: true,
        currency: true,
      },
    });
    if (!company) throw new NotFoundException({ code: 'COMPANY_NOT_FOUND', message: 'Company not found' });
    return company;
  }

  // ----------------------------------------------------------------- helpers

  private async expireOverdue(companyId: string) {
    const today = new Date(`${dayInZone(null)}T00:00:00.000Z`);
    // Avoid a write transaction on the common path with no overdue rows.
    const overdue = await this.prisma.quotation.findMany({
      where: { companyId, status: QuotationStatus.SENT, validUntil: { lt: today }, deletedAt: null },
      select: { id: true },
      take: 1,
    });
    if (overdue.length === 0) return;
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      // The returned ids are exactly the rows PostgreSQL changed. A separate
      // pre-read can become stale while another transaction accepts a quote,
      // producing an EXPIRED event for a quotation that was never expired.
      const updated = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        UPDATE "quotations"
        SET "status" = 'EXPIRED'::"QuotationStatus", "expiredAt" = ${now}, "updatedAt" = ${now}
        WHERE "companyId" = ${companyId}::uuid
          AND "status" = 'SENT'::"QuotationStatus"
          AND "validUntil" < ${today}
          AND "deletedAt" IS NULL
        RETURNING "id"
      `);
      if (updated.length === 0) return;
      await tx.quotationEvent.createMany({
        data: updated.map((row) => ({
          quotationId: row.id,
          type: QuotationEventType.EXPIRED,
          fromStatus: QuotationStatus.SENT,
          toStatus: QuotationStatus.EXPIRED,
        })),
      });
    });
  }

  private async draft(companyId: string, id: string) {
    const quotation = await this.prisma.quotation.findFirst({
      where: { id, companyId, deletedAt: null },
    });
    if (!quotation) throw new NotFoundException({ code: 'QUOTATION_NOT_FOUND', message: 'Quotation not found' });
    if (quotation.status !== QuotationStatus.DRAFT) {
      throw new BadRequestException({ code: 'QUOTE_ISSUED_LOCKED', message: 'This quotation has been issued and can no longer be edited. Start a revision instead.' });
    }
    return quotation;
  }

  private async activeCustomer(companyId: string, customerId: string) {
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, companyId, deletedAt: null },
      select: {
        id: true,
        code: true,
        nameEn: true,
        nameAr: true,
        phone: true,
        email: true,
        taxNumber: true,
        address: true,
        isActive: true,
      },
    });
    if (!customer) throw new BadRequestException({ code: 'CUSTOMER_MISSING', message: 'The customer does not exist' });
    if (!customer.isActive) throw new BadRequestException({ code: 'CUSTOMER_INACTIVE', message: 'The customer is inactive' });

    // The offer's currency is the company's unless somebody chose another;
    // there is no per-customer currency column to guess from.
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: { currency: true },
    });
    return { ...customer, currency: company?.currency ?? 'EGP' };
  }

  private async prepare(
    companyId: string,
    dto: CreateQuotationDto,
    maximum: string,
    taxRate: string,
  ): Promise<PreparedQuotation> {
    const limit = new Prisma.Decimal(maximum);
    const quoteTaxRate = new Prisma.Decimal(taxRate ?? '0');
    const preparedTables: PreparedQuotationTable[] = [];

    // One query for every item named, rather than one per line.
    const itemIds = [...new Set(
      dto.tables.flatMap((table) => table.lines.map((line) => line.itemId)).filter((id): id is string => !!id),
    )];
    const items = itemIds.length
      ? await this.prisma.item.findMany({
          where: { id: { in: itemIds }, companyId, deletedAt: null },
          select: { id: true, code: true, nameEn: true, nameAr: true, unit: true, salePrice: true, countryOfOrigin: true, isActive: true },
        })
      : [];
    const itemMap = new Map(items.map((item) => [item.id, item]));

    for (const [tableIndex, rawTable] of dto.tables.entries()) {
      const title = rawTable.title.trim();
      if (!title) throw new BadRequestException({ code: 'QUOTE_TABLE_TITLE', message: `Table ${tableIndex + 1}: give the table a title` });
      const lines: PreparedQuotationLine[] = [];

      for (const [lineIndex, rawLine] of rawTable.lines.entries()) {
        const where = `Table ${tableIndex + 1}, line ${lineIndex + 1}`;
        const quantity = this.positive(rawLine.quantity, `${where}: quantity`);
        const item = rawLine.itemId ? itemMap.get(rawLine.itemId) : null;
        if (rawLine.itemId && !item) {
          throw new BadRequestException({ code: 'QUOTE_ITEM_MISSING', message: `${where}: the item does not exist` });
        }
        if (item && !item.isActive) {
          throw new BadRequestException({ code: 'QUOTE_ITEM_INACTIVE', message: `${where}: the item is inactive` });
        }
        const unitPrice = rawLine.unitPrice === undefined || rawLine.unitPrice === ''
          ? (item?.salePrice ?? new Prisma.Decimal(0))
          : this.nonNegative(rawLine.unitPrice, `${where}: unit price`);
        const description = (rawLine.description ?? '').trim()
          || (item ? `${item.code} ${item.nameEn}` : '');
        if (!description) {
          throw new BadRequestException({ code: 'QUOTE_ITEM_OR_TEXT', message: `${where}: give either an item or a description` });
        }
        const lineTotal = quantity.mul(unitPrice).toDecimalPlaces(MONEY_SCALE);
        lines.push({
          lineNumber: lineIndex + 1,
          itemId: item?.id ?? null,
          description,
          countryOfOrigin: (rawLine.countryOfOrigin ?? item?.countryOfOrigin ?? '').trim() || null,
          unit: (rawLine.unit ?? item?.unit ?? '').trim() || null,
          quantity,
          unitPrice,
          lineTotal,
          customValues: rawLine.customValues ?? {},
        });
      }

      const subTotal = lines.reduce((sum, line) => sum.plus(line.lineTotal), new Prisma.Decimal(0));
      let discount: ResolvedDiscount;
      try {
        discount = resolveDiscount(subTotal, {
          type: rawTable.discountType,
          percent: rawTable.discountPercent,
          amount: rawTable.discountAmount,
        });
        assertDiscountLimit(discount.percent, limit, `Table ${tableIndex + 1}`);
      } catch (error) {
        throw this.discountFailure(error, `Table ${tableIndex + 1}`);
      }

      preparedTables.push({
        title,
        sortOrder: tableIndex + 1,
        // An omitted or empty per-table layout inherits the quotation's;
        // a present one is validated on its own so one bad table cannot
        // hide behind another table's good layout.
        columns: rawTable.columns?.length
          ? this.columnData(rawTable.columns, `Table ${tableIndex + 1}`)
          : null,
        discount,
        subTotal,
        netTotal: discount.net,
        lines,
      });
    }

    const subTotal = preparedTables.reduce(
      (sum, table) => sum.plus(table.subTotal),
      new Prisma.Decimal(0),
    );
    const tableDiscountTotal = preparedTables.reduce(
      (sum, table) => sum.plus(table.discount.amount),
      new Prisma.Decimal(0),
    );
    const nets = preparedTables.map((table) => table.netTotal);

    let allocation: ReturnType<typeof allocateDocumentDiscount>;
    try {
      allocation = allocateDocumentDiscount(nets, {
        type: dto.discountType,
        percent: dto.discountPercent,
        amount: dto.discountAmount,
      });
      assertDiscountLimit(
        effectiveDiscountPercent(subTotal, tableDiscountTotal.plus(allocation.discount.amount)),
        limit,
        'Quotation',
      );
    } catch (error) {
      throw this.discountFailure(error, 'Quotation');
    }

    const discountTotal = tableDiscountTotal.plus(allocation.discount.amount);
    // Tax is charged exactly once, on the net value after every discount.
    const taxable = subTotal.minus(discountTotal);
    const taxAmount = taxable.mul(quoteTaxRate).div(100).toDecimalPlaces(MONEY_SCALE);
    return {
      tables: preparedTables,
      documentDiscount: allocation.discount,
      subTotal,
      discountTotal,
      totalAmount: taxable.plus(taxAmount),
      taxRate: quoteTaxRate,
      taxAmount,
    };
  }

  /// The exact content of an issued offer. Built once and stored.
  private async snapshotContent(companyId: string, quotation: QuotationWithRelations, client: Pick<Prisma.TransactionClient, 'company'> = this.prisma): Promise<QuotationSnapshot> {
    const company = await this.companyHeader(companyId, client);
    return {
      quotationNumber: quotation.quotationNumber,
      quotationDate: quotation.quotationDate.toISOString().slice(0, 10),
      validUntil: quotation.validUntil?.toISOString().slice(0, 10) ?? null,
      currency: quotation.currency,
      version: quotation.version,
      status: quotation.status,
      customer: {
        code: quotation.customer.code,
        nameEn: quotation.customer.nameEn,
        nameAr: quotation.customer.nameAr,
        phone: quotation.customer.phone,
        email: quotation.customer.email,
        taxNumber: quotation.customer.taxNumber,
        address: quotation.customer.address,
      },
      company: {
        nameEn: company.nameEn,
        nameAr: company.nameAr,
        taxId: company.taxId,
        commercialRegistration: company.commercialRegistration,
        phone: company.phone,
        email: company.email,
        address: company.addressEn || company.address,
        addressAr: company.addressAr || company.address,
      },
      // The offer's own switch, not today's company default: an issued offer
      // must keep printing what it printed when it was issued.
      showTaxId: quotation.showTaxId,
      subject: quotation.subject,
      columns: this.columnsOf(quotation.columns),
      managerName: quotation.managerName,
      responsibleName: quotation.responsibleName,
      responsiblePhone: quotation.responsiblePhone,
      notes: quotation.notes,
      terms: quotation.terms,
      discountType: quotation.discountType,
      discountPercent: quotation.discountPercent.toFixed(RATE_SCALE),
      discountAmount: quotation.discountAmount.toFixed(MONEY_SCALE),
      tables: quotation.tables.map((table) => ({
        title: table.title,
        sortOrder: table.sortOrder,
        // Frozen per table, like everything else in the snapshot: the
        // layout this section printed with when the offer was issued.
        columns: this.effectiveColumns(table.columns, quotation.columns),
        subTotal: table.subTotal.toFixed(MONEY_SCALE),
        discountPercent: table.discountPercent.toFixed(RATE_SCALE),
        discountAmount: table.discountAmount.toFixed(MONEY_SCALE),
        netTotal: table.netTotal.toFixed(MONEY_SCALE),
        lines: table.lines.map((line) => ({
          itemCode: line.item?.code ?? null,
          description: line.description,
          countryOfOrigin: line.countryOfOrigin,
          unit: line.unit,
          quantity: line.quantity.toFixed(MONEY_SCALE),
          unitPrice: line.unitPrice.toFixed(MONEY_SCALE),
          lineTotal: line.lineTotal.toFixed(MONEY_SCALE),
          customValues: (line.customValues as Record<string, string>) ?? {},
        })),
      })),
      totals: {
        subTotal: quotation.subTotal.toFixed(MONEY_SCALE),
        discountTotal: quotation.discountTotal.toFixed(MONEY_SCALE),
        totalAmount: quotation.totalAmount.toFixed(MONEY_SCALE),
        taxRate: (quotation.taxRate ?? new Prisma.Decimal(0)).toFixed(RATE_SCALE),
        taxAmount: (quotation.taxAmount ?? new Prisma.Decimal(0)).toFixed(MONEY_SCALE),
      },
      design:
        quotation.design && typeof quotation.design === 'object' && !Array.isArray(quotation.design)
          ? (quotation.design as Record<string, unknown>)
          : {},
    };
  }

  private toResponse(quotation: QuotationWithRelations, detail: boolean) {
    const response: Record<string, unknown> = {
      id: quotation.id,
      quotationNumber: quotation.quotationNumber,
      quotationDate: quotation.quotationDate.toISOString().slice(0, 10),
      validUntil: quotation.validUntil?.toISOString().slice(0, 10) ?? null,
      status: quotation.status.toLowerCase(),
      currency: quotation.currency,
      version: quotation.version,
      revisionOfId: quotation.revisionOfId,
      customer: quotation.customer,
      notes: quotation.notes,
      terms: quotation.terms,
      discountType: quotation.discountType,
      discountPercent: quotation.discountPercent.toFixed(RATE_SCALE),
      discountAmount: quotation.discountAmount.toFixed(MONEY_SCALE),
      subTotal: quotation.subTotal.toFixed(MONEY_SCALE),
      discountTotal: quotation.discountTotal.toFixed(MONEY_SCALE),
      totalAmount: quotation.totalAmount.toFixed(MONEY_SCALE),
      taxRate: (quotation.taxRate ?? new Prisma.Decimal(0)).toFixed(RATE_SCALE),
      taxAmount: (quotation.taxAmount ?? new Prisma.Decimal(0)).toFixed(MONEY_SCALE),
      managerName: quotation.managerName,
      responsibleName: quotation.responsibleName,
      responsiblePhone: quotation.responsiblePhone,
      showTaxId: quotation.showTaxId,
      subject: quotation.subject,
      columns: this.columnsOf(quotation.columns),
      design: quotation.design && typeof quotation.design === 'object' && !Array.isArray(quotation.design)
        ? quotation.design : {},
      issuedAt: quotation.issuedAt?.toISOString() ?? null,
      sentAt: quotation.sentAt?.toISOString() ?? null,
      acceptedAt: quotation.acceptedAt?.toISOString() ?? null,
      rejectedAt: quotation.rejectedAt?.toISOString() ?? null,
      expiredAt: quotation.expiredAt?.toISOString() ?? null,
      snapshotAt: quotation.snapshotAt?.toISOString() ?? null,
      convertedInvoiceId: quotation.convertedInvoiceId,
      convertedAt: quotation.convertedAt?.toISOString() ?? null,
      convertedInvoice: quotation.convertedInvoice
        ? {
            id: quotation.convertedInvoice.id,
            invoiceNumber: quotation.convertedInvoice.invoiceNumber,
            totalAmount: quotation.convertedInvoice.totalAmount.toFixed(MONEY_SCALE),
            status: quotation.convertedInvoice.status.toLowerCase(),
          }
        : null,
      canEdit: quotation.status === QuotationStatus.DRAFT,
      canConvert: quotation.status === QuotationStatus.ACCEPTED && !quotation.convertedInvoiceId,
    };
    if (detail) {
      response.tables = quotation.tables.map((table) => ({
        id: table.id,
        title: table.title,
        sortOrder: table.sortOrder,
        // The layout in force for this table (its own when it has one, the
        // quotation's otherwise), so the editor reopens exactly what was
        // saved instead of rebuilding every section from one shared list.
        columns: this.effectiveColumns(table.columns, quotation.columns),
        discountType: table.discountType,
        discountPercent: table.discountPercent.toFixed(RATE_SCALE),
        discountAmount: table.discountAmount.toFixed(MONEY_SCALE),
        subTotal: table.subTotal.toFixed(MONEY_SCALE),
        discountTotal: table.discountTotal.toFixed(MONEY_SCALE),
        netTotal: table.netTotal.toFixed(MONEY_SCALE),
        lines: table.lines.map((line) => ({
          id: line.id,
          lineNumber: line.lineNumber,
          itemId: line.itemId,
          itemCode: line.item?.code ?? null,
          itemNameEn: line.item?.nameEn ?? null,
          itemNameAr: line.item?.nameAr ?? null,
          description: line.description,
          countryOfOrigin: line.countryOfOrigin,
          unit: line.unit,
          quantity: line.quantity.toFixed(MONEY_SCALE),
          unitPrice: line.unitPrice.toFixed(MONEY_SCALE),
          lineTotal: line.lineTotal.toFixed(MONEY_SCALE),
          // The editor reads these back when an existing offer is opened.
          // Without them a saved custom column looked empty, and the next save
          // wrote the empty values over the real ones.
          customValues: (line.customValues as Record<string, string>) ?? {},
        })),
      }));
      response.events = quotation.events.map((event) => ({
        id: event.id,
        type: event.type.toLowerCase(),
        fromStatus: event.fromStatus?.toLowerCase() ?? null,
        toStatus: event.toStatus?.toLowerCase() ?? null,
        note: event.note,
        userId: event.userId,
        createdAt: event.createdAt.toISOString(),
      }));
      response.contentSnapshot = quotation.contentSnapshot ?? null;
    }
    return response;
  }

  // ------------------------------------------------------------------ types

  /// Deliberately narrow: only what the document needs to print itself.
  // (declared as an interface below the class for readability)

  private status(value: string): QuotationStatus | null {
    const upper = value.trim().toUpperCase();
    const values = Object.values(QuotationStatus) as string[];
    return values.includes(upper) ? (upper as QuotationStatus) : null;
  }

  private date(value: string, field: string): Date {
    if (!DATE_ONLY.test(value.slice(0, 10))) {
      throw new BadRequestException({ code: 'FIELD_BAD_DATE', message: `${field} must be a date`, field });
    }
    const date = new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
    if (Number.isNaN(date.getTime())) throw new BadRequestException({ code: 'FIELD_BAD_DATE', message: `${field} is not a valid date`, field });
    return date;
  }

  private decimal(value: string, field: string): Prisma.Decimal {
    try {
      const number = new Prisma.Decimal(value);
      if (!number.isFinite()) throw new Error('non-finite decimal');
      return number;
    } catch {
      throw new BadRequestException({ code: 'FIELD_BAD_NUMBER', message: `${field} must be a number`, field });
    }
  }

  private positive(value: string, field: string): Prisma.Decimal {
    const number = this.decimal(value, field).toDecimalPlaces(MONEY_SCALE);
    if (number.lessThanOrEqualTo(0)) throw new BadRequestException({ code: 'FIELD_POSITIVE', message: `${field} must be greater than zero`, field });
    return number;
  }

  private nonNegative(value: string, field: string): Prisma.Decimal {
    const number = this.decimal(value, field);
    if (number.isNegative()) throw new BadRequestException({ code: 'FIELD_NOT_NEGATIVE', message: `${field} cannot be negative`, field });
    return number.toDecimalPlaces(MONEY_SCALE);
  }

  /// The columns an offer prints. A stored layout always wins; an offer that
  /// never chose one prints the standard six, exactly as it did before this
  /// feature existed.
  private columnsOf(raw: unknown): QuotationColumn[] {
    return normalizeColumns(raw);
  }

  /// The layout one table actually uses: its own when it has one, the
  /// quotation-level layout it inherits otherwise.
  private effectiveColumns(
    tableRaw: unknown,
    quotationRaw: unknown,
  ): QuotationColumn[] {
    return normalizeColumns(tableRaw ?? quotationRaw);
  }

  /// Validates what the editor sent before it is stored.
  ///
  /// A key is either one of the built-in fields or a user-defined column —
  /// free text the editor generated, in any language. An earlier version of
  /// this check rejected every non-built-in key as "unknown", which made
  /// the editor's custom columns unsavable while the DTO and the printer
  /// both accepted them; the refusal is now about shape, not vocabulary:
  /// blank keys, a key too long to head a column, a key carrying control
  /// characters, the same key twice (including redefining a built-in field
  /// under its own key), and a layout with nothing visible.
  private columnData(
    raw?: Array<{
      key: string;
      labelEn?: string | null;
      labelAr?: string | null;
      visible?: boolean;
      width?: number;
      numeric?: boolean;
      kind?: string;
    }>,
    where = 'Quotation',
  ): QuotationColumn[] {
    if (!raw || raw.length === 0) return standardColumns();
    const seen = new Set<string>();
    for (const entry of raw) {
      const key = (entry.key ?? '').trim();
      if (!key) {
        throw new BadRequestException({ code: 'QUOTATIONS_COLUMN_DATA_E192', message: `${where}: اسم العمود فارغ. أعطِ كل عمود اسمًا قبل الحفظ. / A column has no name. Name every column before saving.` });
      }
      if (key.length > COLUMN_KEY_MAX_LENGTH) {
        throw new BadRequestException({ code: 'QUOTATIONS_COLUMN_DATA_E193', message: `${where}: اسم العمود أطول من ${COLUMN_KEY_MAX_LENGTH} حرفًا. اختصره ليصبح عنوانًا. / ` +
            `The column name is longer than ${COLUMN_KEY_MAX_LENGTH} characters; shorten it to a heading.`, params: { max: COLUMN_KEY_MAX_LENGTH } });
      }
      // The key reaches the HTML table, the workbook and the saved JSON, so a
      // control character is refused rather than sanitised behind the user's back.
      if (/[\u0000-\u001f\u007f]/.test(key)) {
        throw new BadRequestException({ code: 'QUOTATIONS_COLUMN_DATA_E194', message: `${where}: اسم العمود يحتوي على محرف غير صالح. / A column name contains an invalid character.` });
      }
      if (seen.has(key)) {
        throw new BadRequestException({ code: 'QUOTATIONS_COLUMN_DATA_E195', message: `${where}: العمود "${key}" مكرر. لا يمكن تكرار العمود نفسه أو إعادة تعريف عمود مدمج. / The column "${key}" is listed twice; a column — built-in or custom — may appear only once.`, params: { key: key } });
      }
      seen.add(key);
    }
    const columns = normalizeColumns(raw).map((column) => {
      // Older editors sent the person's typed name AS the key with no
      // labels. Keep reading those layouts the way they were meant: the
      // key is the heading in both languages.
      if (!COLUMN_LABELS[column.key] && !column.labelEn && !column.labelAr) {
        return { ...column, labelEn: column.key, labelAr: column.key };
      }
      return column;
    });
    if (!columns.some((column) => column.visible)) {
      throw new BadRequestException({ code: 'QUOTATIONS_COLUMN_DATA_E196', message: `${where}: أبقِ عمودًا واحدًا ظاهرًا على الأقل. / Keep at least one column visible.` });
    }
    return columns;
  }

  private text(value: string | null | undefined): string | null {
    if (value === null || value === undefined) return null;
    const trimmed = value.trim();
    return trimmed.length === 0 ? null : trimmed;
  }

  /// A refused discount keeps its reviewed code and values; anything else is
  /// reported with the place it happened.
  private discountFailure(error: unknown, subject: string): Error {
    if (error instanceof DiscountError) return error;
    return new BadRequestException({ code: 'DISCOUNT_NOT_APPLIED', message: this.discountMessage(error, subject) });
  }

  private discountMessage(error: unknown, subject: string): string {
    if (error instanceof DiscountError) return `${subject}: ${error.message}`;
    if (error instanceof Error) return `${subject}: ${error.message}`;
    return `${subject}: the discount could not be applied`;
  }
}
