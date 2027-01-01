import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { companyTodayDate } from '../../common/time/company-today';
import { InvoiceStatus, Prisma, StockDirection, StockDocumentKind } from '@prisma/client';
import { NotificationsService } from '../notifications/notifications.service';
import { STOCK_VOUCHER_PENDING_APPROVAL, WRITEOFF_PENDING_APPROVAL, dedupeKey } from '../notifications/notification-kinds';
import { randomUUID } from 'node:crypto';

import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CompanySettingsService } from '../../common/settings/company-settings.module';
import {
  exactBaseQuantity,
  movementUnitSnapshot,
  parseDocumentQuantity,
  parseFactor,
  resolveUnitSelection,
} from '../../common/units/unit-math';
import { orderCreationIdentity } from '../../common/units/order-creation-identity';
import type { ItemUnitLike } from '../../common/units/unit-math';
import { selectLotsFefo } from '../../common/warehouse/batch-policy';
import { StockLedgerService } from '../../common/warehouse/stock-ledger.service';
import { WarehouseService, type WarehouseScope } from '../../common/warehouse/warehouse.service';
import { AccountMapService } from '../accounting/account-map.service';
import { CostCentersService } from '../accounting/cost-centers.service';
import { DocumentNumberService } from '../accounting/document-number.service';
import { PostingService } from '../accounting/posting.service';
import { takeOriginalStockMovement } from './original-stock-movement';
import { addToLotCost, removeFromLotCost } from './lot-primary-location';

const MONEY_SCALE = 4;

export interface StockDocumentLineInput {
  itemId: string;
  /** Existing line identity, used only when editing a saved voucher. */
  id?: string;
  /** Adjustment: signed change. Count: ignored (countedQuantity is used). */
  quantity?: string | number;
  countedQuantity?: string | number;
  /**
   * The unit the person counted in, e.g. "carton" for a stock count entered as
   * "3 cartons". The saved conversion factor of that unit turns the figure
   * into base units, which is what stock and value are kept in. Omitted means
   * the item's base unit.
   */
  unit?: string;
  /**
   * The cost of one unit as entered: with `unitName: "carton"` and quantity
   * 25, 24 means 24.00 per carton and the line is worth 600. Stock and the
   * ledger are kept per base unit, so the service divides the entered cost by
   * the chosen unit's factor. A keeper's catalogue price is per base unit and
   * is not converted.
   */
  unitCost?: string | number;
  notes?: string;
  /** Optional chosen unit; quantity/countedQuantity are expressed in it. */
  unitName?: string;
  unitId?: string;
  /** The lot this line moves or destroys. */
  batchId?: string;
  /** The shelf the goods sat on, when the document names one. */
  storageLocationId?: string;
  /** Transfer only: the shelf of the receiving warehouse the goods go onto. Optional; omitted means they arrive unlocated. */
  toStorageLocationId?: string;
}

/**
 * Stock changes that are not an invoice: adjustments, transfers, counts and
 * write-offs.
 *
 * Each one writes stock movements and - where the value of the stock changes -
 * a journal entry, in a single transaction. The rule is the same one the
 * invoices follow, which is what keeps the stock ledger and the general ledger
 * from ever telling two different stories.
 *
 * Valuation is the weighted average: an issue leaves at the average cost of
 * what is on hand, an addition brings in exactly what it cost.
 *
 * Two document families live here side by side:
 *  - stock vouchers (PR70 workflow): RECEIPT/ISSUE adjustments with an
 *    edit version, a REVIEW -> APPROVE workflow and creation-request
 *    idempotency on the stock_document_creation_requests table;
 *  - plain documents, including WRITE_OFF: approved by a different person
 *    (approve()) and deduplicated by the idempotencyKey column.
 */
@Injectable()
export class StockDocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly numbers: DocumentNumberService,
    private readonly posting: PostingService,
    private readonly accounts: AccountMapService,
    private readonly audit: AuditService,
    private readonly settings: CompanySettingsService,
    private readonly warehouses: WarehouseService,
    private readonly costCenters: CostCentersService,
    private readonly ledger: StockLedgerService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  /// The day a document belongs to decides whether it sits in a finished
  /// year. The list and the detail both say so, so a reversal confirmation
  /// can warn that the reversal lands in today's open period instead of
  /// rewriting the closed one.
  private async closedPeriodRanges(companyId: string) {
    return this.prisma.fiscalPeriod.findMany({
      where: { companyId, status: 'CLOSED' },
      select: { startDate: true, endDate: true },
    });
  }

  private static sitsInClosedPeriod(documentDate: Date, closed: Array<{ startDate: Date; endDate: Date }>): boolean {
    const day = documentDate.toISOString().slice(0, 10);
    return closed.some(
      (period) => period.startDate.toISOString().slice(0, 10) <= day && day <= period.endDate.toISOString().slice(0, 10),
    );
  }

  async findAll(
    companyId: string,
    query: { kind?: string; q?: string; voucherOnly?: boolean; branchId?: string; from?: string; to?: string; page?: number; pageSize?: number } = {},
    voucherBranchId?: string | null,
    warehouseScope: WarehouseScope = null,
  ) {
    const page = Math.max(query.page ?? 1, 1);
    const pageSize = Math.min(Math.max(query.pageSize ?? 50, 1), 200);

    const where: Prisma.StockDocumentWhereInput = { companyId, deletedAt: null };
    // Ordinary stock documents retain their existing company-wide policy;
    // vouchers are visible only in the signed-in user's own branch.
    // Undefined is reserved for internal trusted service callers.
    if (voucherBranchId !== undefined) where.AND = [{ OR: [
      { voucherKind: null }, ...(voucherBranchId ? [{ branchId: voucherBranchId }] : []),
    ] }];
    // Per-user warehouse grants scope the list when the company uses them:
    // a document that touches a warehouse the user may not see is hidden.
    // Null scope means "no restriction" (grants not in use).
    if (warehouseScope !== null) {
      const ids = warehouseScope;
      const and: Prisma.StockDocumentWhereInput[] = Array.isArray(where.AND)
        ? [...(where.AND as Prisma.StockDocumentWhereInput[])]
        : where.AND
          ? [where.AND as Prisma.StockDocumentWhereInput]
          : [];
      and.push({
        OR: [
          { fromWarehouseId: null, toWarehouseId: null },
          { fromWarehouseId: null, toWarehouseId: { in: ids } },
          { fromWarehouseId: { in: ids }, toWarehouseId: null },
          { fromWarehouseId: { in: ids }, toWarehouseId: { in: ids } },
        ],
      });
      where.AND = and;
    }
    if (query.kind) {
      const kind = query.kind.toUpperCase();
      if (!Object.values(StockDocumentKind).includes(kind as StockDocumentKind)) {
        throw new BadRequestException({ code: 'STOCKDOC_KIND_UNKNOWN', message: `Unknown stock document kind: ${query.kind}` });
      }
      where.kind = kind as StockDocumentKind;
    }
    if (query.voucherOnly) where.voucherKind = { not: null };
    if (query.q !== undefined) {
      if (typeof query.q !== 'string' || query.q.trim().length > 120) {
        throw new BadRequestException({ code: 'STOCKDOC_SEARCH_TOO_LONG', message: 'Search must be text of at most 120 characters' });
      }
      const term = query.q.trim();
      if (term) where.OR = [
        { documentNumber: { contains: term, mode: 'insensitive' } },
        { counterpartyName: { contains: term, mode: 'insensitive' } },
        { reason: { contains: term, mode: 'insensitive' } },
      ];
    }
    if (query.branchId) where.branchId = query.branchId;
    if (query.from || query.to) {
      where.documentDate = {};
      if (query.from) (where.documentDate as Prisma.DateTimeFilter).gte = new Date(query.from);
      if (query.to) (where.documentDate as Prisma.DateTimeFilter).lte = new Date(query.to);
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.stockDocument.findMany({
        where,
        orderBy: [{ documentDate: 'desc' }, { documentNumber: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          lines: true,
          branch: { select: { code: true, nameEn: true, nameAr: true } },
          costCenter: { select: { id: true, code: true, nameEn: true, nameAr: true } },
          fromWarehouse: { select: { id: true, code: true, nameEn: true, nameAr: true } },
          toWarehouse: { select: { id: true, code: true, nameEn: true, nameAr: true } },
        },
      }),
      this.prisma.stockDocument.count({ where }),
    ]);

    // Who raised and who posted each document. The columns are ids, so the
    // names are read once for the page rather than asked for per row.
    const userIds = [
      ...new Set(
        items
          .flatMap((document) => [document.createdBy, document.postedBy, document.approvedBy])
          .filter((id): id is string => typeof id === 'string' && id !== ''),
      ),
    ];
    const users = userIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: userIds }, companyId },
          select: { id: true, username: true },
        })
      : [];
    const userName = new Map(users.map((user) => [user.id, user.username]));

    const closed = await this.closedPeriodRanges(companyId);

    return {
      items: items.map((document) => ({
        ...this.toSummary({
          ...document,
          createdByName: document.createdBy ? userName.get(document.createdBy) ?? null : null,
          postedByName: document.postedBy ? userName.get(document.postedBy) ?? null : null,
          approvedByName: document.approvedBy ? userName.get(document.approvedBy) ?? null : null,
        }),
        periodClosed: StockDocumentsService.sitsInClosedPeriod(document.documentDate, closed),
        lineCount: document.lines.length,
        totalQuantity: document.lines
          .reduce((sum, line) => sum.plus(line.quantity), new Prisma.Decimal(0))
          .toFixed(MONEY_SCALE),
      })),
      total,
      page,
      pageSize,
    };
  }

  /// The warehouse-grant check for a document action. The goods land in the
  /// warehouse the document names, or in the branch's default warehouse when
  /// it names none, so an omitted warehouse id must never skip the check.
  async assertDocumentWarehouseAccess(
    user: import('../../common/warehouse/warehouse-access').WarehouseAccessUser | null | undefined,
    companyId: string,
    branchId: string | null | undefined,
    warehouseId: string | null | undefined,
    action: import('../../common/warehouse/warehouse-access').WarehouseAction,
    hasItemLines: boolean,
  ): Promise<void> {
    await this.warehouses.assertAccessForNewDocument(user, companyId, branchId, warehouseId, action, hasItemLines);
  }

  async findOne(
    companyId: string,
    id: string,
    mayReadCost = true,
    voucherBranchId?: string | null,
    warehouseIds?: string[],
    branchIds?: string[] | null,
  ) {
    const document = await this.prisma.stockDocument.findFirst({
      where: {
        id, companyId, deletedAt: null,
        ...(branchIds !== undefined && branchIds !== null ? { branchId: { in: branchIds } } : {}),
        ...(warehouseIds ? { OR: [
          { fromWarehouseId: { in: warehouseIds } },
          { toWarehouseId: { in: warehouseIds } },
        ] } : {}),
      },
      include: {
        branch: { select: { code: true, nameEn: true, nameAr: true } },
        costCenter: { select: { id: true, code: true, nameEn: true, nameAr: true } },
        fromWarehouse: { select: { id: true, code: true, nameEn: true, nameAr: true } },
        toWarehouse: { select: { id: true, code: true, nameEn: true, nameAr: true } },
        lines: {
          orderBy: { lineNumber: 'asc' },
          include: {
            item: { select: { code: true, nameEn: true, nameAr: true, unit: true } },
            // A write-off names the goods it destroys and the shelf they sat
            // on. Printing only the item left the reader unable to tell two
            // lots of the same product apart - which is the whole point of
            // destroying one of them.
            batch: { select: { id: true, batchNumber: true, expiryDate: true } },
            storageLocation: { select: { id: true, code: true, nameEn: true, nameAr: true } },
          },
        },
      },
    });
    if (!document || (document.voucherKind && voucherBranchId !== undefined && document.branchId !== voucherBranchId)) {
      throw new NotFoundException({ code: 'STOCK_DOCUMENT_NOT_FOUND', message: 'Stock document not found' });
    }

    // The paper names who raised and who posted it, so the detail resolves the
    // two ids the same way the list does.
    const userIds = [document.createdBy, document.postedBy, document.approvedBy].filter(
      (value): value is string => typeof value === 'string' && value !== '',
    );
    const users = userIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: userIds }, companyId },
          select: { id: true, username: true },
        })
      : [];
    const userName = new Map(users.map((user) => [user.id, user.username]));

    const closed = await this.closedPeriodRanges(companyId);

    return {
      ...this.toSummary({
        ...document,
        createdByName: document.createdBy ? userName.get(document.createdBy) ?? null : null,
        postedByName: document.postedBy ? userName.get(document.postedBy) ?? null : null,
        approvedByName: document.approvedBy ? userName.get(document.approvedBy) ?? null : null,
      }),
      periodClosed: StockDocumentsService.sitsInClosedPeriod(document.documentDate, closed),
      lines: document.lines.map((line) => ({
        id: line.id,
        lineNumber: line.lineNumber,
        itemId: line.itemId,
        itemCode: line.item.code,
        itemNameEn: line.item.nameEn,
        itemNameAr: line.item.nameAr,
        unit: line.unitName ?? line.item.unit,
        unitName: line.unitName ?? null,
        unitFactor:
          line.unitFactor === null || line.unitFactor === undefined
            ? null
            : line.unitFactor.toFixed(6),
        unitQuantity: (line.unitQuantity ?? line.quantity).toFixed(MONEY_SCALE),
        quantity: line.quantity.toFixed(MONEY_SCALE),
        baseQuantity: line.quantity.toFixed(MONEY_SCALE),
        // Unit cost is a cost figure: withheld when the caller lacks cost.read;
        // the document and its quantities remain fully readable.
        unitCost: mayReadCost ? line.unitCost.toFixed(MONEY_SCALE) : null,
        // The same cost expressed per the unit the person entered, so an edit
        // reopens on the figure they wrote and the screen can show what one
        // carton cost while the saved line keeps the base unit.
        unitCostEntered: mayReadCost
          ? line.unitCost.mul(line.unitFactor ?? new Prisma.Decimal(1)).toDecimalPlaces(MONEY_SCALE).toFixed(MONEY_SCALE)
          : null,
        totalCost: mayReadCost ? (line.totalCost ?? line.unitCost.mul(line.quantity)).toFixed(MONEY_SCALE) : null,
        countedQuantity: line.countedQuantity?.toFixed(MONEY_SCALE) ?? null,
        notes: line.notes,
        batchId: line.batchId ?? null,
        batchNumber: line.batch?.batchNumber ?? null,
        expiryDate: line.batch?.expiryDate?.toISOString().slice(0, 10) ?? null,
        storageLocationId: line.storageLocationId ?? null,
        toStorageLocationId: (line as { toStorageLocationId?: string | null }).toStorageLocationId ?? null,
        storageLocationCode: line.storageLocation?.code ?? null,
        storageLocationNameEn: line.storageLocation?.nameEn ?? null,
        storageLocationNameAr: line.storageLocation?.nameAr ?? null,
      })),
    };
  }

  /// The key's own rules, in the words the person at the counter reads.
  ///
  /// The shared order identity refuses a key that is too short, too long, or
  /// carries a character a URL cannot: a correct refusal, in English, written
  /// for a client library. The storekeeper who typed a long issue key saw it,
  /// so the same refusal is repeated here in Arabic, with the limit spelled
  /// out and nothing written.
  private identityOf(
    dto: { kind?: string },
    idempotencyKey: string,
  ): { key: string; hash: string } {
    try {
      return orderCreationIdentity({ ...dto, idempotencyKey } as unknown as Record<string, unknown>)!;
    } catch (error) {
      const code = error instanceof BadRequestException
        ? (error.getResponse() as { code?: string } | undefined)?.code
        : undefined;
      if (code !== 'IDEMPOTENCY_KEY_INVALID') throw error;
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_INVALID',
        message:
          'معرّف الطلب لازم يكون من ١٦ لـ١٢٨ حرفًا، وبحروف وأرقام ونقطة ونقطتين وشرطة وشرطة سفلية بس. مفيش مستند اتسجل. ' +
          '/ idempotencyKey must contain 16-128 safe characters; nothing was saved.',
        params: { minLength: 16, maxLength: 128 },
      });
    }
  }

  async create(
    companyId: string,
    branchId: string | null,
    userId: string,
    dto: {
      kind: string;
      idempotencyKey?: string;
      voucherKind?: string;
      counterpartyName?: string;
      branchId?: string;
      fromBranchId?: string;
      toBranchId?: string;

      /// A transfer may name the warehouse the goods leave and the one they
      /// arrive at instead of two branches.
      fromWarehouseId?: string;
      toWarehouseId?: string;
      documentDate: string;
      reason?: string;
      notes?: string;

      /// The centre that bears an adjustment's loss or gain. Refused on a
      /// transfer, which moves value between two balance-sheet places.
      costCenterId?: string;

      lines: StockDocumentLineInput[];
      /// Optional attachment carried with a write-off (photo, certificate).
      attachmentName?: string;
      attachmentPath?: string;
    },
    mayReadCostOrOptions: boolean | { idempotencyKey?: string; statedLineCost?: boolean } = true,
    optionsArg: { idempotencyKey?: string; statedLineCost?: boolean } = {},
  ) {
    const mayReadCost = typeof mayReadCostOrOptions === 'boolean' ? mayReadCostOrOptions : true;
    const options = typeof mayReadCostOrOptions === 'object' && mayReadCostOrOptions !== null
      ? mayReadCostOrOptions
      : optionsArg;
    const targetBranch = dto.branchId ?? dto.toBranchId ?? branchId;
    if (!targetBranch) throw new BadRequestException({ code: 'USER_NO_BRANCH', message: 'The signed-in user is not assigned to a branch' });
    const idempotencyKey = String(options.idempotencyKey ?? dto.idempotencyKey ?? '').trim() || null;
    const identity = idempotencyKey ? this.identityOf(dto, idempotencyKey) : null;
    const voucherKind = dto.voucherKind === undefined ? null : String(dto.voucherKind).toUpperCase();
    if (voucherKind !== null && !['RECEIPT', 'ISSUE'].includes(voucherKind)) throw new BadRequestException({ code: 'STOCKVOUCHER_KIND_UNKNOWN', message: 'Unknown stock voucher kind' });
    // A storekeeper without the cost permission may still receive goods by
    // quantity. Their lines are priced from the item's own purchase price (0
    // when none is set); anyone with the cost permission can correct the cost
    // on the draft before it is posted. A cost they send anyway is ignored.
    if (voucherKind && (!branchId || branchId !== targetBranch)) throw new BadRequestException({ code: 'STOCKVOUCHER_OTHER_BRANCH', message: 'Stock voucher must belong to the signed-in branch' });
    if (voucherKind && !identity) throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_INVALID', message: 'idempotencyKey is required for stock vouchers' });

    // The request fingerprint is the authority for retries. A document key
    // alone is not enough: reusing it with a different payload must conflict.

      const kind = String(dto.kind ?? '').toUpperCase() as StockDocumentKind;
      if (!Object.values(StockDocumentKind).includes(kind)) {
        throw new BadRequestException({ code: 'STOCKDOC_KIND_INVALID', message: 'kind must be ADJUSTMENT, TRANSFER, COUNT, WRITE_OFF or OPENING' });
      }
      if (voucherKind && kind !== StockDocumentKind.ADJUSTMENT) throw new BadRequestException({ code: 'STOCKVOUCHER_ADJUSTMENT_ONLY', message: 'Stock vouchers must be adjustments' });
      // A write-off is a loss somebody has to own. The reason is not decoration:
      // it is the sentence that explains the difference to an auditor.
      if (kind === StockDocumentKind.WRITE_OFF && !String(dto.reason ?? '').trim()) {
        throw new BadRequestException({ code: 'STOCK_DOCUMENTS_CREATE_E133', message: 'A write-off needs a reason. / مستند الإعدام يتطلب سببًا.' });
      }
      if (kind === StockDocumentKind.OPENING) {
        throw new BadRequestException({ code: 'STOCKDOC_USE_OPENING_BALANCE', message: 'Use an opening balance document for opening stock: it posts the accounting and the stock together.' });
      }
      if (voucherKind && (typeof dto.reason !== 'string' || !dto.reason.trim() || typeof dto.counterpartyName !== 'string' || !dto.counterpartyName.trim() || dto.counterpartyName.trim().length > 200 || !dto.toWarehouseId)) {
        throw new BadRequestException({ code: 'STOCKVOUCHER_FIELDS_REQUIRED', message: 'A stock voucher needs a warehouse, reason and counterparty' });
      }
      // Text fields arrive over JSON with no DTO pipe, so their type and the
      // attachment column widths are checked here: a number where text belongs
      // or an over-long attachment name must be a clear refusal, never a 500
      // or a raw database error.
      for (const text of [dto.reason, dto.notes, dto.attachmentName, dto.attachmentPath]) {
        if (text !== undefined && text !== null && typeof text !== 'string') {
          throw new BadRequestException({ code: 'STOCKDOC_TEXT_FIELD_INVALID', message: 'Reason, notes and the attachment fields must be text. / حقول السبب والملاحظات والمرفق يجب أن تكون نصًا.' });
        }
      }
      if (typeof dto.attachmentName === 'string' && dto.attachmentName.trim().length > 120) {
        throw new BadRequestException({ code: 'STOCKDOC_ATTACHMENT_NAME_TOO_LONG', message: 'The attachment name is longer than 120 characters. / اسم المرفق أطول من 120 حرفًا.' });
      }
      if (typeof dto.attachmentPath === 'string' && dto.attachmentPath.trim().length > 240) {
        throw new BadRequestException({ code: 'STOCKDOC_ATTACHMENT_PATH_TOO_LONG', message: 'The attachment path is longer than 240 characters. / مسار المرفق أطول من 240 حرفًا.' });
      }
      if (voucherKind) {
        const warehouse = await this.prisma.warehouse.findFirst({ where: { id: dto.toWarehouseId, companyId, branchId: targetBranch, deletedAt: null, isActive: true }, select: { id: true } });
        if (!warehouse) throw new BadRequestException({ code: 'VOUCHER_WAREHOUSE_INVALID', message: 'The voucher warehouse does not belong to this branch or is inactive' });
      }
      if (!Array.isArray(dto.lines) || dto.lines.length === 0) {
        throw new BadRequestException({ code: 'STOCK_DOCUMENTS_CREATE_E134', message: 'A stock document needs at least one line' });
      }

      const date = this.date(dto.documentDate, 'documentDate');
      if (voucherKind) this.refuseFutureVoucherDate(date);
    const created = await this.prisma.$transaction(async (tx) => {
      if (identity) {
        // Serialize retries before reading mutable item/unit data. A lost
        // response can be replayed even if a unit was later disabled.
        await tx.$queryRaw(Prisma.sql`SELECT 1 AS locked FROM (
          SELECT pg_advisory_xact_lock(hashtextextended(${`stock-document:${companyId}:${targetBranch}:${identity.key}`}, 0))
        ) AS stock_request_lock`);
        const previous = await tx.$queryRaw<Array<{ documentId: string; requestHash: string }>>(Prisma.sql`
          SELECT "documentId", "requestHash" FROM stock_document_creation_requests
           WHERE "companyId" = ${companyId}::uuid AND "branchId" = ${targetBranch}::uuid
             AND "requestKey" = ${identity.key}
        `);
        if (previous.length) {
          if (previous[0].requestHash !== identity.hash) throw new ConflictException({ code: 'REQUEST_KEY_REUSED', message: 'The idempotency key was used for a different request' });
          return { id: previous[0].documentId };
        }
        // Older rows may have the document key but predate the request-hash
        // table. We cannot prove that a retry has the same body, so fail closed
        // rather than silently returning or duplicating an unknown request.
        const legacy = await tx.stockDocument.findFirst({
          where: { companyId, idempotencyKey },
          select: { id: true },
        });
        if (legacy) {
          throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED', message: 'The idempotency key belongs to a document without a request fingerprint; use a new key.' });
        }
      }
      const branchModel = (tx as { branch?: typeof this.prisma.branch }).branch ?? this.prisma.branch;
      if (branchModel) {
        const branch = await branchModel.findFirst({ where: { id: targetBranch, companyId, deletedAt: null }, select: { id: true } });
        if (!branch) throw new BadRequestException({ code: 'STOCKDOC_TARGET_BRANCH_INVALID', message: 'Target branch does not belong to this company' });
      }

      // Only the documents whose posting touches a profit-and-loss account can
      // carry a centre. A transfer moves stock between two places the company
      // already owns, so attributing it would turn cost into a promise.
      let costCenterId = dto.costCenterId ? String(dto.costCenterId).trim() : null;
      if (costCenterId) {
        if (kind === StockDocumentKind.TRANSFER) {
          throw new BadRequestException({ code: 'STOCKDOC_TRANSFER_NO_COST_CENTER', message: 'A stock transfer cannot carry a cost center: it is not a cost.' });
        }
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(costCenterId)) {
          throw new BadRequestException({ code: 'STOCKDOC_COST_CENTER_INVALID', message: 'costCenterId must be a UUID' });
        }
        await this.costCenters.assertPostable(tx, companyId, [costCenterId], date);
      }

      const lines: Array<{
        itemId: string;
        quantity: Prisma.Decimal;
        countedQuantity: Prisma.Decimal | null;
        unitCost: Prisma.Decimal;
        notes: string | null;
        unitName: string | null;
        unitFactor: Prisma.Decimal | null;
        unitQuantity: Prisma.Decimal | null;
        batchId: string | null;
        storageLocationId: string | null;
        toStorageLocationId?: string | null;
      }> = [];
      const itemModel = (tx as { item?: typeof this.prisma.item }).item ?? this.prisma.item;
      const batchModel = (tx as { itemBatch?: typeof this.prisma.itemBatch }).itemBatch ?? this.prisma.itemBatch;
      const locationModel = (tx as { storageLocation?: typeof this.prisma.storageLocation }).storageLocation ?? this.prisma.storageLocation;
      for (const [index, raw] of dto.lines.entries()) {
        const item = await itemModel.findFirst({
          where: { id: raw.itemId, companyId, deletedAt: null },
          select: { id: true, isStockTracked: true, code: true, unit: true, units: true, purchasePrice: true, requiresBatch: true },
        });
        if (!item) throw new BadRequestException({ code: 'LINE_ITEM_MISSING', message: `Line ${index + 1}: the item does not exist` });
        if (!item.isStockTracked) {
          throw new BadRequestException({ code: 'STOCK_DOC_ITEM_NOT_TRACKED', message: `Line ${index + 1}: item ${item.code} is not stock-tracked`, params: { line: index + 1, code: item.code } });
        }

        const requestedUnitName = raw.unitName ?? raw.unit;
        let quantity =
          raw.quantity === undefined
            ? new Prisma.Decimal(0)
            : parseDocumentQuantity(raw.quantity, `Line ${index + 1} quantity`);
        let countedQuantity =
          raw.countedQuantity === undefined
            ? null
            : parseDocumentQuantity(raw.countedQuantity, `Line ${index + 1} counted quantity`);
        const keeperReceipt = voucherKind === 'RECEIPT' && !mayReadCost;
        if (voucherKind === 'RECEIPT' && !keeperReceipt && (raw.unitCost === undefined || raw.unitCost === null || raw.unitCost === '')) {
          throw new BadRequestException({ code: 'STOCKVOUCHER_LINE_UNIT_COST_REQUIRED', message: `Line ${index + 1}: receipt unit cost is required` });
        }
        const keeperCataloguePrice = (item as { purchasePrice?: Prisma.Decimal | string | number | null }).purchasePrice;
        // Zero counts as missing: a catalogue price of 0 would book the
        // receipt, and every average after it, at nothing.
        if (keeperReceipt && (keeperCataloguePrice == null || new Prisma.Decimal(keeperCataloguePrice).lessThanOrEqualTo(0))) {
          // A keeper cannot see or type costs. With no catalogue price the receipt would enter stock
          // and the books at zero without anyone noticing.
          throw new BadRequestException({ code: 'STOCKVOUCHER_KEEPER_RECEIPT_NO_PRICE', message: `Line ${index + 1}: the item has no purchase price, so a receipt without cost permission would be valued at zero. Ask an accountant to set the purchase price or enter the receipt. / الصنف بلا سعر شراء فيُقيَّد الاستلام بقيمة صفر. اطلب من المحاسب تحديد سعر الشراء أو إدخال الاستلام.`, params: { line: String(index + 1) } });
        }
        let unitCost = keeperReceipt
          ? new Prisma.Decimal((item as { purchasePrice?: Prisma.Decimal | string | number | null }).purchasePrice ?? 0)
          : raw.unitCost === undefined
            ? new Prisma.Decimal(0)
            : this.decimal(raw.unitCost, `Line ${index + 1} unit cost`);

        // Multi-unit: convert the entered values into base-unit quantities the
        // posting logic already understands, keeping a frozen display snapshot.
        let unitName: string | null = null;
        let unitFactor: Prisma.Decimal | null = null;
        let unitQuantity: Prisma.Decimal | null = null;
        if (requestedUnitName || raw.unitId) {
          const units = (item as { units?: ItemUnitLike[] }).units ?? [];
          if (!quantity.isZero()) {
            const sign = quantity.isNegative() ? new Prisma.Decimal(-1) : new Prisma.Decimal(1);
            const resolved = resolveUnitSelection({
              lineLabel: `Line ${index + 1}`,
              requestedUnitId: raw.unitId,
              requestedUnitName: requestedUnitName,
              enteredQuantity: quantity.abs(),
              baseUnitName: item.unit,
              units,
              // Stock movements are neither a sale nor a purchase: a unit that
              // is only enabled for one of them is still usable to count goods.
              purpose: 'stock',
            });
            unitName = resolved.snapshot.unitName;
            unitFactor = resolved.snapshot.unitFactor;
            unitQuantity = quantity;
            quantity = resolved.baseQuantity.mul(sign);
          }
          // Zero is a valid physical count, but the chosen unit must still
          // exist, be active and have a valid conversion factor.
          if (countedQuantity !== null) {
            const resolvedCount = resolveUnitSelection({
              lineLabel: `Line ${index + 1}`,
              requestedUnitId: raw.unitId,
              requestedUnitName: requestedUnitName,
              enteredQuantity: countedQuantity,
              baseUnitName: item.unit,
              units,
              purpose: 'stock',
              allowZeroBaseQuantity: true,
            });
            unitName = resolvedCount.snapshot.unitName;
            unitFactor = resolvedCount.snapshot.unitFactor;
            unitQuantity = countedQuantity;
            countedQuantity = resolvedCount.baseQuantity;
          }
        }

        // The cost is typed per the unit the goods were counted in: 25 cartons
        // at 24.00 is 600, not 14400. Stock, the average cost and the journal
        // are all kept per base unit, so the entered cost becomes a base-unit
        // cost here, once, and every figure after this point is in base units.
        if (!keeperReceipt && unitFactor && !unitFactor.equals(1)) {
          unitCost = unitCost.div(unitFactor).toDecimalPlaces(MONEY_SCALE);
        }

        if (kind !== StockDocumentKind.COUNT && quantity.isZero()) {
          throw new BadRequestException({ code: 'STOCKVOUCHER_LINE_QTY_REQUIRED', message: `Line ${index + 1}: a quantity is required` });
        }
        if (voucherKind === 'RECEIPT' && !quantity.isPositive()) throw new BadRequestException({ code: 'STOCKVOUCHER_RECEIPT_QTY_POSITIVE', message: `Line ${index + 1}: receipt quantity must be positive` });
        if (voucherKind === 'ISSUE' && !quantity.isNegative()) throw new BadRequestException({ code: 'STOCKVOUCHER_ISSUE_QTY_NEGATIVE', message: `Line ${index + 1}: issue quantity must be negative` });
        if (kind === StockDocumentKind.TRANSFER && quantity.isNegative()) {
          throw new BadRequestException({ code: 'STOCKDOC_TRANSFER_QTY_POSITIVE', message: `Line ${index + 1}: transfer quantity must be positive` });
        }
        // A write-off is goods leaving. Its quantity is the signed change, so a
        // positive one would quietly RECEIVE the goods the paper says were
        // destroyed - the worst kind of mistake, because the document, the
        // movement and the ledger would all agree on a lie.
        if (kind === StockDocumentKind.WRITE_OFF && quantity.greaterThan(0)) {
          throw new BadRequestException({ code: 'STOCK_DOCUMENTS_CREATE_E135', message: `Line ${index + 1}: a write-off removes stock, so its quantity is negative. / ` +
              'الإعدام يُخرج البضاعة من المخزن، فكميته سالبة.' });
        }
        if (kind === StockDocumentKind.COUNT && (!countedQuantity || countedQuantity.isNegative())) {
          throw new BadRequestException({ code: 'STOCKDOC_COUNT_QTY_REQUIRED', message: `Line ${index + 1}: a count needs the quantity that was actually counted` });
        }
        if (unitCost.isNegative()) {
          throw new BadRequestException({ code: 'STOCKVOUCHER_LINE_COST_NEGATIVE', message: `Line ${index + 1}: the unit cost cannot be negative` });
        }
        if (quantity.abs().mul(unitCost).greaterThanOrEqualTo('1e15')) {
          throw new BadRequestException({ code: 'STOCKVOUCHER_LINE_VALUE_RANGE', message: `Line ${index + 1}: stock value exceeds the supported range` });
        }

        // A line may name the lot it moves and the shelf it sat on. The lot
        // must belong to this company and this item, otherwise the write-off
        // would decrement somebody else's goods.
        let batchId: string | null = null;
        if (raw.batchId) {
          const lot = await batchModel.findFirst({
            // The lot must also sit in the warehouse the line moves stock in or out of; a lot of
            // warehouse A named on a document for warehouse B would empty B's shelf and lower A's lot.
            where: { id: String(raw.batchId), companyId, itemId: item.id, deletedAt: null, ...((kind === StockDocumentKind.TRANSFER ? dto.fromWarehouseId : dto.toWarehouseId) ? { warehouseId: String(kind === StockDocumentKind.TRANSFER ? dto.fromWarehouseId : dto.toWarehouseId) } : {}) },
            select: { id: true },
          });
          if (!lot) throw new BadRequestException({ code: 'STOCKVOUCHER_LINE_LOT_MISMATCH', message: `Line ${index + 1}: the lot does not belong to this item or is not in this warehouse` });
          batchId = lot.id;
        }
        // A lot-controlled item comes in through its lot: a voucher that adds stock without naming
        // a lot would put goods on the shelf that no lot card owns, and expiry control would miss them.
        if (!batchId && item.requiresBatch && (voucherKind === 'RECEIPT' || (kind === StockDocumentKind.ADJUSTMENT && !voucherKind && quantity.isPositive()))) {
          throw new BadRequestException({
            code: 'STOCKVOUCHER_LOT_REQUIRED',
            message: `Line ${index + 1}: item ${item.code} is lot-controlled. Receive it from the lots screen, or choose the existing lot on this line.`,
            params: { line: String(index + 1), code: item.code },
          });
        }
        // On a transfer the named shelf is the one the goods leave from, in the
        // source warehouse; on every other document it is in the document's
        // warehouse.
        const isTransfer = kind === StockDocumentKind.TRANSFER;
        const shelfWarehouse = isTransfer ? dto.fromWarehouseId : dto.toWarehouseId;
        let storageLocationId: string | null = null;
        if (raw.storageLocationId) {
          const location = await locationModel.findFirst({
            where: {
              id: String(raw.storageLocationId),
              companyId,
              warehouseId: shelfWarehouse ? String(shelfWarehouse) : undefined,
              // A shelf that was switched off may still hold stock that has to
              // leave it; goods may only be put onto an active one.
              deletedAt: null,
              ...(isTransfer || kind === StockDocumentKind.WRITE_OFF || ((kind === StockDocumentKind.ADJUSTMENT || kind === StockDocumentKind.COUNT) && Number(raw.quantity) < 0) ? {} : { isActive: true }),
            },
            select: { id: true },
          });
          if (!location) {
            const off = await locationModel.findFirst({
              where: { id: String(raw.storageLocationId), companyId, warehouseId: shelfWarehouse ? String(shelfWarehouse) : undefined, deletedAt: null, isActive: false },
              select: { code: true },
            });
            if (off) {
              throw new BadRequestException({
                code: 'STOCK_DOC_LOCATION_INACTIVE',
                message:
                  `السطر ${index + 1}: الموقع ${off.code} غير مفعّل ولا يستقبل بضاعة أو فائضًا (يمكن السحب منه فقط). فعّل الموقع أو اختر موقعًا نشطًا؛ بياناتك محفوظة ولم يتغير أي رصيد. / ` +
                  `Line ${index + 1}: location ${off.code} is inactive and cannot receive goods or a surplus (goods may only leave it). Activate it or choose an active location; your data is kept and no balance changed.`,
                errors: { lineNumber: String(index + 1), locationCode: off.code.slice(0, 64) },
              });
            }
            throw new BadRequestException({
              code: 'STOCK_DOC_LOCATION_INVALID',
              message:
                `السطر ${index + 1}: الموقع المختار ليس في ${isTransfer ? 'المخزن المحوَّل منه' : 'مخزن المستند'}. اختر موقعًا من نفس المخزن وبياناتك محفوظة. / ` +
                `Line ${index + 1}: the chosen location is not in the ${isTransfer ? 'source warehouse' : 'document warehouse'}. Pick a location of that warehouse; your data is kept.`,
              errors: { lineNumber: String(index + 1) },
            });
          }
          // Goods may only be put onto a bottom-level location (a bin or shelf
          // with nothing below it), never onto a zone or aisle that holds others.
          if (voucherKind === 'RECEIPT' || (kind === StockDocumentKind.ADJUSTMENT && !(Number(raw.quantity) < 0))) {
            await this.assertLeafLocation(locationModel, companyId, location.id, index + 1);
          }
          storageLocationId = location.id;
        }
        let toStorageLocationId: string | null = null;
        if (raw.toStorageLocationId) {
          const target = isTransfer && dto.toWarehouseId
            ? await locationModel.findFirst({
                where: { id: String(raw.toStorageLocationId), companyId, warehouseId: String(dto.toWarehouseId), deletedAt: null, isActive: true },
                select: { id: true },
              })
            : null;
          if (!target) {
            throw new BadRequestException({
              code: 'STOCK_DOC_TARGET_LOCATION_INVALID',
              message:
                `السطر ${index + 1}: موقع الاستلام يجب أن يكون في المخزن المحوَّل إليه، وفي مستند تحويل فقط. اختر موقعًا من مخزن الاستلام أو اتركه فارغًا ليصل الصنف بلا موقع. بياناتك محفوظة. / ` +
                `Line ${index + 1}: the receiving location must belong to the receiving warehouse, on a transfer only. Pick one of its locations, or leave it empty so the goods arrive unlocated. Your data is kept.`,
              errors: { lineNumber: String(index + 1) },
            });
          }
          await this.assertLeafLocation(locationModel, companyId, target.id, index + 1);
          toStorageLocationId = target.id;
        }

        lines.push({
          itemId: item.id,
          quantity,
          countedQuantity,
          unitCost,
          notes: raw.notes ?? null,
          unitName,
          unitFactor,
          unitQuantity,
          batchId,
          storageLocationId,
          toStorageLocationId,
        });
      }

      // Goods that leave without naming a lot still leave a lot. A write-off or issue line with no lot is split
      // over the warehouse lots, earliest expiry first, so the lot cards, the expiry report and the shelf agree
      // (and a reversal can put each piece back into its own lot). An issue voucher skips expired lots.
      // Whatever the lots cannot cover stays on a line with no lot, as before.
      if ((kind === StockDocumentKind.WRITE_OFF || voucherKind === 'ISSUE') && dto.toWarehouseId && typeof (batchModel as { findMany?: unknown }).findMany === 'function') {
        const today = companyTodayDate();
        const expanded: typeof lines = [];
        const taken = new Map<string, Prisma.Decimal>();
        for (const line of lines) {
          if (line.batchId || !line.quantity.isNegative()) { expanded.push(line); continue; }
          const lots = await batchModel.findMany({
            where: {
              companyId, itemId: line.itemId, warehouseId: String(dto.toWarehouseId), deletedAt: null,
              remainingQuantity: { gt: 0 }, status: { notIn: voucherKind === 'ISSUE' ? ['CLOSED', 'WRITTEN_OFF', 'QUARANTINE'] : ['CLOSED', 'WRITTEN_OFF'] },
              ...(voucherKind === 'ISSUE' ? { OR: [{ expiryDate: null }, { expiryDate: { gte: today } }] } : {}),
            },
            orderBy: [{ expiryDate: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
            select: { id: true, remainingQuantity: true },
          });
          let need = line.quantity.abs();
          const pieces: Array<{ batchId: string; quantity: Prisma.Decimal }> = [];
          for (const lot of lots) {
            if (need.lessThanOrEqualTo(0)) break;
            const free = lot.remainingQuantity.minus(taken.get(lot.id) ?? 0);
            if (free.lessThanOrEqualTo(0)) continue;
            const take = Prisma.Decimal.min(need, free);
            pieces.push({ batchId: lot.id, quantity: take });
            taken.set(lot.id, (taken.get(lot.id) ?? new Prisma.Decimal(0)).plus(take));
            need = need.minus(take);
          }
          if (pieces.length === 0) { expanded.push(line); continue; }
          const whole = pieces.length === 1 && need.lessThanOrEqualTo(0);
          for (const piece of pieces) {
            expanded.push({
              ...line,
              batchId: piece.batchId,
              quantity: piece.quantity.negated(),
              ...(whole || !line.unitFactor || line.unitFactor.isZero()
                ? (whole ? {} : { unitName: null, unitFactor: null, unitQuantity: null })
                : { unitQuantity: piece.quantity.div(line.unitFactor).negated() }),
            });
          }
          if (need.greaterThan(0)) expanded.push({ ...line, quantity: need.negated(), unitName: null, unitFactor: null, unitQuantity: null });
        }
        lines.length = 0;
        lines.push(...expanded);
      }

      // Issue vouchers require an explicit beneficiary.
      if (voucherKind === 'ISSUE' && !costCenterId) costCenterId = await this.soleCostCenter(tx, companyId, date);
      if (voucherKind === 'ISSUE' && !costCenterId) {
        throw new BadRequestException({ code: 'COST_CENTER_REQUIRED_ISSUE', message: 'A cost center is required when issuing stock from a warehouse.' });
      }

      const fromWarehouseId = dto.fromWarehouseId ? String(dto.fromWarehouseId) : null;
      const toWarehouseId = dto.toWarehouseId ? String(dto.toWarehouseId) : null;
      if (kind === StockDocumentKind.COUNT && !toWarehouseId) await this.assertCountNamesWarehouse(tx, companyId, targetBranch);

      const movesBetweenBranches = Boolean(dto.fromBranchId) && String(dto.fromBranchId) !== targetBranch;
      const movesBetweenWarehouses =
        Boolean(fromWarehouseId) && Boolean(toWarehouseId) && fromWarehouseId !== toWarehouseId;

      let fromBranchId =
        kind === StockDocumentKind.TRANSFER ? (dto.fromBranchId ? String(dto.fromBranchId) : null) : null;
      if (kind === StockDocumentKind.TRANSFER) {
        if (!fromBranchId && movesBetweenWarehouses) fromBranchId = targetBranch;
        if (!fromBranchId) {
          throw new BadRequestException({ code: 'STOCK_DOCUMENTS_CREATE_E136', message: 'A transfer needs the branch the stock leaves' });
        }
        const sourceBranch = await branchModel.findFirst({ where: { id: fromBranchId, companyId, deletedAt: null }, select: { id: true } });
        if (!sourceBranch) throw new BadRequestException({ code: 'STOCKDOC_SOURCE_BRANCH_INVALID', message: 'Source branch does not belong to this company' });
        if (fromBranchId === targetBranch && !movesBetweenWarehouses) {
          throw new BadRequestException({ code: 'STOCK_DOCUMENTS_CREATE_E137', message: 'A transfer needs two different branches, or two different warehouses of the same branch' });
        }
        if (movesBetweenWarehouses && fromWarehouseId === toWarehouseId) {
          throw new BadRequestException({ code: 'STOCK_DOCUMENTS_CREATE_E138', message: 'A transfer needs two different warehouses' });
        }
        void movesBetweenBranches;
      }

      // A loss gets its own series. A write-off that shares numbers with
      // adjustments cannot be counted, filed or argued about on its own.
      const prefix =
        kind === StockDocumentKind.TRANSFER
          ? 'ST'
          : kind === StockDocumentKind.COUNT
            ? 'SC'
            : kind === StockDocumentKind.WRITE_OFF
              ? 'WO'
              : 'SA';
      const documentNumber = await this.numbers.next(tx, companyId, `STOCK_${kind}`, prefix);
      const document = await tx.stockDocument.create({
        data: {
          companyId,
          branchId: targetBranch,
          kind,
          documentNumber,
          documentDate: date,
          fromBranchId,
          toBranchId: kind === StockDocumentKind.TRANSFER ? targetBranch : null,
          fromWarehouseId: kind === StockDocumentKind.TRANSFER ? fromWarehouseId : null,
          toWarehouseId: kind === StockDocumentKind.TRANSFER ? toWarehouseId : toWarehouseId,
          reason: dto.reason?.trim() || null,
          voucherKind,
          counterpartyName: voucherKind ? dto.counterpartyName!.trim() : null,
          notes: dto.notes?.trim() || null,
          costCenterId,
          status: InvoiceStatus.DRAFT,
          createdBy: userId,
          idempotencyKey,
          attachmentName: dto.attachmentName?.trim() || null,
          attachmentPath: dto.attachmentPath?.trim() || null,
          // Internal only: the transfer settlement marks its write-off so
          // posting keeps the dispatch cost the line carries instead of
          // repricing the issue at the warehouse average. Never read from a
          // client DTO. Written through a cast so this compiles before and
          // after prisma generate.
          ...({ statedLineCost: options.statedLineCost === true } as object),
          lines: {
            create: lines.map((line, index) => ({
              lineNumber: index + 1,
              itemId: line.itemId,
              quantity: line.quantity,
              unitCost: line.unitCost,
              totalCost: line.quantity.mul(line.unitCost).toDecimalPlaces(MONEY_SCALE),
              countedQuantity: line.countedQuantity,
              notes: line.notes,
              unitName: line.unitName,
              unitFactor: line.unitFactor,
              unitQuantity: line.unitQuantity,
              batchId: line.batchId,
              storageLocationId: line.storageLocationId,
              // new column: written through a cast so this compiles before and after prisma generate
              ...({ toStorageLocationId: line.toStorageLocationId ?? null } as object),
            })),
          },
        },
      });
      if (identity) {
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO stock_document_creation_requests ("companyId", "branchId", "requestKey", "requestHash", "documentId")
          VALUES (${companyId}::uuid, ${targetBranch}::uuid, ${identity.key}, ${identity.hash}, ${document.id}::uuid)
        `);
      }
      await this.auditInTx(tx, {
        companyId, userId, action: 'CREATE', entity: 'stock_documents',
        entityId: document.id,
        // The party, reason and notes are what an auditor asks about first; the
        // edit path already records them, so the creation row does too.
        after: {
          documentNumber: document.documentNumber, kind, lines: lines.length,
          counterpartyName: voucherKind ? dto.counterpartyName!.trim() : null,
          reason: typeof dto.reason === 'string' ? dto.reason.trim() : null,
          notes: typeof dto.notes === 'string' ? dto.notes.trim() || null : null,
        },
      }, );
      return document;
    }, { timeout: 30000 });

    if ('kind' in created && created.kind === StockDocumentKind.WRITE_OFF) {
      await this.announceApproval(companyId, created.id, 'REVIEW', userId, created.createdBy, true);
    }
    return this.findOne(companyId, created.id, mayReadCost, voucherBranchIdOf(branchId));
  }

  /** Replace a saved voucher draft under its parent row lock. Workflow
   * approvals are invalidated with the edit; retries have their own ledger.
   * A line retaining its original item and unit keeps its historical factor.
   */
  async updateVoucher(companyId: string, branchId: string | null, userId: string, id: string,
    dto: { idempotencyKey?: string; expectedVersion: number; documentDate: string; toWarehouseId: string;
      counterpartyName: string; reason: string; notes?: string | null; costCenterId?: string | null;
      lines: StockDocumentLineInput[] }, mayReadCost = true) {
    if (!branchId) throw new BadRequestException({ code: 'USER_NO_BRANCH', message: 'The signed-in user is not assigned to a branch' });
    const identity = orderCreationIdentity(dto as unknown as Record<string, unknown>);
    if (!identity) throw new BadRequestException({ code: 'FIELD_REQUIRED', message: 'idempotencyKey is required', field: 'idempotencyKey' });
    if (!Number.isSafeInteger(dto.expectedVersion) || dto.expectedVersion < 0) {
      throw new BadRequestException({ code: 'STOCKVOUCHER_VERSION_INVALID', message: 'expectedVersion must be a non-negative integer' });
    }
    await this.prisma.$transaction(async tx => {
      // Acquire key before row, consistently for same-key concurrent retries.
      await tx.$queryRaw(Prisma.sql`SELECT 1 AS locked FROM (
        SELECT pg_advisory_xact_lock(hashtextextended(${`stock-voucher-edit:${companyId}:${branchId}:${identity.key}`}, 0))
      ) AS edit_request_lock`);
      const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id FROM stock_documents WHERE id = ${id}::uuid AND "companyId" = ${companyId}::uuid
          AND "branchId" = ${branchId}::uuid AND "deletedAt" IS NULL FOR UPDATE
      `);
      if (locked.length !== 1) throw new NotFoundException({ code: 'STOCK_VOUCHER_NOT_FOUND', message: 'Stock voucher not found' });
      const document = await tx.stockDocument.findUniqueOrThrow({ where: { id }, include: { lines: true } });
      if (!document.voucherKind) throw new NotFoundException({ code: 'STOCK_VOUCHER_NOT_FOUND', message: 'Stock voucher not found' });
      const previous = await tx.$queryRaw<Array<{ documentId: string; requestHash: string; resultVersion: number }>>(Prisma.sql`
        SELECT "documentId", "requestHash", "resultVersion" FROM stock_voucher_edit_requests
        WHERE "companyId" = ${companyId}::uuid AND "branchId" = ${branchId}::uuid AND "requestKey" = ${identity.key}
      `);
      if (previous.length) {
        if (previous[0].documentId !== id || previous[0].requestHash !== identity.hash) {
          throw new ConflictException({ code: 'REQUEST_KEY_REUSED', message: 'The idempotency key was used for a different request' });
        }
        if (document.editVersion !== previous[0].resultVersion || document.status !== InvoiceStatus.DRAFT) {
          throw new ConflictException({ code: 'VOUCHER_CHANGED_RELOAD', message: 'The voucher has changed since this request; reload the latest version' });
        }
        return;
      }
      if (document.status !== InvoiceStatus.DRAFT) throw new BadRequestException({ code: 'STOCKVOUCHER_EDIT_NOT_DRAFT', message: 'Only a draft stock voucher can be edited' });
      if (document.editVersion !== dto.expectedVersion) throw new ConflictException({ code: 'VOUCHER_CHANGED_RELOAD', message: 'The voucher has changed; reload the latest version' });
      if (typeof dto.reason !== 'string' || !dto.reason.trim() || typeof dto.counterpartyName !== 'string' ||
          !dto.counterpartyName.trim() || dto.counterpartyName.trim().length > 200 || typeof dto.toWarehouseId !== 'string') {
        throw new BadRequestException({ code: 'STOCKVOUCHER_FIELDS_REQUIRED', message: 'A stock voucher needs a warehouse, reason and counterparty' });
      }
      if (dto.notes != null && typeof dto.notes !== 'string') throw new BadRequestException({ code: 'STOCKVOUCHER_NOTES_INVALID', message: 'notes must be text' });
      if (!Array.isArray(dto.lines) || dto.lines.length === 0 || dto.lines.length > 1000) {
        throw new BadRequestException({ code: 'STOCKVOUCHER_LINE_COUNT', message: 'A stock voucher needs between 1 and 1000 lines' });
      }
      const date = this.date(dto.documentDate, 'documentDate');
      this.refuseFutureVoucherDate(date);
      const warehouse = await tx.warehouse.findFirst({ where: { id: dto.toWarehouseId, companyId, branchId, deletedAt: null, isActive: true }, select: { id: true } });
      if (!warehouse) throw new BadRequestException({ code: 'VOUCHER_WAREHOUSE_INVALID', message: 'The voucher warehouse does not belong to this branch or is inactive' });
      let costCenterId = dto.costCenterId ? String(dto.costCenterId).trim() : null;
      if (costCenterId) {
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(costCenterId)) throw new BadRequestException({ code: 'STOCKDOC_COST_CENTER_INVALID', message: 'costCenterId must be a UUID' });
        await this.costCenters.assertPostable(tx, companyId, [costCenterId], date);
      }
      const existing = new Map(document.lines.map(line => [line.id, line]));
      const used = new Set<string>();
      const lines: Array<{ id?: string; itemId: string; lineNumber: number; quantity: Prisma.Decimal; unitCost: Prisma.Decimal;
        unitName: string | null; unitFactor: Prisma.Decimal | null; unitQuantity: Prisma.Decimal | null; notes: string | null; batchId: string | null; storageLocationId: string | null }> = [];
      for (const [index, raw] of dto.lines.entries()) {
        if (!raw || typeof raw.itemId !== 'string') throw new BadRequestException({ code: 'STOCKVOUCHER_LINE_ITEM_REQUIRED', message: `Line ${index + 1}: item is required` });
        const old = raw.id ? existing.get(raw.id) : undefined;
        if (raw.id && (!old || used.has(raw.id))) throw new BadRequestException({ code: 'STOCKVOUCHER_LINE_ID_INVALID', message: `Line ${index + 1}: invalid or duplicate line id` });
        if (raw.id) used.add(raw.id);
        if (raw.unitId) throw new BadRequestException({ code: 'STOCKVOUCHER_LINE_UNIT_NAME_REQUIRED', message: `Line ${index + 1}: use unitName when editing a voucher` });
        const item = await tx.item.findFirst({ where: { id: raw.itemId, companyId, deletedAt: null }, select: { id: true, isStockTracked: true, code: true, unit: true, units: true, purchasePrice: true, requiresBatch: true } });
        if (!item || !item.isStockTracked) throw new BadRequestException({ code: 'STOCKVOUCHER_LINE_ITEM_MISSING', message: `Line ${index + 1}: the stock item does not exist` });
        const entered = parseDocumentQuantity(raw.quantity, `Line ${index + 1} quantity`);
        if ((document.voucherKind === 'RECEIPT' && !entered.isPositive()) ||
            (document.voucherKind === 'ISSUE' && !entered.isNegative())) throw new BadRequestException({ code: 'STOCKVOUCHER_LINE_QTY_INVALID', message: `Line ${index + 1}: invalid voucher quantity` });
        const name = raw.unitName ?? raw.unit ?? null;
        let quantity: Prisma.Decimal, unitName: string | null, unitFactor: Prisma.Decimal | null, unitQuantity: Prisma.Decimal | null;
        if (old && old.itemId === item.id && old.unitName === name) {
          if (old.unitName === null) {
            if (old.unitFactor !== null || old.unitQuantity !== null) throw new BadRequestException({ code: 'STOCKVOUCHER_LINE_UNIT_SNAPSHOT_INVALID', message: `Line ${index + 1}: invalid historic unit snapshot` });
            quantity = entered; unitName = null; unitFactor = null; unitQuantity = null;
          } else {
            if (old.unitFactor === null || old.unitQuantity === null) throw new BadRequestException({ code: 'STOCKVOUCHER_LINE_UNIT_SNAPSHOT_INVALID', message: `Line ${index + 1}: invalid historic unit snapshot` });
            unitFactor = parseFactor(old.unitFactor, `Line ${index + 1} historic factor`);
            if (!exactBaseQuantity(old.unitQuantity, unitFactor).equals(old.quantity)) throw new BadRequestException({ code: 'STOCKVOUCHER_LINE_UNIT_SNAPSHOT_INVALID', message: `Line ${index + 1}: inconsistent historic unit snapshot` });
            quantity = exactBaseQuantity(entered, unitFactor);
            unitName = old.unitName; unitQuantity = entered;
          }
        } else if (name) {
          const resolved = resolveUnitSelection({ lineLabel: `Line ${index + 1}`, requestedUnitName: name,
            enteredQuantity: entered.abs(), baseUnitName: item.unit, units: item.units, purpose: 'stock' });
          quantity = entered.isNegative() ? resolved.baseQuantity.negated() : resolved.baseQuantity;
          unitName = resolved.snapshot.unitName; unitFactor = resolved.snapshot.unitFactor; unitQuantity = entered;
        } else { quantity = entered; unitName = null; unitFactor = null; unitQuantity = null; }
        const costMissing = raw.unitCost === undefined || raw.unitCost === null || raw.unitCost === '';
        if (!mayReadCost && document.voucherKind === 'RECEIPT' && !costMissing) {
          throw new ForbiddenException({ code: 'STOCKVOUCHER_COST_PERMISSION', message: 'inventory.cost.read permission is required to submit receipt unit costs' });
        }
        const sameSavedItem = old !== undefined && old.itemId === item.id;
        const preserveHiddenCost = !mayReadCost && sameSavedItem &&
          (document.voucherKind === 'ISSUE' || costMissing);
        const keeperNewLine = document.voucherKind === 'RECEIPT' && !mayReadCost && costMissing && !preserveHiddenCost;
        if (document.voucherKind === 'RECEIPT' && costMissing && !preserveHiddenCost && !keeperNewLine) {
          throw new BadRequestException({ code: 'STOCKVOUCHER_LINE_UNIT_COST_REQUIRED', message: `Line ${index + 1}: receipt unit cost is required` });
        }
        const keeperEditPrice = (item as { purchasePrice?: Prisma.Decimal | string | number | null }).purchasePrice;
        // Same rule as creating the document, zero included.
        if (keeperNewLine && (keeperEditPrice == null || new Prisma.Decimal(keeperEditPrice).lessThanOrEqualTo(0))) {
          // Same rule as creating the document: a keeper cannot type a cost, so an item with no
          // catalogue price would enter the stock and the books at zero without anyone noticing.
          throw new BadRequestException({ code: 'STOCKVOUCHER_KEEPER_RECEIPT_NO_PRICE', message: `Line ${index + 1}: the item has no purchase price, so a receipt without cost permission would be valued at zero. Ask an accountant to set the purchase price or enter the receipt.`, params: { line: String(index + 1) } });
        }
        // Editors without purchase-price visibility can still update quantities
        // and metadata without blanking or changing a saved valuation. A new
        // receipt line still needs an explicitly supplied cost.
        let unitCost = preserveHiddenCost
          ? old.unitCost
          : keeperNewLine
            ? new Prisma.Decimal((item as { purchasePrice?: Prisma.Decimal | string | number | null }).purchasePrice ?? 0)
          : raw.unitCost === undefined || raw.unitCost === null || raw.unitCost === ''
            ? new Prisma.Decimal(0)
            : this.decimal(raw.unitCost, `Line ${index + 1} unit cost`);
        // Same rule as creating the voucher: a typed cost is per the unit
        // entered, and the saved line keeps base units. A preserved cost and a
        // keeper's catalogue price are already per base unit.
        if (!preserveHiddenCost && !keeperNewLine && unitFactor && !unitFactor.equals(1)) {
          unitCost = unitCost.div(unitFactor).toDecimalPlaces(MONEY_SCALE);
        }
        if (unitCost.isNegative() || quantity.abs().mul(unitCost).greaterThanOrEqualTo('1e15')) throw new BadRequestException({ code: 'STOCKVOUCHER_LINE_VALUE_INVALID', message: `Line ${index + 1}: invalid stock value` });
        if (raw.notes != null && typeof raw.notes !== 'string') throw new BadRequestException({ code: 'STOCKVOUCHER_NOTES_INVALID', message: `Line ${index + 1}: notes must be text` });
        // The lot and shelf chosen on the draft must survive an edit. A value sent with the line is checked against
        // this warehouse; with none sent, the saved one is kept while the item and warehouse are unchanged.
        const keepSaved = old !== undefined && old.itemId === item.id && document.toWarehouseId === dto.toWarehouseId;
        let batchId: string | null = keepSaved ? (old.batchId ?? null) : null;
        let storageLocationId: string | null = keepSaved ? (old.storageLocationId ?? null) : null;
        if (raw.batchId !== undefined) {
          batchId = raw.batchId ? String(raw.batchId) : null;
          if (batchId && !(await tx.itemBatch.findFirst({ where: { id: batchId, companyId, itemId: item.id, warehouseId: dto.toWarehouseId, deletedAt: null }, select: { id: true } }))) {
            throw new BadRequestException({ code: 'STOCKVOUCHER_LINE_LOT_INVALID', message: `Line ${index + 1}: the lot does not belong to this item and warehouse`, params: { line: String(index + 1) } });
          }
        }
        if (raw.storageLocationId !== undefined) {
          storageLocationId = raw.storageLocationId ? String(raw.storageLocationId) : null;
          if (storageLocationId && !(await tx.storageLocation.findFirst({ where: { id: storageLocationId, companyId, warehouseId: dto.toWarehouseId }, select: { id: true } }))) {
            throw new BadRequestException({ code: 'STOCKVOUCHER_LINE_LOCATION_INVALID', message: `Line ${index + 1}: the shelf does not belong to this warehouse`, params: { line: String(index + 1) } });
          }
        }
        if (!batchId && item.requiresBatch && document.voucherKind === 'RECEIPT') {
          throw new BadRequestException({
            code: 'STOCKVOUCHER_LOT_REQUIRED',
            message: `Line ${index + 1}: item ${item.code} is lot-controlled. Receive it from the lots screen, or choose the existing lot on this line.`,
            params: { line: String(index + 1), code: item.code },
          });
        }
        lines.push({ id: old?.id ?? randomUUID(), itemId: item.id, lineNumber: index + 1, quantity, unitCost, unitName, unitFactor, unitQuantity, notes: raw.notes ?? null, batchId, storageLocationId });
      }
      if (document.voucherKind === 'ISSUE' && !costCenterId) costCenterId = await this.soleCostCenter(tx, companyId, date);
      if (document.voucherKind === 'ISSUE' && !costCenterId) {
        throw new BadRequestException({ code: 'COST_CENTER_REQUIRED_ISSUE', message: 'A cost center is required when issuing stock from a warehouse.' });
      }
      await tx.stockDocumentLine.deleteMany({ where: { documentId: id } });
      await tx.stockDocumentLine.createMany({ data: lines.map(line => ({ ...line, documentId: id })) });
      const version = document.editVersion + 1;
      await tx.stockDocument.update({ where: { id }, data: { documentDate: date, toWarehouseId: dto.toWarehouseId,
        reason: dto.reason.trim(), counterpartyName: dto.counterpartyName.trim(), notes: dto.notes?.trim() || null, costCenterId,
        reviewedAt: null, reviewedBy: null, approvedAt: null, approvedBy: null, editVersion: version } });
      await tx.$executeRaw(Prisma.sql`INSERT INTO stock_voucher_edit_requests
        ("companyId", "branchId", "requestKey", "requestHash", "documentId", "resultVersion")
        VALUES (${companyId}::uuid,${branchId}::uuid,${identity.key},${identity.hash},${id}::uuid,${version})`);
      await this.auditInTx(tx, { companyId, userId, action: 'UPDATE', entity: 'stock_documents', entityId: id,
        before: { version: document.editVersion, reviewed: !!document.reviewedAt, approved: !!document.approvedAt,
          documentDate: document.documentDate.toISOString(), toWarehouseId: document.toWarehouseId, reason: document.reason,
          counterpartyName: document.counterpartyName, notes: document.notes, costCenterId: document.costCenterId,
          lines: document.lines.map(line => ({ id: line.id, itemId: line.itemId, quantity: line.quantity.toString(), unitCost: line.unitCost.toString(),
            unitName: line.unitName, unitFactor: line.unitFactor?.toString() ?? null, unitQuantity: line.unitQuantity?.toString() ?? null, notes: line.notes })) },
        after: { version, reviewed: false, approved: false, documentDate: date.toISOString(), toWarehouseId: dto.toWarehouseId, reason: dto.reason.trim(),
          counterpartyName: dto.counterpartyName.trim(), notes: dto.notes?.trim() || null, costCenterId,
          lines: lines.map(line => ({ id: line.id ?? null, itemId: line.itemId, quantity: line.quantity.toString(), unitCost: line.unitCost.toString(),
            unitName: line.unitName, unitFactor: line.unitFactor?.toString() ?? null, unitQuantity: line.unitQuantity?.toString() ?? null, notes: line.notes })) } }, );
    }, { timeout: 30000 });
    return this.findOne(companyId, id, mayReadCost);
  }

  /** Review and approval are idempotent and atomic with their audit record. */
  async transitionVoucher(companyId: string, branchId: string | null, userId: string, id: string,
    stage: 'REVIEW' | 'APPROVE', mayReadCost = true, expectedVersion?: number) {
    if (!branchId) throw new BadRequestException({ code: 'USER_NO_BRANCH', message: 'The signed-in user is not assigned to a branch' });
    await this.prisma.$transaction(async tx => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id FROM stock_documents WHERE id = ${id}::uuid AND "companyId" = ${companyId}::uuid
          AND "branchId" = ${branchId}::uuid AND "deletedAt" IS NULL FOR UPDATE
      `);
      if (locked.length !== 1) throw new NotFoundException({ code: 'STOCK_VOUCHER_NOT_FOUND', message: 'Stock voucher not found' });
      const document = await tx.stockDocument.findUniqueOrThrow({ where: { id } });
      if (!document.voucherKind || document.status !== InvoiceStatus.DRAFT) throw new BadRequestException({ code: 'STOCKVOUCHER_REVIEW_NOT_DRAFT', message: 'Only a draft stock voucher can be reviewed or approved' });
      if (expectedVersion !== undefined && document.editVersion !== expectedVersion) throw new ConflictException({ code: 'VOUCHER_CHANGED_RELOAD', message: 'The voucher has changed; reload the latest version' });
      if (stage === 'REVIEW') {
        if (document.reviewedAt) return;
        await tx.stockDocument.update({ where: { id }, data: { reviewedAt: new Date(), reviewedBy: userId, editVersion: { increment: 1 } } });
      } else {
        if (!document.reviewedAt) throw new BadRequestException({ code: 'STOCKVOUCHER_REVIEW_REQUIRED', message: 'The stock voucher must be reviewed before approval' });
        if (document.approvedAt) return;
        // Same rule as purchase orders: with segregation of duties on, the person who raised the voucher may not approve it.
        if ((await this.settings.get(companyId)).segregationOfDuties && document.createdBy && document.createdBy === userId) {
          throw new BadRequestException({ code: 'STOCKVOUCHER_SELF_APPROVE', message: 'Segregation of duties is on: the person who raised this voucher may not approve it' });
        }
        await tx.stockDocument.update({ where: { id }, data: { approvedAt: new Date(), approvedBy: userId, editVersion: { increment: 1 } } });
      }
      await this.auditInTx(tx, { companyId, userId, action: stage, entity: 'stock_documents', entityId: id }, );
    });
    await this.announceApproval(companyId, id, stage, userId, null, false);
    return this.findOne(companyId, id, mayReadCost);
  }

  /// Keeps the notification centre in step with write-off and voucher
  /// approval at once. Runs after the action committed, never undoes it; the
  /// 30-minute scan is the backstop. A write-off is raised by the scan (its
  /// create path is not hooked), a voucher is raised when it is reviewed.
  private async announceApproval(
    companyId: string,
    id: string,
    stage: 'REVIEW' | 'APPROVE',
    userId: string,
    createdBy: string | null,
    writeOff: boolean,
  ) {
    if (!this.notifications) return;
    try {
      const doc = await this.prisma.stockDocument.findFirst({
        where: { id, companyId },
        select: { branchId: true, documentNumber: true, createdBy: true },
      });
      if (!doc) return;
      const path = writeOff ? `/inventory/write-offs?document=${id}` : `/inventory/documents?document=${id}`;
      if (stage === 'REVIEW') {
        await this.notifications.raiseSafely({
          companyId,
          type: writeOff ? WRITEOFF_PENDING_APPROVAL : STOCK_VOUCHER_PENDING_APPROVAL,
          branchId: doc.branchId,
          entityType: 'StockDocument',
          entityId: id,
          entityRef: doc.documentNumber,
          actionPath: path,
          titleEn: `${writeOff ? 'Write-off' : 'Stock voucher'} ${doc.documentNumber} is waiting for approval`,
          titleAr: `${writeOff ? 'مستند الإعدام' : 'إذن المخزن'} ${doc.documentNumber} في انتظار الاعتماد`,
          dedupe: dedupeKey({ type: writeOff ? WRITEOFF_PENDING_APPROVAL : STOCK_VOUCHER_PENDING_APPROVAL, entityId: id }),
        });
        return;
      }
      await this.notifications.clearPending(companyId, 'StockDocument', id);
      await this.notifications.tellRequester({
        companyId,
        branchId: doc.branchId,
        requesterId: createdBy ?? doc.createdBy,
        decidedBy: userId,
        outcome: 'APPROVED',
        entityType: 'StockDocument',
        entityId: id,
        entityRef: doc.documentNumber,
        nameAr: writeOff ? 'مستند الإعدام' : 'إذن المخزن',
        nameEn: writeOff ? 'Write-off' : 'Stock voucher',
        actionPath: path,
      });
    } catch {
      // The scan reconciles the centre on its next pass.
    }
  }

  /// Approves a write-off, once. This is a separate approval cycle from the
  /// stock-voucher REVIEW/APPROVE workflow: a loss has its own permission
  /// (inventory.writeoff.approve), and the person who recorded it may not
  /// approve it.
  ///
  /// The claim is a conditional update, not a read-then-write: two people
  /// pressing approve at the same moment produce exactly one approval, and the
  /// loser is told so instead of silently overwriting the first name.
  /// Drops an unposted draft (a wrong voucher, a duplicate) so it does not stay forever in the lists.
  /// Only a DRAFT can go; its number stays used and the audit row names who dropped it.
  async discardDraft(companyId: string, userId: string, id: string, fromTransferCancel = false, expectedVersion?: number) {
    const document = await this.prisma.stockDocument.findFirst({
      where: { id, companyId, deletedAt: null },
      select: { id: true, status: true, documentNumber: true, createdBy: true },
    });
    if (!document) throw new NotFoundException({ code: 'STOCK_DOCUMENT_NOT_FOUND', message: 'Stock document not found' });
    if (!fromTransferCancel) await this.assertNotTransferManaged(companyId, id);
    if (document.status !== InvoiceStatus.DRAFT) {
      throw new BadRequestException({ code: 'STOCKDOC_DISCARD_NOT_DRAFT', message: 'Only an unposted draft can be discarded; a posted document is reversed instead. / يُحذف المستند غير المرحّل فقط، أما المرحّل فيُعكس.' });
    }
    const claimed = await this.prisma.stockDocument.updateMany({
      where: {
        id: document.id,
        companyId,
        status: InvoiceStatus.DRAFT,
        deletedAt: null,
        // The version the deleter saw: a draft someone edited since then is
        // not discarded from under them, so their work is not thrown away
        // without a word.
        ...(expectedVersion !== undefined ? { editVersion: expectedVersion } : {}),
      },
      data: { deletedAt: new Date() },
    });
    if (claimed.count !== 1) {
      if (expectedVersion !== undefined) {
        const current = await this.prisma.stockDocument.findFirst({
          where: { id: document.id, companyId, deletedAt: null },
          select: { status: true, editVersion: true },
        });
        if (current && current.status === InvoiceStatus.DRAFT && current.editVersion !== expectedVersion) {
          throw new ConflictException({
            code: 'STOCKDOC_CHANGED_RELOAD',
            message: 'Someone else changed this draft after you opened it. Reload it and check their edit before discarding. / عُدّل المستند بعد فتحك له. أعد تحميله وراجع تعديل الآخرين قبل حذفه.',
          });
        }
      }
      throw new BadRequestException({ code: 'STOCKDOC_DISCARD_NOT_DRAFT', message: 'This document was posted or discarded a moment ago. / تغيّر المستند قبل لحظات.' });
    }
    await this.audit.record({
      companyId, userId, action: 'DELETE', entity: 'stock_documents', entityId: document.id,
      after: { documentNumber: document.documentNumber, discardedBy: userId, createdBy: document.createdBy },
    });
    return { id: document.id, discarded: true };
  }

  async approve(companyId: string, userId: string, id: string, mayReadCost = true) {
    const document = await this.prisma.stockDocument.findFirst({
      where: { id, companyId, deletedAt: null },
      select: {
        id: true,
        kind: true,
        status: true,
        documentNumber: true,
        createdBy: true,
        approvedAt: true,
        approvedBy: true,
        // The approval names what is being written off, so the trail says which
        // items and quantities the approver took responsibility for.
        lines: { select: { itemId: true, quantity: true } },
      },
    });
    if (!document) throw new NotFoundException({ code: 'STOCK_DOCUMENT_NOT_FOUND', message: 'Stock document not found' });
    if (document.kind !== StockDocumentKind.WRITE_OFF) {
      throw new BadRequestException({ code: 'STOCK_DOCUMENTS_APPROVE_E139', message: 'Only a write-off needs an approval. / الاعتماد مطلوب لمستند الإعدام فقط.' });
    }
    if (document.approvedAt) {
      throw new BadRequestException({ code: 'STOCK_DOCUMENTS_APPROVE_E140', message: `This write-off was already approved. / تم اعتماد هذا المستند مسبقًا (${document.documentNumber}).`, params: { documentNumber: document.documentNumber } });
    }
    if (document.status !== InvoiceStatus.DRAFT) {
      throw new BadRequestException({ code: 'WRITEOFF_APPROVE_NOT_DRAFT', message: 'Only a draft write-off can be approved' });
    }
    if (document.createdBy && document.createdBy === userId && (await this.settings.get(companyId)).segregationOfDuties) {
      throw new BadRequestException({
        code: 'WRITE_OFF_SELF_APPROVAL',
        message: 'The person who recorded a write-off cannot approve it while segregation of duties is on. / لا يجوز أن يعتمد المستخدم مستند الإعدام الذي أنشأه لأن الفصل بين المهام مفعّل. اطلب من شخص آخر الاعتماد أو أوقف الفصل بين المهام من إعدادات الشركة.',
      });
    }

    // The approval and its record are one act: an approved write-off whose
    // trail was lost leaves stock written off with nobody's name on it. Both
    // happen in one transaction, so a failed audit takes the approval with it.
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.stockDocument.updateMany({
        where: { id: document.id, companyId, approvedAt: null, status: InvoiceStatus.DRAFT },
        data: { approvedAt: new Date(), approvedBy: userId },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException({ code: 'WRITEOFF_ALREADY_APPROVED', message: 'This write-off was approved by someone else a moment ago.' });
      }
      await this.auditInTx(tx, {
        companyId,
        userId,
        action: 'APPROVE',
        entity: 'stock_documents',
        entityId: document.id,
        after: {
          documentNumber: document.documentNumber,
          approvedBy: userId,
          lines: document.lines.map((line) => ({
            itemId: line.itemId,
            quantity: line.quantity.toFixed(MONEY_SCALE),
          })),
        },
      });
    });
    await this.announceApproval(companyId, document.id, 'APPROVE', userId, document.createdBy, true);

    return this.findOne(companyId, document.id, mayReadCost);
  }

  /**
   * Posts the document: movements, stock balances and - when value changes -
   * one journal entry. No endpoint may skip the approval rules: a write-off
   * posted through ANY route must already be approved, and a voucher must be
   * reviewed and approved.
   */
  /**
   * Posts an issue voucher an activity recorded, and says whether stock moved.
   *
   * A company's activity issues stock - supplies to a crop cycle, feed to a
   * milking herd, components to a production run, parts to a maintenance order -
   * and what it records is an ordinary issue voucher on the program's own
   * document, so the accountant reads it as an issue and never as an adjustment.
   *
   * The rule below is deliberate, not a shortcut buried in the frame:
   *
   *  - No approval chain is configured for stock issues: the voucher is approved
   *    and posted in the same step, and the person who recorded it is written on
   *    the document as its reviewer and its approver, with the time. The
   *    document says so and the audit trail keeps it.
   *  - A chain is configured: the voucher stays a draft and stock does not move
   *    until the chain approves it, exactly like any other issue. An activity
   *    added later follows the same rule with no change to its own package.
   *
   * Only the activity frame calls this, and only for a voucher it has just
   * recorded: the ordinary posting route still refuses an unapproved voucher,
   * and nothing here lets a hand-made document skip the workflow.
   */
  async postActivityIssue(
    companyId: string,
    userId: string,
    id: string,
  ): Promise<{ posted: boolean; awaitingApproval: boolean; documentNumber: string }> {
    const document = await this.prisma.stockDocument.findFirst({
      where: { id, companyId, deletedAt: null },
      select: { id: true, documentNumber: true, voucherKind: true, status: true, branchId: true },
    });
    if (!document) throw new NotFoundException({ code: 'STOCK_DOCUMENT_NOT_FOUND', message: 'Stock document not found' });
    if (document.voucherKind !== 'ISSUE') {
      throw new BadRequestException({
        code: 'STOCK_ISSUE_ONLY',
        message: 'This route posts an issue voucher only. / هذا المسار يخص أذون الصرف فقط.',
      });
    }
    const chains = await this.prisma.approvalPolicy.count({
      where: { companyId, operation: 'STOCK_ISSUE', isActive: true },
    });
    if (chains > 0) {
      return { posted: false, awaitingApproval: true, documentNumber: document.documentNumber };
    }
    const now = new Date();
    await this.prisma.stockDocument.updateMany({
      where: { id, companyId, reviewedAt: null, status: InvoiceStatus.DRAFT },
      data: { reviewedAt: now, reviewedBy: userId, approvedAt: now, approvedBy: userId },
    });
    // The posting route checks a voucher against the branch it was raised in, and
    // this document already names its own. Passing nothing made every issue from
    // an add-on fail with "stock voucher not found" after the document had been
    // created: the goods never left the shelf. The document's own branch is the
    // branch it is posted in.
    await this.post(companyId, userId, id, true, document.branchId ?? null);
    return { posted: true, awaitingApproval: false, documentNumber: document.documentNumber };
  }

  async post(companyId: string, userId: string, id: string, mayReadCost = true, voucherBranchId: string | null = null,
    expectedVersion?: unknown, requireVoucherVersion = false) {
    const initialDocument = await this.prisma.stockDocument.findFirst({
      where: { id, companyId, deletedAt: null },
      include: { lines: { orderBy: { lineNumber: 'asc' } } },
    });
    if (!initialDocument) throw new NotFoundException({ code: 'STOCK_DOCUMENT_NOT_FOUND', message: 'Stock document not found' });
    if (initialDocument.voucherKind && initialDocument.branchId !== voucherBranchId) throw new NotFoundException({ code: 'STOCK_VOUCHER_NOT_FOUND', message: 'Stock voucher not found' });
    if (initialDocument.voucherKind && requireVoucherVersion && (!Number.isSafeInteger(expectedVersion) || (expectedVersion as number) < 0)) {
      throw new BadRequestException({ code: 'STOCKVOUCHER_VERSION_REQUIRED', message: 'expectedVersion is required for posting a stock voucher' });
    }
    if (initialDocument.status !== InvoiceStatus.DRAFT) {
      throw new BadRequestException({ code: 'STOCKDOC_POST_NOT_DRAFT', message: `Only a draft stock document can be posted (current status: ${initialDocument.status})` });
    }
    if (initialDocument.voucherKind && (!initialDocument.reviewedAt || !initialDocument.approvedAt)) {
      throw new BadRequestException({ code: 'VOUCHER_NOT_APPROVED', message: 'Stock voucher must be reviewed and approved before posting' });
    }
    // A loss is approved before it is posted, by somebody other than the person
    // who wrote it down - enforced here, on every posting route, so no
    // alternative endpoint can bypass it.
    if (initialDocument.kind === StockDocumentKind.WRITE_OFF &&
        (!initialDocument.approvedAt || !initialDocument.approvedBy)) {
      throw new BadRequestException({
        code: 'WRITE_OFF_NOT_APPROVED',
        message: 'A write-off must be approved before it is posted. / يجب اعتماد مستند الإعدام قبل ترحيله.',
      });
    }
    // Recording, approving and posting a loss are not the job of one person:
    // the person who recorded it may not post it either.
    if (initialDocument.kind === StockDocumentKind.WRITE_OFF &&
        initialDocument.createdBy && initialDocument.createdBy === userId &&
        (await this.settings.get(companyId)).segregationOfDuties) {
      throw new BadRequestException({
        code: 'WRITE_OFF_SELF_POST',
        message: 'The person who recorded a write-off cannot post it while segregation of duties is on. / لا يجوز أن يرحّل المستخدم مستند الإعدام الذي أنشأه لأن الفصل بين المهام مفعّل. اطلب من شخص آخر الترحيل أو أوقف الفصل بين المهام من إعدادات الشركة.',
      });
    }
    if (initialDocument.kind === StockDocumentKind.TRANSFER &&
        initialDocument.lines.some((line) => !line.quantity.greaterThan(0))) {
      throw new BadRequestException({ code: 'TRANSFER_QTY_NOT_POSITIVE', message: 'Transfer quantities must be positive before posting' });
    }
    await this.prisma.$transaction(async (tx) => {
      // Claim the row before reading the lines used for posting. An edit or
      // workflow transition may have committed after the preliminary read;
      // all financial work must use the version protected by this row lock.
      // The conditional update is also the idempotency guard: a replayed post
      // finds the document no longer DRAFT and is refused instead of posting
      // a second time.
      const claimed = await tx.stockDocument.updateMany({
        where: { id, companyId, status: InvoiceStatus.DRAFT, deletedAt: null },
        data: { status: InvoiceStatus.POSTED, postedAt: new Date(), postedBy: userId },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException({ code: 'STOCK_DOCUMENTS_POST_E141', message: 'This document has just been posted by someone else.' });
      }
      const reloaded = await (tx.stockDocument.findFirst
        ? tx.stockDocument.findFirst({
            where: { id, companyId, deletedAt: null },
            include: { lines: { orderBy: { lineNumber: 'asc' } } },
          })
        : Promise.resolve(null));
      const document = reloaded ?? initialDocument;
      if (!document) throw new NotFoundException({ code: 'STOCK_DOCUMENT_NOT_FOUND', message: 'Stock document not found' });
      if (document.voucherKind && document.branchId !== voucherBranchId) throw new NotFoundException({ code: 'STOCK_VOUCHER_NOT_FOUND', message: 'Stock voucher not found' });
      if (document.voucherKind && expectedVersion !== undefined && document.editVersion !== expectedVersion) {
        throw new ConflictException({ code: 'VOUCHER_CHANGED_RELOAD', message: 'The voucher has changed; reload the latest version' });
      }
      if (document.voucherKind && (!document.reviewedAt || !document.approvedAt)) {
        throw new BadRequestException({ code: 'VOUCHER_NOT_APPROVED', message: 'Stock voucher must be reviewed and approved before posting' });
      }
      if (document.kind === StockDocumentKind.WRITE_OFF && (!document.approvedAt || !document.approvedBy)) {
        throw new BadRequestException({ code: 'STOCK_DOCUMENTS_POST_E142', message: 'A write-off must be approved before it is posted. / يجب اعتماد مستند الإعدام قبل ترحيله.' });
      }
      // A closed period is a finished year. Stock may not move into it either:
      // a transfer or a zero-value document writes no journal, so the ledger
      // check alone would let it through and change a signed-off year.
      const stockPeriod = tx.fiscalPeriod?.findFirst
        ? await tx.fiscalPeriod.findFirst({
            where: { companyId, startDate: { lte: document.documentDate }, endDate: { gte: document.documentDate } },
          })
        : null;
      if (stockPeriod && stockPeriod.status === 'CLOSED') {
        const day = document.documentDate.toISOString().slice(0, 10);
        throw new BadRequestException({
          code: 'PERIOD_CLOSED',
          message: `Period ${stockPeriod.code} is closed, so nothing can be posted on ${day}`,
          params: { code: stockPeriod.code, day },
        });
      }
      if (document.voucherKind === 'ISSUE') {
        if (!document.costCenterId) {
          throw new BadRequestException({ code: 'COST_CENTER_REQUIRED_ISSUE', message: 'A cost center is required when issuing stock from a warehouse.' });
        }
        // Hold a shared row lock through commit. Cost-centre UPDATE/DELETE
        // must either finish before our validation (so we see its new state)
        // or wait until this posting commits.
        await tx.$queryRaw(Prisma.sql`
          SELECT id FROM cost_centers
          WHERE id = ${document.costCenterId}::uuid AND "companyId" = ${companyId}::uuid
          FOR SHARE
        `);
        await this.costCenters.assertPostable(tx, companyId, [document.costCenterId], document.documentDate);
      }
      if (document.kind === StockDocumentKind.TRANSFER &&
          document.lines.some((line) => !line.quantity.greaterThan(0))) {
        throw new BadRequestException({ code: 'TRANSFER_QTY_NOT_POSITIVE', message: 'Transfer quantities must be positive before posting' });
      }

      // Where the goods are: named on the document, or the branch's default
      // for a document that names none. Resolved here so a transfer between
      // two piles cannot be half-recorded.
      if (document.kind === StockDocumentKind.COUNT && !document.toWarehouseId) await this.assertCountNamesWarehouse(tx, companyId, document.branchId);
      const toWarehouseId = await this.warehouses.resolve(
        tx,
        companyId,
        document.branchId,
        document.toWarehouseId,
      );
      const fromWarehouseId = document.fromBranchId
        ? await this.warehouses.resolve(
            tx,
            companyId,
            document.fromBranchId,
            document.fromWarehouseId,
          )
        : toWarehouseId;

      const journalLines: Array<{
        accountId: string;
        debit?: Prisma.Decimal;
        credit?: Prisma.Decimal;
        description: string;
        costCenterId?: string | null;
      }> = [];
      let valueChange = new Prisma.Decimal(0);

      // Source-shelf checks read a shelf and then act on it, so the item locks
      // are taken up front in one sorted order.
      const lockedWarehouses = (
        document.kind === StockDocumentKind.TRANSFER
          ? [fromWarehouseId, toWarehouseId]
          : document.kind === StockDocumentKind.WRITE_OFF
            ? [toWarehouseId]
            : // An adjustment that takes stock out checks a shelf like an issue
              // does, so it joins the same sorted lock order: two issues
              // across two warehouses with the items in opposite order can no
              // longer wait on each other.
              document.kind === StockDocumentKind.ADJUSTMENT &&
                document.lines.some((l) => new Prisma.Decimal(l.quantity as never).isNegative())
              ? [toWarehouseId]
              : []
      ).filter((w): w is string => !!w);
      if (lockedWarehouses.length) {
        // Same order as an issue: every item advisory key first (sorted over
        // both ends), then the warehouse rows (sorted), never the reverse.
        const keys = Array.from(
          new Set(lockedWarehouses.flatMap((w) => document.lines.map((l) => `${w}:${l.itemId}`))),
        ).sort();
        // One round trip for the whole sorted key set: a 200-line document
        // takes its locks in one call instead of 200, still in the order that
        // keeps two postings from deadlocking each other.
        if (keys.length) {
          // The inner ORDER BY fixes the lock order; a flat unnest could take
          // them in array order, which is already sorted, but make it explicit.
          await tx.$executeRaw(
            Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(k, 0)) FROM (SELECT k FROM unnest(${keys}::text[]) AS k ORDER BY k) AS ordered`,
          );
        }
        for (const w of Array.from(new Set(lockedWarehouses)).sort()) {
          await this.warehouses.lockForPosting(tx, companyId, w);
        }
      }

      // Lines are applied in item order (then line number), not the order they
      // were typed: every posting then meets the shared branch and warehouse
      // balance rows in the same sequence, so two documents on the same items
      // typed in opposite order cannot deadlock each other. The document, its
      // movements and its totals are the same whatever order they are applied in.
      const lineOrder = [...document.lines].sort((a, b) =>
        a.itemId === b.itemId ? a.lineNumber - b.lineNumber : a.itemId < b.itemId ? -1 : 1);
      for (const line of lineOrder) {
        if (document.kind === StockDocumentKind.TRANSFER) {
          // Out of the source branch, into the destination, at the cost the
          // stock actually carries. No value is created or destroyed, so no
          // journal entry is needed: it is the same company's inventory.

          // Warehouse-level rule first: the branch total may cover the line
          // while this specific source warehouse does not. The guard locks
          // the warehouse row, which also serialises concurrent transfers
          // draining the same pile. Stock documents never overdraw a
          // warehouse, even if a legacy company setting permits negative
          // stock in other workflows.
          await this.warehouses.assertWarehouseAvailable({
            tx,
            companyId,
            warehouseId: fromWarehouseId,
            itemId: line.itemId,
            quantity: line.quantity,
            allowNegative: false,
            reference: document.documentNumber,
          });

          const fromBalance = await this.balance(tx, companyId, document.fromBranchId as string, line.itemId);
          const availableQty = fromBalance?.quantity ?? new Prisma.Decimal(0);
          const availableValue = fromBalance?.value ?? new Prisma.Decimal(0);
          // A stock issue never takes the shelf below zero. The old setting that
          // allowed it is gone: it changed nothing anyone could rely on and left
          // the ledger able to hold a negative balance.
          if (availableQty.lessThan(line.quantity)) {
            throw new BadRequestException({ code: 'STOCKDOC_TRANSFER_SHORT_STOCK', message: `Not enough stock to transfer: ${availableQty.toFixed(MONEY_SCALE)} on hand, ` +
                `${line.quantity.toFixed(MONEY_SCALE)} requested.` });
          }
          // What the goods are worth where they leave, not what the branch
          // averages: a transfer carries the source shelf's cost to the
          // destination, and the destination re-averages with it.
          // Prefer the source shelf's own average; when the ledger service is
          // not available (or the shelf holds nothing) fall back to the branch
          // average of the source, and to the draft cost when nothing is held.
          // Goods leaving a transit warehouse are received at the cost they were
          // sent at (the transfer line carries it). The transit shelf blends every
          // open transfer of the item, so its average would price this receipt
          // with somebody else's cost.
          const transitSource = typeof (tx as unknown as { warehouse?: { findFirst?: unknown } }).warehouse?.findFirst === 'function'
            ? await tx.warehouse.findFirst({ where: { id: fromWarehouseId as string, companyId }, select: { isTransit: true } })
            : null;
          let unitCost: Prisma.Decimal;
          // The cost the goods left the first warehouse at travels on the
          // transfer line, written there when the dispatch posted. A lot cost
          // is only the fallback for transfers dispatched before that write
          // existed: the transit warehouse's own average blends every transfer
          // passing through it, so pricing one consignment from it would value
          // those goods with another transfer's cost.
          const transitLotCost = transitSource?.isTransit && line.batchId &&
            typeof (tx as { itemBatch?: { findFirst?: unknown } }).itemBatch?.findFirst === 'function'
            ? (
                await tx.itemBatch.findFirst({
                  // The lot that sat in THIS transit warehouse; a lot from
                  // another warehouse or a deleted one must not price it.
                  where: { id: line.batchId, companyId, itemId: line.itemId, warehouseId: fromWarehouseId as string, deletedAt: null },
                  select: { unitCost: true },
                })
              )?.unitCost?.toDecimalPlaces(MONEY_SCALE) ?? null
            : null;
          const receiptCost = StockDocumentsService.receiptCostOutOfTransit({
            sourceIsTransit: Boolean(transitSource?.isTransit),
            lineCost: line.unitCost,
            transitLotCost,
          });
          let totalCost: Prisma.Decimal;
          if (receiptCost) {
            unitCost = receiptCost;
            totalCost = unitCost.mul(line.quantity).toDecimalPlaces(MONEY_SCALE);
          } else if (typeof (this.ledger as unknown as { position?: unknown }).position === 'function') {
            // Locked like the branch balance above: a receipt posting into the
            // same shelf between this read and the ledger's own locked write
            // would otherwise move the average after this line was priced, and
            // the transfer would carry a cost the shelf no longer holds. The
            // lock order stays warehouse row, then branch row, then shelf row,
            // the same order the reversal path takes.
            const sourceShelf = await this.ledger.position(tx, {
              companyId,
              branchId: document.fromBranchId as string,
              warehouseId: fromWarehouseId,
              itemId: line.itemId,
            }, { forUpdate: true });
            if (sourceShelf.quantity.greaterThan(0)) {
              // The value leaves at the shelf's own average, at the six decimals
              // the average is kept in, and it is rounded once - on the total.
              // Rounding the unit cost to the money scale first and then
              // multiplying loses value on a large quantity: 30000 units at
              // 3.333333 leave 99999.0000 instead of 100000, so the shelf that
              // empties keeps a fils of valuation and the one that fills is
              // short. The last unit also has to carry the whole shelf value,
              // which is what issuePrice does.
              const priced = this.ledger.issuePrice(sourceShelf, line.quantity);
              totalCost = priced.value.toDecimalPlaces(MONEY_SCALE);
              unitCost = line.quantity.isZero()
                ? line.unitCost
                : totalCost.div(line.quantity).toDecimalPlaces(MONEY_SCALE);
            } else {
              unitCost = availableQty.isZero()
                ? line.unitCost
                : availableValue.div(availableQty).toDecimalPlaces(MONEY_SCALE);
              totalCost = unitCost.mul(line.quantity).toDecimalPlaces(MONEY_SCALE);
            }
          } else {
            unitCost = availableQty.isZero()
              ? line.unitCost
              : availableValue.div(availableQty).toDecimalPlaces(MONEY_SCALE);
            totalCost = unitCost.mul(line.quantity).toDecimalPlaces(MONEY_SCALE);
          }

          // The line keeps the cost it moved at, so the printed document and
          // the movements it produced always agree.
          await tx.stockDocumentLine.update({
            where: { id: line.id },
            data: { unitCost, totalCost },
          });

          await this.move(tx, {
            companyId,
            branchId: document.fromBranchId as string,
            itemId: line.itemId,
            date: document.documentDate,
            direction: StockDirection.OUT,
            quantity: line.quantity,
            enteredUnit: line.unitName,
            enteredQuantity: line.unitQuantity,
            unitFactor: line.unitFactor,
            baseUnitName: line.unitName ?? 'unit',
            unitCost,
            totalCost,
            referenceType: 'STOCK_TRANSFER_OUT',
            referenceId: document.id,
            sourceLineId: line.id,
            referenceNumber: document.documentNumber,
            userId,
            requireStock: true,
            warehouseId: fromWarehouseId,
            batchId: line.batchId ?? null,
            storageLocationId: line.storageLocationId ?? null,
          });
          const receivingShelf = (line as { toStorageLocationId?: string | null }).toStorageLocationId ?? null;
          if (receivingShelf) {
            const ok = await tx.storageLocation.findFirst({
              where: { id: receivingShelf, companyId, warehouseId: toWarehouseId ?? undefined, deletedAt: null, isActive: true },
              select: { id: true },
            });
            if (!ok) {
              throw new BadRequestException({
                code: 'STOCK_DOC_TARGET_LOCATION_INVALID',
                message:
                  `المستند ${document.documentNumber}: موقع الاستلام لم يعد نشطًا أو حُذف. صحّح موقع الاستلام في المسودة أو اتركه فارغًا ثم رحّل من جديد؛ لم يتغير أي رصيد. / ` +
                  `Document ${document.documentNumber}: the receiving location is no longer active or was deleted. Correct it on the draft or leave it empty, then post again; no balance changed.`,
                errors: { locationId: receivingShelf },
              });
            }
          }
          const destinationLots: Array<{ batchId: string; quantity: Prisma.Decimal; unitCost: Prisma.Decimal }> = [];
          // The lots travel with the goods. Only what the lots actually hold
          // is moved: a partial transfer moves the requested quantity out of
          // the source lot and the remainder stays where it was.
          await this.moveLots(tx, {
            companyId,
            userId,
            itemId: line.itemId,
            fromWarehouseId: fromWarehouseId ?? null,
            toWarehouseId,
            toBranchId: document.branchId,
            quantity: line.quantity,
            batchId: line.batchId ?? null,
            date: document.documentDate,
            referenceNumber: document.documentNumber,
            destinationLots,
          });
          // A line that names a lot must be covered by that lot. If the lot was
          // emptied, quarantined or written off after the draft was saved,
          // nothing moves out of it: the shelf would move in both warehouses
          // while the lot card stayed where it was, so the goods would vanish
          // from the lot and arrive belonging to no lot at all.
          if (line.batchId) {
            const movedFromLot = destinationLots.reduce(
              (sum, lot) => sum.plus(lot.quantity),
              new Prisma.Decimal(0),
            );
            if (!movedFromLot.equals(line.quantity)) {
              throw new BadRequestException({
                code: 'STOCK_DOC_TRANSFER_LOT_SHORT',
                message:
                  `المستند ${document.documentNumber} (سطر ${line.lineNumber}): الدفعة المختارة لا تغطي كمية السطر، فقد تكون فرغت أو حُجزت أو أُعدمت بعد حفظ المسودة. اختر دفعة أخرى أو عدّل كمية السطر ثم احفظ ورحّل من جديد؛ لم يتغير أي رصيد. / ` +
                  `Document ${document.documentNumber} (line ${line.lineNumber}): the chosen lot does not cover the quantity on this line. It may have been emptied, quarantined or written off since the draft was saved. Choose another lot or correct the line quantity, then save and post again; no balance changed.`,
                errors: { lineNumber: String(line.lineNumber) },
              });
            }
          }
          if (!line.batchId && destinationLots.length > 0) {
            const held = await tx.itemBatch.findMany({
              where: { companyId, warehouseId: fromWarehouseId ?? undefined, itemId: line.itemId, deletedAt: null },
              select: { batchNumber: true, remainingQuantity: true },
              orderBy: { batchNumber: 'asc' },
            });
            const names = held.filter((l) => l.remainingQuantity.greaterThan(0)).map((l) => `${l.batchNumber}: ${l.remainingQuantity.toFixed(MONEY_SCALE)}`);
            throw new BadRequestException({
              code: 'STOCK_DOC_TRANSFER_LOT_REQUIRED',
              message:
                `المستند ${document.documentNumber} (سطر ${line.lineNumber}): الصنف له دفعات في المخزن المحوَّل منه ولم تُحدَّد الدفعة. اختر الدفعة المنقولة في السطر (${names.join('، ')}) أو قسّم الكمية على دفعات ثم رحّل من جديد؛ لم يتغير أي رصيد وبياناتك محفوظة. / ` +
                `Document ${document.documentNumber} (line ${line.lineNumber}): the item has lots in the source warehouse but no lot was chosen. Choose the lot to move on the line (${names.join(', ')}) or split the quantity over lots, then post again; no balance changed and your data is kept.`,
              errors: { lineNumber: String(line.lineNumber) },
            });
          }
          if (destinationLots.length > 0 &&
              !(destinationLots.length === 1 && destinationLots[0].quantity.equals(line.quantity))) {
            throw new BadRequestException({
              code: 'STOCK_DOC_TRANSFER_LOT_COVERAGE',
              message:
                `المستند ${document.documentNumber} (سطر ${line.lineNumber}): الكمية المطلوبة تتوزع على أكثر من دفعة أو لا تغطيها دفعة واحدة بالكامل، ولا يمكن تتبعها بدقة. اختر دفعة واحدة تغطي الكمية أو قسّم السطر إلى أسطر بدفعة لكل سطر؛ لم يتغير أي رصيد وبياناتك محفوظة في المسودة. / ` +
                `Document ${document.documentNumber} (line ${line.lineNumber}): the quantity spans several lots or is not fully covered by one lot, so it cannot be tracked exactly. Pick one lot that covers the quantity, or split the line into one line per lot; no balance changed and your draft is kept.`,
              errors: { lineNumber: String(line.lineNumber) },
            });
          }
          await this.move(tx, {
            companyId,
            branchId: document.branchId,
            itemId: line.itemId,
            date: document.documentDate,
            direction: StockDirection.IN,
            quantity: line.quantity,
            enteredUnit: line.unitName,
            enteredQuantity: line.unitQuantity,
            unitFactor: line.unitFactor,
            baseUnitName: line.unitName ?? 'unit',
            unitCost,
            totalCost,
            referenceType: 'STOCK_TRANSFER_IN',
            referenceId: document.id,
            sourceLineId: line.id,
            referenceNumber: document.documentNumber,
            userId,
            requireStock: false,
            warehouseId: toWarehouseId,
            // The IN movement is bound to the DESTINATION lot that actually
            // received the goods (not the source lot id), so the receiving
            // lot's shelf balance sees it. A transfer spread over several lots
            // or only partly covered by lots keeps the legacy binding.
            batchId:
              destinationLots.length === 1 && destinationLots[0].quantity.equals(line.quantity)
                ? destinationLots[0].batchId
                : (line.batchId ?? null),
            // The source shelf belongs to the source warehouse; the receiving shelf
            // is the one the document names for it, or none (arrive unlocated).
            storageLocationId: (line as { toStorageLocationId?: string | null }).toStorageLocationId ?? null,
          });
          if (destinationLots.length === 1 && destinationLots[0].quantity.equals(line.quantity)) {
            await tx.$executeRaw(Prisma.sql`
              UPDATE "stock_movements" SET "lotUnitCost" = ${destinationLots[0].unitCost}
               WHERE "companyId" = ${companyId}::uuid AND "referenceId" = ${document.id}::uuid
                 AND "referenceType" = 'STOCK_TRANSFER_IN' AND "itemId" = ${line.itemId}::uuid
                 AND "batchId" = ${destinationLots[0].batchId}::uuid
            `);
          }

          continue;
        }

        // ADJUSTMENT, WRITE_OFF and COUNT all come down to "this many units move".
        let quantity = line.quantity;
        let unitCost = line.unitCost;
        // Set only where the cost is a stand-in rather than a figure the books
        // know; every other path leaves it false and values goods for real.
        let costEstimated = false;
        // Re-check the line's shelf as it is NOW: a shelf may have been deleted
        // or switched off since the draft was written. Goods may leave an
        // inactive shelf (a deficit drains it) but never arrive on one.
        if (
          line.storageLocationId &&
          (document.kind === StockDocumentKind.ADJUSTMENT || document.kind === StockDocumentKind.COUNT)
        ) {
          const shelfNow = await tx.storageLocation.findFirst({
            where: { id: line.storageLocationId, companyId, deletedAt: null },
            select: { code: true, isActive: true },
          });
          if (!shelfNow || (quantity.greaterThan(0) && !shelfNow.isActive)) {
            throw new BadRequestException({
              code: 'STOCK_DOC_LOCATION_INVALID',
              message:
                `المستند ${document.documentNumber}: ${shelfNow ? `الموقع ${shelfNow.code} لم يعد نشطًا ولا يستقبل فائضًا` : 'موقع السطر حُذف'}. صحّح موقع السطر في المسودة أو اتركه فارغًا ثم رحّل من جديد؛ لم يتغير أي رصيد. / ` +
                `Document ${document.documentNumber}: ${shelfNow ? `location ${shelfNow.code} is no longer active and cannot receive a surplus` : 'the line location was deleted'}. Correct the line location on the draft or leave it empty, then post again; no balance changed.`,
              errors: { lineNumber: String(line.lineNumber) },
            });
          }
        }
        // For an issue (negative adjustment or write-off) take the warehouse
        // lock before the branch balance lock, as transfer and reversal do;
        // taking them in the opposite order can deadlock.
        if (
          (document.kind === StockDocumentKind.ADJUSTMENT ||
            document.kind === StockDocumentKind.WRITE_OFF) &&
          quantity.lessThan(0)
        ) {
          await this.warehouses.assertWarehouseAvailable({
            tx,
            companyId,
            warehouseId: toWarehouseId,
            itemId: line.itemId,
            quantity: quantity.abs(),
            // An issue/negative adjustment cannot overdraw its selected pile.
            // There is no setting that relaxes this any more.
            allowNegative: false,
            reference: document.documentNumber,
          });
        }
        // A count reconciles the selected pile, not every warehouse in the
        // branch. Lock the warehouse before the branch balance (the same order
        // as issues and transfers).
        if (document.kind === StockDocumentKind.COUNT && toWarehouseId) {
          await this.warehouses.lockForPosting(tx, companyId, toWarehouseId);
        }
        const balance = await this.balance(tx, companyId, document.branchId, line.itemId);
        const onHand = balance?.quantity ?? new Prisma.Decimal(0);
        const onHandValue = balance?.value ?? new Prisma.Decimal(0);
        const averageCost = onHand.isZero()
          ? new Prisma.Decimal(0)
          : onHandValue.div(onHand).toDecimalPlaces(MONEY_SCALE);

        // A transfer settlement marks its write-off statedLineCost and writes
        // the dispatch cost of the goods on each line: the consignment leaves
        // the transit warehouse at the value it carried in, not at the branch
        // blend or the transit pile's mixed average. Only the transfer itself
        // sets the flag; a client draft cannot.
        const keepStatedCost =
          document.kind === StockDocumentKind.WRITE_OFF &&
          (document as { statedLineCost?: boolean }).statedLineCost === true &&
          quantity.lessThan(0) &&
          unitCost.greaterThan(0);

        if (document.kind === StockDocumentKind.COUNT) {
          // A count is of a place, not of a company. When it names a
          // warehouse, the book figure it is compared with is that warehouse's
          // own card - the same figure the difference report calls the system
          // quantity.
          const bookQuantity =
            toWarehouseId
              ? await this.warehouses.availableQuantity(tx, companyId, toWarehouseId, line.itemId)
              : onHand;
          const counted = line.countedQuantity ?? new Prisma.Decimal(0);
          quantity = counted.minus(bookQuantity);
          // Shortfalls consume existing inventory at its locked moving-average
          // cost; a draft's arbitrary price cannot rewrite that valuation.
          if (quantity.isNegative() || unitCost.isZero()) {
            unitCost = averageCost;
            // The counted pile's own average, not the branch blend, prices a
            // shortfall or a zero-cost surplus in that pile.
            if (toWarehouseId && typeof (this.ledger as unknown as { position?: unknown }).position === 'function') {
              const pile = await this.ledger.position(tx, { companyId, branchId: document.branchId, warehouseId: toWarehouseId, itemId: line.itemId });
              if (pile.quantity.greaterThan(0)) unitCost = pile.unitCost.toDecimalPlaces(MONEY_SCALE);
            }
          }
          await tx.stockDocumentLine.update({
            where: { id: line.id },
            data: { quantity, unitCost, totalCost: unitCost.mul(quantity.abs()).toDecimalPlaces(MONEY_SCALE) },
          });
        } else if (quantity.lessThan(0)) {
          // A write-off or issue leaves at the locked moving-average cost; an
          // arbitrary draft cost would misstate both stock and the cost centre.
          // The transfer settlement's write-off is the marked exception above.
          if (!keepStatedCost) unitCost = averageCost;
          await tx.stockDocumentLine.update({ where: { id: line.id }, data: { unitCost, totalCost: unitCost.mul(quantity.abs()).toDecimalPlaces(MONEY_SCALE) } });
        } else if (quantity.greaterThan(0) && unitCost.isZero() && !keepStatedCost) {
          // Goods that appear on a shelf with no cost attached - the surplus a
          // stock count finds on an item the books do not carry yet - must not
          // enter at zero: a zero receipt drags the shelf average down, and
          // every later issue then leaves at that lower cost. They enter at what
          // the books already know the item is worth.
          const known = await this.knownUnitCost(tx, companyId, document.branchId, toWarehouseId, line.itemId, averageCost);
          if (known.greaterThan(0)) {
            unitCost = known;
          } else if (document.kind === StockDocumentKind.ADJUSTMENT) {
            // A manual adjustment on a zero balance: nothing in the books knows
            // this item at all - no balance, no history, nothing ever paid. The
            // catalogue price stands in, because goods worth nothing would drag
            // every later issue down with them, and the movement says the figure
            // is an estimate so no report presents it as a real cost. With no
            // catalogue price either there is nothing honest to use, so the line
            // asks for one instead of guessing zero.
            const catalogue = await this.cataloguePrice(tx, companyId, line.itemId);
            if (!catalogue.greaterThan(0)) {
              throw new BadRequestException({
                code: 'STOCK_DOC_UNIT_COST_REQUIRED',
                message:
                  `المستند ${document.documentNumber}: السطر ${line.lineNumber} يضيف كمية على رصيد صفري، والدفاتر لا تعرف للصنف أي تكلفة، ولا يوجد سعر كتالوج. أدخل تكلفة الوحدة للسطر ثم رحّل من جديد؛ لم يتغير أي رصيد. / ` +
                  `Document ${document.documentNumber}: line ${line.lineNumber} adds quantity on a zero balance and nothing in the books prices the item - no cost history and no catalogue price. Enter the unit cost on the line and post again; no balance changed.`,
                errors: { lineNumber: String(line.lineNumber) },
              });
            }
            unitCost = catalogue;
            costEstimated = true;
          }
        }

        if (quantity.isZero()) continue;

        const direction = quantity.greaterThan(0) ? StockDirection.IN : StockDirection.OUT;
        const absoluteQuantity = quantity.abs();
        let totalCost = unitCost.mul(absoluteQuantity).toDecimalPlaces(MONEY_SCALE);
        // Goods that leave a warehouse are valued at THAT warehouse's own
        // average, and the whole warehouse value leaves with the last unit. The
        // branch average blends other warehouses and would leave the selected
        // warehouse with value and no quantity (or the reverse), so the branch
        // book and the warehouse books would drift apart.
        if (
          !keepStatedCost &&
          direction === StockDirection.OUT &&
          toWarehouseId &&
          typeof (this.ledger as unknown as { position?: unknown }).position === 'function'
        ) {
          const shelfBook = await this.ledger.position(tx, {
            companyId,
            branchId: document.branchId,
            warehouseId: toWarehouseId,
            itemId: line.itemId,
          });
          if (shelfBook.quantity.greaterThan(0)) {
            const priced = this.ledger.issuePrice(shelfBook, absoluteQuantity);
            totalCost = priced.value.toDecimalPlaces(MONEY_SCALE);
            unitCost = absoluteQuantity.isZero()
              ? unitCost
              : totalCost.div(absoluteQuantity).toDecimalPlaces(MONEY_SCALE);
          }
        }

        await tx.stockDocumentLine.update({
          where: { id: line.id },
          data: { unitCost, totalCost },
        });

        await this.move(tx, {
          companyId,
          branchId: document.branchId,
          itemId: line.itemId,
          date: document.documentDate,
          direction,
          quantity: absoluteQuantity,
          enteredUnit: line.unitName,
          enteredQuantity: line.unitQuantity,
          unitFactor: line.unitFactor,
          baseUnitName: line.unitName ?? 'unit',
          unitCost,
          totalCost,
          referenceType:
            document.kind === StockDocumentKind.COUNT
              ? 'STOCK_COUNT'
              : document.kind === StockDocumentKind.WRITE_OFF
                ? 'STOCK_WRITE_OFF'
                : 'STOCK_ADJUSTMENT',
          referenceId: document.id,
          sourceLineId: line.id,
          referenceNumber: document.documentNumber,
          userId,
          requireStock: direction === StockDirection.OUT,
          warehouseId: toWarehouseId,
          costCenterId: document.costCenterId,
          costEstimated,
          batchId: line.batchId ?? null,
          storageLocationId: line.storageLocationId ?? null,
        });

        // A line that names a lot moves that lot, not only the shelf: a
        // write-off must not leave the lot card claiming goods that have been
        // destroyed, and a count that found units missing from a lot must
        // take them out of that lot.
        if (line.batchId) {
          // Evidence for an exact reversal: the lot's per-unit cost at the moment
          // this line touched it (the lot cost is not changed by these documents).
          const lotBefore = await tx.itemBatch.findFirst({ where: { id: line.batchId, companyId }, select: { unitCost: true, expiryDate: true, batchNumber: true, status: true } });
          // A lot held in quarantine is not for sale or use: an issue voucher must not take it, named or auto-picked.
          if (document.voucherKind === 'ISSUE' && direction === StockDirection.OUT && (lotBefore as { status?: string } | null)?.status === 'QUARANTINE') {
            throw new BadRequestException({ code: 'STOCKVOUCHER_LOT_QUARANTINE', message: `Line ${line.lineNumber}: lot ${lotBefore?.batchNumber} is in quarantine and cannot be issued on a voucher` });
          }
          // Expired stock does not leave on an issue voucher: a sale needs a recorded expiry
          // approval, and a voucher would otherwise be a way around it. Expired goods are
          // written off, which is approved by a second person and recorded as a loss.
          if (document.voucherKind === 'ISSUE' && direction === StockDirection.OUT && lotBefore?.expiryDate &&
              lotBefore.expiryDate.toISOString().slice(0, 10) < companyTodayDate().toISOString().slice(0, 10)) {
            throw new BadRequestException({
              code: 'STOCKVOUCHER_LOT_EXPIRED',
              message: `Line ${line.lineNumber}: lot ${lotBefore.batchNumber} has expired and cannot be issued on a voucher`,
              params: { line: String(line.lineNumber), lot: lotBefore.batchNumber, expiry: lotBefore.expiryDate.toISOString().slice(0, 10) },
            });
          }
          if (lotBefore) {
            await tx.$executeRaw(Prisma.sql`
              UPDATE "stock_movements" SET "lotUnitCost" = ${lotBefore.unitCost}
               WHERE "companyId" = ${companyId}::uuid AND "referenceId" = ${document.id}::uuid
                 AND "itemId" = ${line.itemId}::uuid AND "batchId" = ${line.batchId}::uuid
                 AND "lotUnitCost" IS NULL
            `);
          }
          if (direction === StockDirection.OUT) {
            const claimedBatch = await tx.itemBatch.updateMany({
              where: {
                id: line.batchId,
                companyId,
                remainingQuantity: { gte: absoluteQuantity },
              },
              data: { remainingQuantity: { decrement: absoluteQuantity } },
            });
            if (claimedBatch.count !== 1) {
              throw new BadRequestException({ code: 'STOCK_DOCUMENTS_POST_E143', message: 'The lot does not hold enough for that quantity. / الدفعة لا تحمل الكمية المطلوبة.' });
            }
            await tx.$executeRaw(Prisma.sql`
              UPDATE "item_batches"
                 SET "status" = 'CLOSED'
               WHERE "id" = ${line.batchId}::uuid
                 AND "remainingQuantity" = 0
                 AND "status" <> 'WRITTEN_OFF'
            `);
          } else {
            await tx.itemBatch.updateMany({ where: { id: line.batchId, status: 'CLOSED' }, data: { status: 'OPEN' } }); // goods arriving reopen an emptied lot
            await tx.itemBatch.updateMany({
              where: { id: line.batchId, companyId },
              data: {
                remainingQuantity: { increment: absoluteQuantity },
                receivedQuantity: { increment: absoluteQuantity },
              },
            });
          }
        }

        valueChange = valueChange.plus(
          direction === StockDirection.IN ? totalCost : totalCost.negated(),
        );
      }

      // The inventory account follows the stock. A shortfall is a cost; a
      // surplus reduces it - both land on the inventory-difference account so
      // the reason can be argued about without touching the stock figure.
      let journal: { id: string; entryNumber: string } | null = null;
      if (!valueChange.isZero()) {
        const accounts = await this.accounts.resolve(tx, companyId, [
          'inventory',
          'inventoryDifference',
        ]);
        journalLines.push(
          valueChange.greaterThan(0)
            ? { accountId: accounts.inventory, debit: valueChange, description: 'Stock increase' }
            : { accountId: accounts.inventory, credit: valueChange.negated(), description: 'Stock decrease' },
        );
        // The contracting add-on's one hook. A voucher that belongs to a
        // contract puts its counterpart in work in progress instead of the
        // inventory-difference account; with the add-on off, or the voucher
        // not linked to a contract, the push below is exactly what it always
        // was.
        const contracting = await this.contractingCounterpart(tx, companyId, document, valueChange);
        if (contracting) {
          journalLines.push(
            valueChange.greaterThan(0)
              ? { accountId: contracting.wipAccountId, credit: contracting.amount,
                  description: document.reason ?? 'أعمال تحت التنفيذ', costCenterId: contracting.costCenterId }
              : { accountId: contracting.wipAccountId, debit: contracting.amount,
                  description: document.reason ?? 'أعمال تحت التنفيذ', costCenterId: contracting.costCenterId },
          );
          // Whatever the shelf moved by more than the station did stays a stock
          // difference: the entry balances, and the station's cost is never
          // quietly changed by a valuation the station did not cause.
          const rest = valueChange.abs().minus(contracting.amount);
          if (!rest.isZero()) {
            journalLines.push(
              rest.greaterThan(0)
                ? { accountId: accounts.inventoryDifference, credit: rest,
                    description: document.reason ?? 'Inventory difference', costCenterId: document.costCenterId }
                : { accountId: accounts.inventoryDifference, debit: rest.negated(),
                    description: document.reason ?? 'Inventory difference', costCenterId: document.costCenterId },
            );
          }
        } else {
          journalLines.push(
            valueChange.greaterThan(0)
              ? { accountId: accounts.inventoryDifference, credit: valueChange,
                  description: document.reason ?? 'Inventory difference', costCenterId: document.costCenterId }
              : { accountId: accounts.inventoryDifference, debit: valueChange.negated(),
                  description: document.reason ?? 'Inventory difference', costCenterId: document.costCenterId },
          );
        }

        journal = await this.posting.post(tx, {
          companyId,
          branchId: document.branchId,
          userId,
          entryDate: document.documentDate,
          description:
            document.kind === StockDocumentKind.COUNT
              ? 'Stock count difference'
              : document.kind === StockDocumentKind.WRITE_OFF
                ? `Write-off ${document.documentNumber}`
                : 'Stock adjustment',
          sourceType: 'STOCK_DOCUMENT',
          sourceId: document.id,
          sourceNumber: document.documentNumber,
          lines: journalLines,
        });

        await tx.stockDocument.update({
          where: { id: document.id },
          data: { journalEntryId: journal.id },
        });
      }

      await this.auditInTx(tx, {
        companyId, userId, action: 'POST', entity: 'stock_documents', entityId: id,
        after: {
          documentNumber: document.documentNumber,
          kind: document.kind,
          journalNumber: journal?.entryNumber ?? null,
          valueChange: valueChange.toFixed(MONEY_SCALE),
          // What actually moved. A posting recorded only as a value leaves the
          // reader unable to say which item and how much, which is the first
          // question asked of a stock entry. Costs are left out on purpose: the
          // log is readable by roles that may not see them.
          lines: document.lines.map((line) => ({
            itemId: line.itemId,
            quantity: line.quantity.toFixed(MONEY_SCALE),
            storageLocationId: (line as { storageLocationId?: string | null }).storageLocationId ?? null,
          })),
        },
      }, );

    }, { maxWait: 10000, timeout: 30000 });

    return this.findOne(companyId, id, mayReadCost, voucherBranchId);
  }

  /**
   * The contracting add-on's one hook, in the place that already decides where
   * a stock movement's counterpart goes.
   *
   * An issue against a contract takes the material's value to work in progress,
   * on the contract's own cost centre, instead of to the inventory-difference
   * account: the material did not go missing, it went to a station. A receipt
   * against a contract comes back at the cost the material was issued at on
   * that contract, and never takes the contract's balance below zero; what is
   * left over stays on inventory differences, because that part is a stock
   * difference and not the station's cost.
   *
   * With the add-on off, or the voucher not linked, this answers null and the
   * posting is exactly what it always was.
   */
  private async contractingCounterpart(
    tx: Prisma.TransactionClient,
    companyId: string,
    document: { id: string; voucherKind: string | null },
    valueChange: Prisma.Decimal,
  ): Promise<{ wipAccountId: string; amount: Prisma.Decimal; costCenterId: string } | null> {
    if (!document.voucherKind || !['ISSUE', 'RECEIPT'].includes(document.voucherKind)) return null;
    const rows = await tx.$queryRaw<{
      wipAccountId: string; contractId: string; costCenterId: string | null;
    }[]>(Prisma.sql`
      SELECT a.id AS "wipAccountId", k."contractId", c."costCenterId"
        FROM "contracting_stock_links" k
        JOIN contracts c ON c.id = k."contractId" AND c."companyId" = k."companyId"
        JOIN accounts a ON a."companyId" = k."companyId" AND a."deletedAt" IS NULL
                        AND a."nameAr" = 'أعمال تحت التنفيذ' AND a."isPostable" = true AND a."isActive" = true
       WHERE k."stockDocumentId" = ${document.id}::uuid AND k."companyId" = ${companyId}::uuid`);
    const link = rows[0];
    if (!link || !link.costCenterId) return null;
    const value = valueChange.abs();
    if (value.isZero()) return null;
    if (document.voucherKind === 'ISSUE') {
      return { wipAccountId: link.wipAccountId, amount: value, costCenterId: link.costCenterId };
    }

    // A receipt: what the material cost when it was issued to this contract.
    const issued = await tx.$queryRaw<{ itemId: string; quantity: Prisma.Decimal; cost: Prisma.Decimal }[]>(Prisma.sql`
      SELECT l."itemId", SUM(ABS(l."quantity")) AS quantity, SUM(ABS(l."totalCost")) AS cost
        FROM "contracting_stock_links" k
        JOIN stock_documents d ON d.id = k."stockDocumentId" AND d."voucherKind" = 'ISSUE'
        JOIN stock_document_lines l ON l."documentId" = d.id
       WHERE k."companyId" = ${companyId}::uuid AND k."contractId" = ${link.contractId}::uuid
       GROUP BY l."itemId"`);
    const unitCosts = new Map<string, Prisma.Decimal>();
    for (const row of issued) {
      const quantity = new Prisma.Decimal(row.quantity);
      if (quantity.isZero()) continue;
      unitCosts.set(row.itemId, new Prisma.Decimal(row.cost).div(quantity));
    }
    if (unitCosts.size === 0) return null;
    const lines = await tx.$queryRaw<{ itemId: string; quantity: Prisma.Decimal }[]>(Prisma.sql`
      SELECT "itemId", SUM(ABS("quantity")) AS quantity FROM stock_document_lines
       WHERE "documentId" = ${document.id}::uuid GROUP BY "itemId"`);
    let issuedCost = new Prisma.Decimal(0);
    for (const line of lines) {
      const unit = unitCosts.get(line.itemId);
      if (!unit) continue;
      issuedCost = issuedCost.plus(unit.mul(new Prisma.Decimal(line.quantity)));
    }
    if (issuedCost.lessThanOrEqualTo(0)) return null;
    const balance = await tx.$queryRaw<{ balance: Prisma.Decimal }[]>(Prisma.sql`
      SELECT COALESCE(SUM(l.debit - l.credit), 0) AS balance
        FROM journal_lines l JOIN journal_entries e ON e.id = l."journalEntryId"
       WHERE e."companyId" = ${companyId}::uuid AND e.status = 'POSTED'
         AND l."accountId" = ${link.wipAccountId}::uuid AND l."costCenterId" = ${link.costCenterId}::uuid`);
    const standing = new Prisma.Decimal(balance[0]?.balance ?? 0);
    if (standing.lessThanOrEqualTo(0)) return null;
    const amount = issuedCost.toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
    const capped = amount.greaterThan(standing) ? standing : amount;
    if (capped.lessThanOrEqualTo(0)) return null;
    return { wipAccountId: link.wipAccountId, amount: capped, costCenterId: link.costCenterId };
  }

  /** Reverses a posted document: opposite movements, and the entry mirror. */
  /// A document a transfer created belongs to the transfer's own lifecycle:
  /// reversing or discarding it here would leave the transfer's status and
  /// line counters telling a story the stock no longer matches, and a deleted
  /// settlement write-off would park the transfer in SETTLEMENT_PENDING
  /// forever. The transfer screen is where that document is undone.
  private async assertNotTransferManaged(companyId: string, id: string) {
    const action = await this.prisma.stockTransferAction.findFirst({
      where: { companyId, stockDocumentId: id },
      include: { transfer: { select: { documentNumber: true } } },
    });
    if (action) {
      throw new ConflictException({
        code: 'STOCK_DOC_TRANSFER_MANAGED',
        message: `هذا المستند أنشأه التحويل ${action.transfer.documentNumber}. ألغِ التحويل أو سوِّه من شاشة التحويلات بدل التعامل مع المستند مباشرة، حتى تبقى حالة التحويل وعداداته مطابقة للمخزون. لم يتغير شيء. / ` +
          `This document was created by transfer ${action.transfer.documentNumber}. Cancel or settle the transfer from the transfers screen instead of acting on the document directly, so the transfer's status and counters stay true to the stock. Nothing was changed.`,
      });
    }
  }

  async reverse(companyId: string, userId: string, id: string, mayReadCost = true, voucherBranchId: string | null = null, fromTransferCancel = false) {
    const document = await this.prisma.stockDocument.findFirst({
      where: { id, companyId, deletedAt: null },
      include: { lines: { orderBy: { lineNumber: 'asc' } } },
    });
    if (!document) throw new NotFoundException({ code: 'STOCK_DOCUMENT_NOT_FOUND', message: 'Stock document not found' });
    // The transfer's own cancel reverses its documents on purpose; everyone
    // else is refused above the document level.
    if (!fromTransferCancel) await this.assertNotTransferManaged(companyId, id);
    if (document.voucherKind && document.branchId !== voucherBranchId) throw new NotFoundException({ code: 'STOCK_VOUCHER_NOT_FOUND', message: 'Stock voucher not found' });
    if (document.status !== InvoiceStatus.POSTED) {
      throw new BadRequestException({ code: 'STOCK_DOCUMENTS_REVERSE_E144', message: 'Only a posted stock document can be reversed' });
    }

    if (document.kind === StockDocumentKind.TRANSFER &&
        document.lines.some((line) => line.quantity.isNegative())) {
      throw new BadRequestException({ code: 'STOCKDOC_REVERSE_NEGATIVE_TRANSFER', message: 'Cannot automatically reverse a transfer with negative quantities; contact support' });
    }
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.stockDocument.updateMany({
        where: { id, status: InvoiceStatus.POSTED },
        data: { status: InvoiceStatus.REVERSED },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException({ code: 'STOCK_DOCUMENTS_REVERSE_E145', message: 'This document has just been changed by someone else.' });
      }

      const reversalToWarehouseId = await this.warehouses.resolve(
        tx,
        companyId,
        document.branchId,
        document.toWarehouseId,
      );
      const reversalFromWarehouseId = document.fromBranchId
        ? await this.warehouses.resolve(
            tx,
            companyId,
            document.fromBranchId,
            document.fromWarehouseId,
          )
        : reversalToWarehouseId;

      // Check every pile that the reversal will take stock from before any
      // branch balance is locked or movement is written. Aggregate repeated
      // items: checking each line against the same starting balance would let
      // several individually affordable lines overdraw the warehouse.
      const outgoing = new Map<string, { warehouseId: string; itemId: string; quantity: Prisma.Decimal }>();
      for (const line of document.lines) {
        const warehouseId = reversalToWarehouseId;
        const isOutgoing = document.kind === StockDocumentKind.TRANSFER
          ? !line.quantity.isZero()
          : line.quantity.greaterThan(0);
        if (!warehouseId || !isOutgoing) continue;
        const key = `${warehouseId}:${line.itemId}`;
        const previous = outgoing.get(key);
        outgoing.set(key, {
          warehouseId,
          itemId: line.itemId,
          quantity: (previous?.quantity ?? new Prisma.Decimal(0)).plus(line.quantity.abs()),
        });
      }
      // Consistent warehouse ordering avoids taking warehouse locks in line
      // order; other posting paths still need real-Postgres concurrency tests.
      const checks = [...outgoing.values()].sort((a, b) =>
        a.warehouseId.localeCompare(b.warehouseId) || a.itemId.localeCompare(b.itemId),
      );
      for (const check of checks) {
        await this.warehouses.assertWarehouseAvailable({
          tx,
          companyId,
          warehouseId: check.warehouseId,
          itemId: check.itemId,
          quantity: check.quantity,
          allowNegative: false,
          reference: document.documentNumber,
        });
      }

      // The original ledger movements carry the authoritative valuation for
      // legacy documents as well as new ones; a draft line may have been zero.
      const originalTypes = document.kind === StockDocumentKind.TRANSFER
        ? ['STOCK_TRANSFER_OUT', 'STOCK_TRANSFER_IN']
        : [document.kind === StockDocumentKind.COUNT
            ? 'STOCK_COUNT'
            : document.kind === StockDocumentKind.WRITE_OFF
              ? 'STOCK_WRITE_OFF'
              : 'STOCK_ADJUSTMENT'];
      const originals = await tx.stockMovement.findMany({
        where: { companyId, referenceId: document.id, referenceType: { in: originalTypes } },
      });
      const usedOriginals = new Set<string>();
      // Value the reversal gives up because the shelf no longer carries the
      // original cost. It is posted on its own account, never absorbed into the
      // stock value, and the document records which lines were valued at the
      // current average.
      let valuationRecovery = new Prisma.Decimal(0);
      const valuedAtAverage: Array<{
        lineNumber: number;
        original: Prisma.Decimal;
        book: Prisma.Decimal;
        recovered: Prisma.Decimal;
      }> = [];

      for (const line of document.lines) {
        const targets =
          document.kind === StockDocumentKind.TRANSFER
            ? [
                { branchId: document.fromBranchId as string, warehouseId: reversalFromWarehouseId },
                { branchId: document.branchId, warehouseId: reversalToWarehouseId },
              ]
            : [{ branchId: document.branchId, warehouseId: reversalToWarehouseId }];

        let transferOriginal: { unitCost: Prisma.Decimal; totalCost: Prisma.Decimal } | null = null;
        for (const [index, target] of targets.entries()) {
          const branchId = target.branchId;
          if (line.quantity.isZero()) continue;
          // The original movement's direction, flipped.
          const wasOut =
            document.kind === StockDocumentKind.TRANSFER
              ? index === 0
              : line.quantity.lessThan(0);
          // Tied by line: a movement written with this line's id belongs to it and
          // to nothing else. Legacy movements (no line id) fall back to the
          // unique full-evidence match, which refuses when ambiguous.
          const tiedToLine = originals.filter((o) => (o as { sourceLineId?: string | null }).sourceLineId === line.id);
          const legacyPool = originals.filter((o) => !(o as { sourceLineId?: string | null }).sourceLineId);
          const original = takeOriginalStockMovement(tiedToLine.length > 0 ? tiedToLine : legacyPool, usedOriginals, {
            itemId: line.itemId,
            branchId,
            warehouseId: target.warehouseId,
            direction: wasOut ? StockDirection.OUT : StockDirection.IN,
            referenceType: document.kind === StockDocumentKind.TRANSFER
              ? (wasOut ? 'STOCK_TRANSFER_OUT' : 'STOCK_TRANSFER_IN')
              : (document.kind === StockDocumentKind.COUNT
                  ? 'STOCK_COUNT'
                  : document.kind === StockDocumentKind.WRITE_OFF
                    ? 'STOCK_WRITE_OFF'
                    : 'STOCK_ADJUSTMENT'),
            quantity: line.quantity.abs(),
          });
          if (document.kind === StockDocumentKind.TRANSFER) {
            if (transferOriginal &&
                (!original.unitCost.equals(transferOriginal.unitCost) ||
                 !original.totalCost.equals(transferOriginal.totalCost))) {
              throw new BadRequestException({ code: 'STOCKDOC_REVERSE_COST_DIFFERS', message: 'The original transfer movements have different costs; it cannot be reversed automatically.' });
            }
            transferOriginal = original;
          }
          // The reversal lands on the shelf the ORIGINAL movement used on that
          // side: a transfer's source shelf on the way back, its receiving
          // shelf (or the unlocated pile) when the goods leave the destination.
          const originalShelf = (original as { storageLocationId?: string | null }).storageLocationId ?? null;
          const originalBatch = (original as { batchId?: string | null }).batchId ?? null;
          // Transfer legs: the issue leg must carry exactly the line's lot (or none
          // when the line has none); the receipt leg must carry a lot when the line
          // names one and none when it does not. A line that lost its lot while a
          // leg kept one (or the reverse) is not guessed: it is refused.
          if (document.kind === StockDocumentKind.TRANSFER &&
              (wasOut ? originalBatch !== (line.batchId ?? null) : (line.batchId ? !originalBatch : !!originalBatch))) {
            throw new BadRequestException({
              code: 'STOCK_DOC_REVERSE_LOT_AMBIGUOUS',
              message:
                `لا يمكن عكس المستند ${document.documentNumber} (سطر ${line.lineNumber}): دفعة حركة الصرف الأصلية لا تطابق دفعة السطر. لم يتغير أي رصيد؛ راجع المحاسب أو المدير للتحقق من الدفعة الأصلية قبل أي تصحيح. / ` +
                `Cannot reverse document ${document.documentNumber} (line ${line.lineNumber}): the original issue movement's lot does not match the line's lot. No balance changed; ask the accountant or administrator to verify the original lot before any correction.`,
              errors: { lineNumber: String(line.lineNumber) },
            });
          }
          if (document.kind !== StockDocumentKind.TRANSFER && originalBatch !== (line.batchId ?? null)) {
            throw new BadRequestException({
              code: 'STOCK_DOC_REVERSE_LOT_AMBIGUOUS',
              message:
                `لا يمكن عكس المستند ${document.documentNumber} (سطر ${line.lineNumber}): دفعة الحركة الأصلية لا تطابق دفعة السطر. لم يتغير أي رصيد؛ راجع المحاسب أو المدير للتحقق من الدفعة الأصلية قبل أي تصحيح. / ` +
                `Cannot reverse document ${document.documentNumber} (line ${line.lineNumber}): the original movement's lot does not match the line's lot. No balance changed; ask the accountant or administrator to verify the original lot before any correction.`,
              errors: { lineNumber: String(line.lineNumber) },
            });
          }
          if (!wasOut && target.warehouseId && originalBatch) {
            const [onLotShelf] = await tx.$queryRaw<Array<{ q: Prisma.Decimal }>>(Prisma.sql`
              SELECT COALESCE(SUM(CASE WHEN "direction" = 'IN' THEN "quantity" ELSE -"quantity" END), 0) AS q
                FROM "stock_movements"
               WHERE "companyId" = ${companyId}::uuid AND "warehouseId" = ${target.warehouseId}::uuid
                 AND "itemId" = ${line.itemId}::uuid AND "batchId" = ${originalBatch}::uuid
                 AND ${originalShelf ? Prisma.sql`"storageLocationId" = ${originalShelf}::uuid` : Prisma.sql`"storageLocationId" IS NULL`}
            `);
            const lotOnShelf = new Prisma.Decimal(onLotShelf?.q ?? 0);
            if (lotOnShelf.lessThan(line.quantity.abs())) {
              throw new BadRequestException({
                code: 'STOCK_DOC_REVERSE_LOT_SHELF_SHORT',
                message:
                  `لا يمكن عكس المستند ${document.documentNumber} (سطر ${line.lineNumber}): الدفعة المستلمة تحمل ${lotOnShelf.toFixed(MONEY_SCALE)} فقط في موقع الاستلام من ${line.quantity.abs().toFixed(MONEY_SCALE)} المطلوبة (نُقل الباقي أو صُرف). لم يتغير أي رصيد؛ راجع المحاسب أو المدير قبل أي تصحيح. / ` +
                  `Cannot reverse document ${document.documentNumber} (line ${line.lineNumber}): the received lot holds only ${lotOnShelf.toFixed(MONEY_SCALE)} at the receiving location of the ${line.quantity.abs().toFixed(MONEY_SCALE)} required (the rest was moved or issued). No balance changed; ask the accountant or administrator before any correction.`,
                errors: { lineNumber: String(line.lineNumber) },
              });
            }
          }
          if (!wasOut && target.warehouseId) {
            const [onShelfRow] = await tx.$queryRaw<Array<{ q: Prisma.Decimal }>>(Prisma.sql`
              SELECT COALESCE(SUM(CASE WHEN "direction" = 'IN' THEN "quantity" ELSE -"quantity" END), 0) AS q
                FROM "stock_movements"
               WHERE "companyId" = ${companyId}::uuid AND "warehouseId" = ${target.warehouseId}::uuid
                 AND "itemId" = ${line.itemId}::uuid
                 AND ${originalShelf ? Prisma.sql`"storageLocationId" = ${originalShelf}::uuid` : Prisma.sql`"storageLocationId" IS NULL`}
            `);
            const onShelf = new Prisma.Decimal(onShelfRow?.q ?? 0);
            if (onShelf.lessThan(line.quantity.abs())) {
              throw new BadRequestException({
                code: 'STOCK_DOC_REVERSE_SHELF_SHORT',
                message:
                  `لا يمكن عكس المستند ${document.documentNumber} (سطر ${line.lineNumber}): الموقع الذي استلم البضاعة يحمل ${onShelf.toFixed(MONEY_SCALE)} فقط من ${line.quantity.abs().toFixed(MONEY_SCALE)} المطلوبة (تم نقل الباقي أو صرفه). لم يتغير أي رصيد؛ راجع المحاسب أو المدير للتحقق قبل أي تصحيح. / ` +
                  `Cannot reverse document ${document.documentNumber} (line ${line.lineNumber}): the location that received the goods holds only ${onShelf.toFixed(MONEY_SCALE)} of the ${line.quantity.abs().toFixed(MONEY_SCALE)} required (the rest was moved or issued). No balance changed; ask the accountant or administrator to verify before any correction.`,
                errors: { lineNumber: String(line.lineNumber) },
              });
            }
          }
          // Putting back goods a document took out returns the cost it left at:
          // that is the value that left the shelf, and it mixes back at its own
          // price. Taking goods back OUT is different: the value removed is the
          // value that came in with the document.
          //
          // That original value can only be returned while the shelf still
          // carries it. Once the goods have been issued, or a cheaper receipt
          // has pulled the average down, insisting on the original price drives
          // the shelf's average below every price that was ever paid: 10 units
          // at 10 and 10 at 20 average 15, an issue of 5 leaves 15 units worth
          // 225, and reversing the 200 receipt would leave 5 units worth 25 - an
          // average of 5 for goods that never cost less than 10, and every later
          // issue priced from nothing.
          //
          // The book therefore gives up what the shelf actually carries for
          // these units - its current average times the quantity - and the rest
          // of the original cost is a valuation recovery on the
          // inventory-difference account, the same treatment a purchase return
          // already uses. The stock value stays honest, the difference is
          // visible in the books, and the document says so in its notes.
          let reversalUnitCost = original.unitCost;
          let reversalTotalCost = original.totalCost;
          // Only a receipt's own reversal is capped this way, and only while the
          // shelf still holds the goods. A transfer carries the exact cost it
          // arrived with back to where it came from (its own lot and cost rules
          // govern it), and goods that have been issued away are still refused
          // with the shelf value named - the cap must not turn that refusal into
          // a quiet write-down.
          const shelfReadable =
            !wasOut &&
            Boolean(target.warehouseId) &&
            typeof (this.ledger as unknown as { position?: unknown }).position === 'function';
          if (shelfReadable) {
            // The lock order is the posting order: branch row, then shelf row.
            await this.ledger.position(tx, { companyId, branchId, itemId: line.itemId }, { forUpdate: true });
            const shelf = await this.ledger.position(tx, {
              companyId,
              branchId,
              warehouseId: target.warehouseId,
              itemId: line.itemId,
            }, { forUpdate: true });
            // The cap is for a receipt whose goods are still on the shelf. A
            // transfer has its own exact-cost rules, and goods that have been
            // issued away are refused below rather than written down quietly.
            const mayCap =
              document.kind !== StockDocumentKind.TRANSFER &&
              shelf.quantity.greaterThan(0) &&
              shelf.quantity.greaterThanOrEqualTo(line.quantity.abs());
            if (mayCap) {
              const averageShare = shelf.value
                .mul(line.quantity.abs())
                .div(shelf.quantity)
                .toDecimalPlaces(MONEY_SCALE);
              if (averageShare.lessThan(reversalTotalCost)) {
                const recovered = reversalTotalCost.minus(averageShare);
                valuationRecovery = valuationRecovery.plus(recovered);
                valuedAtAverage.push({
                  lineNumber: line.lineNumber,
                  original: reversalTotalCost,
                  book: averageShare.greaterThan(0) ? averageShare : new Prisma.Decimal(0),
                  recovered,
                });
                reversalTotalCost = averageShare.greaterThan(0) ? averageShare : new Prisma.Decimal(0);
                reversalUnitCost = line.quantity.abs().isZero()
                  ? new Prisma.Decimal(0)
                  : reversalTotalCost.div(line.quantity.abs()).toDecimalPlaces(MONEY_SCALE);
              }
            }
            // The refusal stays for the case the shelf genuinely cannot give the
            // value back at all (it carries no value, or less than the capped
            // figure needs), so nothing is driven below zero.
            if (shelf.value.greaterThan(0) && reversalTotalCost.greaterThan(shelf.value)) {
              throw new BadRequestException({
                code: 'STOCK_DOC_REVERSE_VALUE_SHORT',
                message:
                  `لا يمكن عكس المستند ${document.documentNumber} (سطر ${line.lineNumber}): البضاعة التي أدخلها هذا المستند إلى المخزن لم تبقَ بقيمتها، فقيمة المخزن الآن ${shelf.value.toFixed(MONEY_SCALE)} وهي أقل من ${reversalTotalCost.toFixed(MONEY_SCALE)} اللازمة لإرجاع الحساب كما كان. لم يتغير أي رصيد؛ راجع المحاسب، أو صحّح بالصرف أو التسوية أولاً ثم أعد المحاولة. / ` +
                  `Cannot reverse document ${document.documentNumber} (line ${line.lineNumber}): the goods this document brought in no longer hold their value - the warehouse now carries ${shelf.value.toFixed(MONEY_SCALE)}, less than the ${reversalTotalCost.toFixed(MONEY_SCALE)} the exact reversal needs. No balance changed; ask the accountant, or correct it with an issue or an adjustment first, then reverse.`,
                errors: { lineNumber: String(line.lineNumber) },
              });
            }
          }
          await this.move(tx, {
            companyId,
            branchId,
            itemId: line.itemId,
            date: new Date(),
            direction: wasOut ? StockDirection.IN : StockDirection.OUT,
            quantity: line.quantity.abs(),
            enteredUnit: line.unitName,
            enteredQuantity: line.unitQuantity,
            unitFactor: line.unitFactor,
            baseUnitName: line.unitName ?? 'unit',
            unitCost: reversalUnitCost,
            totalCost: reversalTotalCost,
            referenceType: 'STOCK_DOCUMENT_REVERSAL',
            referenceId: document.id,
            referenceNumber: document.documentNumber,
            userId,
            requireStock: false,
            warehouseId: target.warehouseId,
            costCenterId: original.costCenterId,
            batchId: originalBatch,
            storageLocationId: originalShelf,
            // Undoing an estimated receipt is still an estimate: the reversal
            // gives back the same stand-in figure, so it carries the same mark
            // and the reports keep showing it apart.
            costEstimated: (original as { costEstimated?: boolean }).costEstimated === true,
          });
        }
      }

      if (usedOriginals.size !== originals.length) {
        throw new BadRequestException({ code: 'STOCK_DOCUMENTS_REVERSE_E146', message: 'The original stock movements do not match the document; it cannot be reversed automatically.' });
      }

      // A transfer that moved a lot is undone lot by lot: the receiving lot gives
      // the quantity back at the cost it arrived with, the source lot takes it
      // back at that same cost. A line with no lot that nevertheless produced a
      // transferred lot cannot be matched without guessing, so it is refused.
      if (document.kind === StockDocumentKind.TRANSFER) {
        for (const line of document.lines) {
          if (line.quantity.isZero()) continue;
          const quantity = line.quantity.abs();
          const fail = (code: string, ar: string, en: string) => new BadRequestException({
            code,
            message: `لا يمكن عكس المستند ${document.documentNumber} (سطر ${line.lineNumber}): ${ar} لم يتغير أي رصيد؛ راجع المحاسب أو المدير للتحقق من الدفعة والتكلفة الأصلية قبل أي تصحيح. / Cannot reverse document ${document.documentNumber} (line ${line.lineNumber}): ${en} No balance changed; ask the accountant or administrator to verify the original lot and cost before any correction.`,
            errors: { lineNumber: String(line.lineNumber) },
          });
          if (!line.batchId) {
            const arrived = await tx.itemBatch.count({
              where: { companyId, warehouseId: reversalToWarehouseId ?? undefined, itemId: line.itemId, sourceNumber: document.documentNumber, sourceType: 'BATCH_TRANSFER' },
            });
            if (arrived > 0) {
              throw fail('STOCK_DOC_REVERSE_LOT_AMBIGUOUS', 'هذا السطر لا يحدد دفعة بينما نتج عنه نقل دفعة.', 'this line names no lot, but the transfer moved a lot.');
            }
            continue;
          }
          const source = await tx.itemBatch.findFirst({ where: { id: line.batchId, companyId } });
          const destination = source
            ? await tx.itemBatch.findFirst({
                where: { companyId, warehouseId: reversalToWarehouseId ?? undefined, itemId: line.itemId, batchNumber: source.batchNumber, deletedAt: null },
              })
            : null;
          if (!source || !destination) {
            throw fail('STOCK_DOC_REVERSE_LOT_AMBIGUOUS', 'الدفعة الأصلية أو دفعة الاستلام غير موجودة.', 'the original lot or the receiving lot cannot be found.');
          }
          if (destination.remainingQuantity.lessThan(quantity)) {
            throw fail('STOCK_DOC_REVERSE_LOT_SHORT', `دفعة الاستلام تحمل ${destination.remainingQuantity.toFixed(MONEY_SCALE)} فقط من ${quantity.toFixed(MONEY_SCALE)} المطلوبة.`, `the receiving lot holds only ${destination.remainingQuantity.toFixed(MONEY_SCALE)} of the ${quantity.toFixed(MONEY_SCALE)} required.`);
          }
          // The cost the goods arrived with was recorded on the receipt movement
          // (lotUnitCost) when the transfer was posted. Without it (a legacy
          // document) the original cost cannot be proven and nothing is guessed.
          const [evidence] = await tx.$queryRaw<Array<{ lo: Prisma.Decimal | null; hi: Prisma.Decimal | null; n: bigint; missing: bigint }>>(Prisma.sql`
            SELECT MIN(m."lotUnitCost") AS lo, MAX(m."lotUnitCost") AS hi, COUNT(*)::bigint AS n,
                   COUNT(*) FILTER (WHERE m."lotUnitCost" IS NULL)::bigint AS missing
              FROM "stock_movements" m
             WHERE m."companyId" = ${companyId}::uuid AND m."referenceId" = ${document.id}::uuid
               AND m."referenceType" = 'STOCK_TRANSFER_IN' AND m."itemId" = ${line.itemId}::uuid
               AND m."batchId" = ${destination.id}::uuid
          `);
          // Several lines of one document may land on the same lot at the same
          // source cost; the evidence is usable only when every receipt into
          // that lot recorded one and they all agree.
          if (Number(evidence?.n ?? 0) < 1 || Number(evidence?.missing ?? 0) > 0 || evidence?.lo == null || evidence?.hi == null || !new Prisma.Decimal(evidence.lo).equals(evidence.hi)) {
            throw fail('STOCK_DOC_REVERSE_LOT_COST_UNPROVABLE', 'لا يوجد سجل متسق لتكلفة الدفعة وقت الاستلام (مستند قديم أو دفعة مختلفة).', 'no consistent record of the lot cost at receipt exists (legacy document or a different lot).');
          }
          const arrivalCost = new Prisma.Decimal(evidence.lo);
          await removeFromLotCost(tx, destination.id, quantity, arrivalCost);
          await tx.itemBatch.update({
            where: { id: destination.id },
            data: { remainingQuantity: { decrement: quantity }, receivedQuantity: { decrement: quantity }, updatedBy: userId },
          });
          await tx.$executeRaw(Prisma.sql`
            UPDATE "item_batches" SET "status" = 'CLOSED'
             WHERE "id" = ${destination.id}::uuid AND "remainingQuantity" = 0 AND "status" <> 'WRITTEN_OFF'
          `);
          await addToLotCost(tx, source.id, quantity, arrivalCost);
          await tx.itemBatch.update({
            where: { id: source.id },
            data: { remainingQuantity: { increment: quantity }, updatedBy: userId },
          });
          await tx.$executeRaw(Prisma.sql`
            UPDATE "item_batches" SET "status" = 'OPEN'
             WHERE "id" = ${source.id}::uuid AND "status" = 'CLOSED'
          `);
        }
      }

      // A reversal gives every lot-named line back exactly what the post did to
      // its lot: goods that left (write-off, negative adjustment, count
      // shortfall) return to the lot; goods that arrived (positive adjustment,
      // count surplus) leave it again. The lot cost is untouched by these
      // documents on the way in, so it is untouched on the way back.
      if (document.kind !== StockDocumentKind.TRANSFER) {
        for (const line of document.lines) {
          if (!line.batchId || line.quantity.isZero()) continue;
          const lotQty = line.quantity.abs();
          const [ev] = await tx.$queryRaw<Array<{ lo: Prisma.Decimal | null; hi: Prisma.Decimal | null; n: bigint; missing: bigint }>>(Prisma.sql`
            SELECT MIN(m."lotUnitCost") AS lo, MAX(m."lotUnitCost") AS hi, COUNT(*)::bigint AS n,
                   COUNT(*) FILTER (WHERE m."lotUnitCost" IS NULL)::bigint AS missing
              FROM "stock_movements" m
             WHERE m."companyId" = ${companyId}::uuid AND m."referenceId" = ${document.id}::uuid
               AND m."itemId" = ${line.itemId}::uuid AND m."batchId" = ${line.batchId}::uuid
               AND m."id" = ANY(${originals.map((o) => o.id)}::uuid[])
          `);
          if (Number(ev?.n ?? 0) < 1 || Number(ev?.missing ?? 0) > 0 || ev?.lo == null || ev?.hi == null || !new Prisma.Decimal(ev.lo).equals(ev.hi)) {
            throw new BadRequestException({
              code: 'STOCK_DOC_REVERSE_LOT_COST_UNPROVABLE',
              message:
                `لا يمكن عكس المستند ${document.documentNumber} (سطر ${line.lineNumber}): لا يوجد سجل لتكلفة الدفعة وقت الترحيل (مستند قديم). لم يتغير أي رصيد؛ راجع المحاسب أو المدير للتحقق من الدفعة والتكلفة الأصلية قبل أي تصحيح. / ` +
                `Cannot reverse document ${document.documentNumber} (line ${line.lineNumber}): no record of the lot cost at posting exists (legacy document). No balance changed; ask the accountant or administrator to verify the original lot and cost before any correction.`,
              errors: { lineNumber: String(line.lineNumber) },
            });
          }
          const originalLotCost = new Prisma.Decimal(ev.lo);
          if (line.quantity.lessThan(0) || (document.kind === StockDocumentKind.WRITE_OFF)) {
            await addToLotCost(tx, line.batchId, lotQty, originalLotCost);
            await tx.itemBatch.updateMany({
              where: { id: line.batchId, companyId },
              data: { remainingQuantity: { increment: lotQty } },
            });
            await tx.$executeRaw(Prisma.sql`
              UPDATE "item_batches" SET "status" = 'OPEN'
               WHERE "id" = ${line.batchId}::uuid AND "status" = 'CLOSED'
            `);
          } else {
            const holds = await tx.itemBatch.findFirst({ where: { id: line.batchId, companyId, remainingQuantity: { gte: lotQty }, receivedQuantity: { gte: lotQty } }, select: { id: true } });
            if (holds) await removeFromLotCost(tx, line.batchId, lotQty, originalLotCost);
            const claimed = await tx.itemBatch.updateMany({
              where: { id: line.batchId, companyId, remainingQuantity: { gte: lotQty }, receivedQuantity: { gte: lotQty } },
              data: { remainingQuantity: { decrement: lotQty }, receivedQuantity: { decrement: lotQty } },
            });
            if (claimed.count !== 1) {
              throw new BadRequestException({
                code: 'STOCK_DOC_REVERSE_LOT_SHORT',
                message:
                  `لا يمكن عكس المستند ${document.documentNumber} (سطر ${line.lineNumber}): الدفعة لم تعد تحمل ${lotQty.toFixed(MONEY_SCALE)} التي أضافها المستند (بيعت أو نُقلت). لم يتغير أي رصيد؛ راجع المحاسب أو المدير قبل أي تصحيح. / ` +
                  `Cannot reverse document ${document.documentNumber} (line ${line.lineNumber}): the lot no longer holds the ${lotQty.toFixed(MONEY_SCALE)} this document added (sold or moved). No balance changed; ask the accountant or administrator before any correction.`,
                errors: { lineNumber: String(line.lineNumber) },
              });
            }
            await tx.$executeRaw(Prisma.sql`
              UPDATE "item_batches" SET "status" = 'CLOSED'
               WHERE "id" = ${line.batchId}::uuid AND "remainingQuantity" = 0 AND "status" <> 'WRITTEN_OFF'
            `);
          }
        }
      }

      if (document.journalEntryId) {
        await this.posting.reverse(
          tx,
          companyId,
          userId,
          document.journalEntryId,
          `Reversal of stock document ${document.documentNumber}`,
        );
      }

      // The original entry gave back the original cost. The stock book gave back
      // only what the shelf carried for those units. The difference is the value
      // the reversal could not return to the goods, and it is posted here on the
      // inventory-difference account rather than left as a gap between the stock
      // figure and the ledger.
      if (valuationRecovery.greaterThan(0)) {
        const recoveryAccounts = await this.accounts.resolve(tx, companyId, [
          'inventory',
          'inventoryDifference',
        ]);
        await this.posting.post(tx, {
          companyId,
          branchId: document.branchId,
          userId,
          entryDate: document.documentDate,
          description: `Reversal valuation recovery ${document.documentNumber}`,
          // Its own source type: the document's own entry already holds
          // (STOCK_DOCUMENT, document.id), and one document may only post one
          // entry of a kind. This is the second, separate entry the reversal
          // needs to keep the goods' value and the ledger in step.
          sourceType: 'REVERSAL_VALUATION',
          sourceId: document.id,
          sourceNumber: document.documentNumber,
          lines: [
            {
              accountId: recoveryAccounts.inventory,
              debit: valuationRecovery,
              description: 'Reversal valued at the shelf average: value the shelf still carries',
            },
            {
              accountId: recoveryAccounts.inventoryDifference,
              credit: valuationRecovery,
              description: 'Reversal valuation recovery: original cost above the shelf average',
            },
          ],
        });
        const linesText = valuedAtAverage
          .map(
            (entry) =>
              `سطر ${entry.lineNumber}: ${entry.original.toFixed(MONEY_SCALE)} ← ${entry.book.toFixed(MONEY_SCALE)}`,
          )
          .join('، ');
        const note =
          `عُكس هذا المستند بتكلفة متوسط الرف الحالي لا بالتكلفة الأصلية، لأن البضاعة لم تبقَ بقيمتها الأصلية: ${linesText}. ` +
          `الفرق ${valuationRecovery.toFixed(MONEY_SCALE)} سُجّل على حساب فروق تقييم المخزون ولم يُخفَ في قيمة المخزون. / ` +
          `Reversed at the shelf's current average rather than the original cost, because the goods no longer hold their original value: ${linesText}. ` +
          `The difference of ${valuationRecovery.toFixed(MONEY_SCALE)} is posted to inventory differences, not absorbed into the stock value.`;
        await tx.stockDocument.update({
          where: { id },
          data: { notes: document.notes ? `${document.notes}\n${note}` : note },
        });
      }
      await this.auditInTx(tx, {
        companyId, userId, action: 'REVERSE', entity: 'stock_documents', entityId: id,
        // A reversal with no content cannot be told apart from any other
        // reversal of any other document. The entry names what was undone.
        before: {
          documentNumber: document.documentNumber,
          kind: document.kind,
          lines: document.lines.map((line) => ({
            itemId: line.itemId,
            quantity: line.quantity.toFixed(MONEY_SCALE),
            storageLocationId: (line as { storageLocationId?: string | null }).storageLocationId ?? null,
          })),
        },
        after: {
          documentNumber: document.documentNumber,
          status: 'REVERSED',
          ...(valuationRecovery.greaterThan(0)
            ? {
                valuedAtShelfAverage: valuedAtAverage.map((entry) => ({
                  lineNumber: entry.lineNumber,
                  originalCost: entry.original.toFixed(MONEY_SCALE),
                  bookCost: entry.book.toFixed(MONEY_SCALE),
                })),
                valuationRecovery: valuationRecovery.toFixed(MONEY_SCALE),
              }
            : {}),
        },
      }, );
    }, { maxWait: 10000, timeout: 30000 });

    return this.findOne(companyId, id, mayReadCost, voucherBranchId);
  }

  // ------------------------------------------------------------------ helpers

  /// The branch balance, locked for the rest of the transaction.
  /// The cost a receipt out of a transit warehouse carries: the cost the goods
  /// were sent at, or null when the source is not a transit warehouse (or the
  /// line has no cost) and the source shelf's own average applies.
  /// What goods received OUT of the transit warehouse are valued at.
  ///
  /// A cost stated on the line wins. Without one, the cost they were sent at is
  /// read from the lot that sat in transit - the dispatch cost - because the
  /// transit warehouse's own average is a blend of every transfer passing
  /// through it. A receipt from an ordinary warehouse returns null and keeps
  /// the source shelf's average, which is what a single-warehouse transfer uses.
  static receiptCostOutOfTransit(input: {
    sourceIsTransit: boolean;
    lineCost: Prisma.Decimal;
    transitLotCost: Prisma.Decimal | null;
  }): Prisma.Decimal | null {
    if (!input.sourceIsTransit) return null;
    if (input.lineCost.greaterThan(0)) return input.lineCost.toDecimalPlaces(MONEY_SCALE);
    // A zero-cost lot is not evidence the goods are worth nothing: fall
    // through to the transit shelf average as before.
    return input.transitLotCost && input.transitLotCost.greaterThan(0)
      ? input.transitLotCost.toDecimalPlaces(MONEY_SCALE)
      : null;
  }

  /// A count compares what was counted with the book figure of ONE warehouse.
  /// A branch with two or more warehouses must say which one: defaulting to the
  /// branch's default warehouse would read every item counted elsewhere as a
  /// surplus.
  private async assertCountNamesWarehouse(tx: Prisma.TransactionClient, companyId: string, branchId: string): Promise<void> {
    if (typeof (tx as unknown as { warehouse?: { count?: unknown } }).warehouse?.count !== 'function') return;
    const piles = await tx.warehouse.count({ where: { companyId, branchId, deletedAt: null, isActive: true, isTransit: false } });
    if (piles > 1) {
      throw new BadRequestException({ code: 'STOCKDOC_COUNT_WAREHOUSE_REQUIRED', message: 'This branch has more than one warehouse; a stock count must name the warehouse that was counted.' });
    }
  }

  private async balance(
    tx: Prisma.TransactionClient,
    companyId: string,
    branchId: string,
    itemId: string,
  ) {
    const rows = await tx.$queryRaw<
      Array<{ quantity: Prisma.Decimal; value: Prisma.Decimal }>
    >(Prisma.sql`
      SELECT "quantity", "value"
        FROM "stock_balances"
       WHERE "companyId" = ${companyId}::uuid
         AND "branchId" = ${branchId}::uuid
         AND "itemId" = ${itemId}::uuid
       FOR UPDATE
    `);
    return rows[0] ?? null;
  }

  /// Takes the same goods out of the source lots and puts them into the
  /// destination's, soonest expiry first.
  ///
  /// Only what the lots actually hold is moved: a partial transfer moves the
  /// requested quantity out of the source lot and the remainder stays on the
  /// source shelf. Nothing is invented, and no lot appears at the destination
  /// with more than left the source.
  private async moveLots(
    tx: Prisma.TransactionClient,
    input: {
      companyId: string;
      userId: string;
      itemId: string;
      fromWarehouseId: string | null;
      toWarehouseId: string | null;
      toBranchId: string;
      quantity: Prisma.Decimal;
      batchId: string | null;
      date: Date;
      referenceNumber: string;
      destinationLots?: Array<{ batchId: string; quantity: Prisma.Decimal; unitCost: Prisma.Decimal }>;
    },
  ): Promise<Prisma.Decimal> {
    if (!input.fromWarehouseId || !input.toWarehouseId) return new Prisma.Decimal(0);

    const lots = await tx.itemBatch.findMany({
      where: {
        companyId: input.companyId,
        warehouseId: input.fromWarehouseId,
        itemId: input.itemId,
        deletedAt: null,
        remainingQuantity: { gt: 0 },
        ...(input.batchId ? { id: input.batchId } : {}),
      },
      orderBy: { expiryDate: 'asc' },
    });
    if (lots.length === 0) return new Prisma.Decimal(0);

    // Expiry does not stop a transfer: the goods are already the company's and
    // are not being sold. It only decides the order they are taken in.
    const selection = selectLotsFefo(
      lots.map((lot) => ({
        batchId: lot.id,
        batchNumber: lot.batchNumber,
        expiryDate: lot.expiryDate,
        productionDate: lot.productionDate,
        unitCost: lot.unitCost,
        remainingQuantity: lot.remainingQuantity,
        status: lot.status,
      })),
      input.quantity,
      { today: input.date, allowExpired: true },
    );

    let moved = new Prisma.Decimal(0);
    for (const allocation of selection.allocations) {
      const source = lots.find((lot) => lot.id === allocation.batchId);
      if (!source) continue;
      // Only the requested quantity leaves the source lot; the remainder
      // stays. The conditional update also serialises concurrent transfers.
      const claimed = await tx.itemBatch.updateMany({
        where: { id: source.id, remainingQuantity: { gte: allocation.quantity } },
        data: {
          remainingQuantity: { decrement: allocation.quantity },
          updatedBy: input.userId,
        },
      });
      if (claimed.count !== 1) {
        throw new ConflictException({ code: 'STOCK_DOCUMENTS_MOVE_LOTS_E147', message: 'تم تعديل الدفعة أثناء التحويل. أعد المحاولة. / The lot changed while the transfer was posted; try again.' });
      }
      await tx.$executeRaw(Prisma.sql`
        UPDATE "item_batches"
           SET "status" = 'CLOSED'
         WHERE "id" = ${source.id}::uuid
           AND "remainingQuantity" = 0
           AND "status" <> 'WRITTEN_OFF'
      `);

      // The goods keep whatever hold the source lot was under. Creating the
      // destination pair as OPEN would put quarantined or expired stock on the
      // other shelf as sellable - a transfer would launder the hold. CLOSED is
      // the one state that cannot travel, because a closed lot is empty.
      const sourceHold = source.status === 'CLOSED' ? 'OPEN' : source.status;
      // The lot is its number AND its dates: two lots sharing a number with
      // different expiries are different goods (one spoils first, FEFO must
      // tell them apart), so a number-only match must not merge them.
      const destination = await tx.itemBatch.findFirst({
        where: {
          companyId: input.companyId,
          warehouseId: input.toWarehouseId,
          itemId: input.itemId,
          batchNumber: source.batchNumber,
          expiryDate: source.expiryDate,
          deletedAt: null,
        },
      });
      if (destination) {
        input.destinationLots?.push({ batchId: destination.id, quantity: allocation.quantity, unitCost: source.unitCost });
        await tx.itemBatch.updateMany({ where: { id: destination.id, status: 'CLOSED' }, data: { status: 'OPEN' } }); // goods arriving reopen an emptied lot
        await tx.itemBatch.update({
          where: { id: destination.id },
          data: {
            receivedQuantity: { increment: allocation.quantity },
            remainingQuantity: { increment: allocation.quantity },
            // What stays and what arrives are valued together: the lot's
            // average moves to the weighted cost by remaining quantity.
            unitCost: destination.remainingQuantity
              .mul(destination.unitCost)
              .plus(allocation.quantity.mul(source.unitCost))
              .div(destination.remainingQuantity.plus(allocation.quantity))
              .toDecimalPlaces(4),
            // Merging held goods into a lot sitting OPEN would release them.
            ...(sourceHold !== 'OPEN' && destination.status === 'OPEN'
              ? { status: sourceHold }
              : {}),
            updatedBy: input.userId,
          },
        });
      } else {
        // The lot key is (warehouse, item, number): a same-number lot with a
        // different expiry cannot sit beside the arriving one, and merging
        // would move these goods onto the other lot's date. Refuse and say
        // why instead of dying on the unique index.
        const numberClash = await tx.itemBatch.findFirst({
          where: {
            companyId: input.companyId,
            warehouseId: input.toWarehouseId,
            itemId: input.itemId,
            batchNumber: source.batchNumber,
            deletedAt: null,
          },
          select: { id: true },
        });
        if (numberClash) {
          throw new ConflictException({
            code: 'LOT_NUMBER_EXPIRY_CONFLICT',
            message:
              `المخزن المستلم به دفعة بنفس الرقم ${source.batchNumber} بتاريخ صلاحية مختلف؛ راجع الدفعتين وطابق البيانات أو استخدم رقم دفعة جديدًا. / ` +
              'The receiving warehouse already holds a lot with this number but a different expiry. Review the two lots and align their details, or receive under a new lot number.',
          });
        }
        const createdLot = await tx.itemBatch.create({
          data: {
            companyId: input.companyId,
            branchId: input.toBranchId,
            warehouseId: input.toWarehouseId,
            itemId: input.itemId,
            batchNumber: source.batchNumber,
            productionDate: source.productionDate,
            expiryDate: source.expiryDate,
            receivedQuantity: allocation.quantity,
            remainingQuantity: allocation.quantity,
            unitCost: source.unitCost,
            status: sourceHold,
            sourceType: 'BATCH_TRANSFER',
            sourceNumber: input.referenceNumber,
            createdBy: input.userId,
          },
        });
        input.destinationLots?.push({ batchId: createdLot.id, quantity: allocation.quantity, unitCost: source.unitCost });
      }
      moved = moved.plus(allocation.quantity);
    }
    return moved;
  }

  /// The catalogue price of an item, or zero when none is recorded.
  ///
  /// A line-entry suggestion, never a valuation - except on a manual
  /// adjustment over a zero balance, where the books know nothing at all and
  /// the movement is marked as estimated so the figure is never mistaken for
  /// a real one.
  private async cataloguePrice(
    tx: Prisma.TransactionClient,
    companyId: string,
    itemId: string,
  ): Promise<Prisma.Decimal> {
    const item = await tx.item.findFirst({
      where: { id: itemId, companyId },
      select: { purchasePrice: true },
    });
    const price = item?.purchasePrice ?? null;
    return price ? new Prisma.Decimal(price).toDecimalPlaces(MONEY_SCALE) : new Prisma.Decimal(0);
  }

  /// The cost to value goods that arrive with no price of their own.
  ///
  /// Read from the books only: this pile's own average when it holds stock,
  /// then the last cost the item was actually received at, then the branch
  /// average. The catalogue purchase price is deliberately not consulted - it is
  /// a line-entry suggestion, never a valuation - and zero is returned only when
  /// nothing in the books knows the item at all.
  private async knownUnitCost(
    tx: Prisma.TransactionClient,
    companyId: string,
    branchId: string,
    warehouseId: string | null,
    itemId: string,
    branchAverage: Prisma.Decimal,
  ): Promise<Prisma.Decimal> {
    const ledger = this.ledger as unknown as Partial<StockLedgerService> | undefined;
    if (warehouseId && typeof ledger?.position === 'function') {
      const pile = await ledger.position(tx, { companyId, branchId, warehouseId, itemId });
      if (pile.quantity.greaterThan(0)) return pile.unitCost.toDecimalPlaces(MONEY_SCALE);
    }
    const history = (tx as unknown as {
      itemCostHistory?: { findFirst?: unknown };
    }).itemCostHistory;
    if (history && typeof history.findFirst === 'function') {
      const findFirst = history.findFirst as (args: unknown) => Promise<{ unitCostAfter: Prisma.Decimal } | null>;
      const last = await findFirst({
        where: { companyId, itemId, ...(warehouseId ? { warehouseId } : {}) },
        orderBy: { occurredAt: 'desc' },
        select: { unitCostAfter: true },
      });
      if (last && last.unitCostAfter.greaterThan(0)) {
        return last.unitCostAfter.toDecimalPlaces(MONEY_SCALE);
      }
      if (warehouseId) {
        const anywhere = await findFirst({
          where: { companyId, itemId },
          orderBy: { occurredAt: 'desc' },
          select: { unitCostAfter: true },
        });
        if (anywhere && anywhere.unitCostAfter.greaterThan(0)) {
          return anywhere.unitCostAfter.toDecimalPlaces(MONEY_SCALE);
        }
      }
    }
    return branchAverage;
  }

  private async move(
    tx: Prisma.TransactionClient,
    input: {
      companyId: string;
      branchId: string;
      itemId: string;
      date: Date;
      direction: StockDirection;
      quantity: Prisma.Decimal;
      unitCost: Prisma.Decimal;
      totalCost: Prisma.Decimal;
      referenceType: string;
      referenceId: string;
      referenceNumber: string;
      userId: string;
      requireStock: boolean;
      warehouseId?: string | null;
      costCenterId?: string | null;
      enteredUnit?: string | null;
      enteredQuantity?: Prisma.Decimal | null;
      unitFactor?: Prisma.Decimal | null;
      baseUnitName?: string | null;
      batchId?: string | null;
      storageLocationId?: string | null;
      /** The document line this movement belongs to: the durable key reversal uses. */
      sourceLineId?: string | null;
      /** True when the unit cost is an estimate (a catalogue price standing in for a cost the books do not know). */
      costEstimated?: boolean;
      /** Set by move() itself for the slices of a write-off it has already split across shelves. */
      shelvesSplit?: boolean;
    },
  ) {
    const balance = await this.balance(tx, input.companyId, input.branchId, input.itemId);
    const onHand = balance?.quantity ?? new Prisma.Decimal(0);

    // The database deliberately enforces nonnegative stock balances.
    // Even paths that do not request an extra business-level check must not
    // attempt an OUT upsert that inserts a negative row.
    if (
      input.direction === StockDirection.OUT &&
      onHand.lessThan(input.quantity)
    ) {
      throw new BadRequestException({ code: 'STOCKDOC_SHORT_STOCK', message: `Not enough stock: ${onHand.toFixed(MONEY_SCALE)} on hand, ` +
          `${input.quantity.toFixed(MONEY_SCALE)} requested in ${input.referenceNumber}.` });
    }

    // A write-off names no shelf (the screen has no shelf picker). Stock that
    // sits on shelves is taken from them, largest balance first, so the shelf
    // books keep matching the goods instead of the posting being refused.
    if (
      input.referenceType === 'STOCK_WRITE_OFF' && input.direction === StockDirection.OUT &&
      input.warehouseId && !input.storageLocationId && !input.shelvesSplit
    ) {
      const shelves = await tx.$queryRaw<Array<{ id: string; quantity: Prisma.Decimal }>>(Prisma.sql`
        SELECT m."storageLocationId" AS "id",
               SUM(CASE WHEN m."direction" = 'IN' THEN m."quantity" ELSE -m."quantity" END) AS "quantity"
          FROM "stock_movements" m
         WHERE m."companyId" = ${input.companyId}::uuid
           AND m."warehouseId" = ${input.warehouseId}::uuid
           AND m."itemId" = ${input.itemId}::uuid
           AND m."storageLocationId" IS NOT NULL
           ${input.batchId ? Prisma.sql`AND m."batchId" = ${input.batchId}::uuid` : Prisma.empty}
         GROUP BY m."storageLocationId"
        HAVING SUM(CASE WHEN m."direction" = 'IN' THEN m."quantity" ELSE -m."quantity" END) > 0
         ORDER BY 2 DESC, 1
      `);
      if (shelves.length > 0) {
        let left = input.quantity;
        let costLeft = input.totalCost;
        for (const shelf of shelves) {
          if (left.lessThanOrEqualTo(0)) break;
          const take = Prisma.Decimal.min(left, new Prisma.Decimal(shelf.quantity));
          const last = take.equals(left);
          const cost = last ? costLeft : input.totalCost.mul(take).div(input.quantity).toDecimalPlaces(4);
          await this.move(tx, { ...input, quantity: take, totalCost: cost, storageLocationId: shelf.id, shelvesSplit: true,
            enteredUnit: null, enteredQuantity: null, unitFactor: null });
          left = left.minus(take);
          costLeft = costLeft.minus(cost);
        }
        if (left.greaterThan(0)) {
          await this.move(tx, { ...input, quantity: left, totalCost: costLeft, shelvesSplit: true,
            enteredUnit: null, enteredQuantity: null, unitFactor: null });
        }
        return;
      }
    }

    await this.assertSourceLocation(tx, input);

    await tx.stockMovement.create({
      data: {
        companyId: input.companyId,
        branchId: input.branchId,
        warehouseId: input.warehouseId ?? null,
        costCenterId: input.costCenterId ?? null,
        itemId: input.itemId,
        movementDate: input.date,
        direction: input.direction,
        quantity: input.quantity,
        ...movementUnitSnapshot({
          enteredUnit: input.enteredUnit,
          enteredQuantity: input.enteredQuantity,
          unitFactor: input.unitFactor,
          baseUnitName: input.baseUnitName ?? 'unit',
          baseQuantity: input.quantity,
        }),
        unitCost: input.unitCost,
        totalCost: input.totalCost,
        costEstimated: input.costEstimated ?? false,
        batchId: input.batchId ?? null,
        storageLocationId: input.storageLocationId ?? null,
        ...(input.sourceLineId ? { sourceLineId: input.sourceLineId } : {}),
        referenceType: input.referenceType,
        referenceId: input.referenceId,
        referenceNumber: input.referenceNumber,
        createdBy: input.userId,
      },
    });

    // Both books in one place: the shelf the document names, and the branch
    // roll-up the reports read. When the ledger is not wired (a narrow
    // harness, or a caller that already moved the balances) the movement row
    // that was just written stays the single source of truth.
    const ledger = this.ledger as unknown as Partial<StockLedgerService> | undefined;
    if (typeof ledger?.post === 'function') {
      await ledger.post(
        tx,
        {
          companyId: input.companyId,
          branchId: input.branchId,
          warehouseId: input.warehouseId ?? null,
          itemId: input.itemId,
          quantity: input.direction === StockDirection.IN ? input.quantity : input.quantity.negated(),
          value: input.direction === StockDirection.IN ? input.totalCost : input.totalCost.negated(),
        },
        // The guard above already refused an OUT beyond what is held; a reversal
        // path may still need to undo a movement whose shelf has been emptied.
        { allowNegative: !input.requireStock },
      );
    }
  }

  /// Corrects only the shelves of a draft document: the source shelf and, on
  /// a transfer, the receiving shelf. Quantities, units, lots, numbers and
  /// permissions are untouched. A key left out keeps its stored value; null
  /// clears it. Refused once the document is reviewed or approved, because the
  /// approval was given for the document as it was.
  async updateDraftLocations(
    companyId: string,
    userId: string,
    id: string,
    body: {
      expectedVersion?: unknown;
      lines?: Array<{
        lineNumber?: number;
        storageLocationId?: string | null;
        toStorageLocationId?: string | null;
        batchId?: string | null;
        splits?: Array<{ batchId?: string | null; quantity?: unknown; storageLocationId?: string | null; toStorageLocationId?: string | null }>;
      }>;
    },
    mayReadCost = true,
  ) {
    const bad = (code: string, ar: string, en: string, extra: Record<string, string> = {}) =>
      new BadRequestException({ code, message: `${ar} / ${en}`, errors: extra });
    if (!Number.isSafeInteger(body?.expectedVersion)) {
      throw bad('STOCK_DOC_VERSION_REQUIRED', 'أرسل رقم نسخة المستند الذي فتحته. بياناتك محفوظة.', 'Send the version of the document you opened. Your data is kept.');
    }
    if (!Array.isArray(body.lines) || body.lines.length === 0) {
      throw bad('STOCK_DOC_LOCATIONS_EMPTY', 'لم تُرسل أي أسطر لتصحيح مواقعها.', 'No lines were sent to correct.');
    }
    await this.prisma.$transaction(async (tx) => {
      const document = await tx.stockDocument.findFirst({
        where: { id, companyId, deletedAt: null },
        include: { lines: { orderBy: { lineNumber: 'asc' } } },
      });
      if (!document) throw new NotFoundException({ code: 'STOCK_DOCUMENT_NOT_FOUND', message: 'Stock document not found' });
      if (document.status !== InvoiceStatus.DRAFT) {
        throw bad('STOCK_DOC_NOT_DRAFT', 'لا يمكن تعديل مواقع مستند تم ترحيله. استخدم العكس ثم أنشئ مستندًا جديدًا.', 'The locations of a posted document cannot be edited. Reverse it and create a new one.');
      }
      if (document.approvedAt || document.reviewedAt) {
        throw bad('STOCK_DOC_APPROVED', 'المستند تمت مراجعته أو اعتماده، فلا تُعدَّل مواقعه دون إعادة المراجعة. أعد المستند للمسودة أو أنشئ بدلًا منه.', 'This document was reviewed or approved, so its locations cannot change without a new review. Send it back to draft or create a replacement.');
      }
      const isTransfer = document.kind === StockDocumentKind.TRANSFER;
      const claimed = await tx.stockDocument.updateMany({
        where: { id, companyId, status: InvoiceStatus.DRAFT, editVersion: body.expectedVersion as number },
        data: { editVersion: { increment: 1 } },
      });
      if (claimed.count !== 1) {
        throw new ConflictException({
          code: 'STOCK_DOC_VERSION_CHANGED',
          message: 'تغير المستند بعد أن فتحته. أعد تحميله ثم أعد التصحيح؛ لم يُحفظ شيء. / The document changed after you opened it. Reload it and correct again; nothing was saved.',
        });
      }
      const locationModel = (tx as { storageLocation?: typeof this.prisma.storageLocation }).storageLocation ?? this.prisma.storageLocation;
      const sourceWarehouse = isTransfer ? document.fromWarehouseId : document.toWarehouseId;
      const seen = new Set<number>();
      // One allocator for the whole request: every split in this PUT draws its
      // new line numbers from here, so two split rows can never collide.
      let nextFreeLine = Math.max(0, ...document.lines.map((l) => l.lineNumber)) + 1;
      for (const change of body.lines!) {
        const line = document.lines.find((l) => l.lineNumber === Number(change.lineNumber));
        if (!line || seen.has(line.lineNumber)) {
          throw bad('STOCK_DOC_LINE_UNKNOWN', `السطر ${String(change.lineNumber)} غير موجود في المستند أو مكرر.`, `Line ${String(change.lineNumber)} is not in this document or is repeated.`, { lineNumber: String(change.lineNumber).slice(0, 12) });
        }
        seen.add(line.lineNumber);
        const data: Record<string, unknown> = {};
        const lineErr = (code: string, ar: string, en: string) =>
          bad(code, `السطر ${line.lineNumber}: ${ar} لم يُحفظ شيء وبياناتك كما أدخلتها.`, `Line ${line.lineNumber}: ${en} Nothing was saved; your input is as you entered it.`, { lineNumber: String(line.lineNumber) });
        const checkLot = async (batchId: string, need: Prisma.Decimal) => {
          if (!isTransfer) {
            throw lineErr('STOCK_DOC_LOT_TRANSFER_ONLY', 'اختيار الدفعة وتقسيم الكمية متاحان لمستند التحويل فقط.', 'Choosing a lot and splitting the quantity are available on a transfer only.');
          }
          const lot = await tx.itemBatch.findFirst({
            where: { id: String(batchId), companyId, itemId: line.itemId, warehouseId: document.fromWarehouseId ?? undefined, deletedAt: null },
            select: { id: true, batchNumber: true, remainingQuantity: true, status: true },
          });
          if (!lot) {
            throw lineErr('STOCK_DOC_LOT_INVALID', 'الدفعة ليست دفعة هذا الصنف في المخزن المحوَّل منه أو محذوفة. اختر دفعة من قائمة دفعات الصنف في ذلك المخزن.', 'the lot is not a lot of this item in the source warehouse, or was deleted. Pick a lot from this item\'s lots in that warehouse.');
          }
          if (lot.status === 'WRITTEN_OFF') {
            throw lineErr('STOCK_DOC_LOT_INVALID', `الدفعة ${lot.batchNumber} مشطوبة ولا يمكن تحويلها. اختر دفعة أخرى.`, `lot ${lot.batchNumber} is written off and cannot be transferred. Pick another lot.`);
          }
          if (lot.remainingQuantity.lessThan(need)) {
            throw lineErr('STOCK_DOC_LOT_SHORT', `الدفعة ${lot.batchNumber} تحمل ${lot.remainingQuantity.toFixed(MONEY_SCALE)} فقط والمطلوب ${need.toFixed(MONEY_SCALE)}. خفّض الكمية أو وزّعها على دفعة أخرى.`, `lot ${lot.batchNumber} holds only ${lot.remainingQuantity.toFixed(MONEY_SCALE)} but ${need.toFixed(MONEY_SCALE)} is needed. Lower the quantity or put the rest on another lot.`);
          }
        };
        const checkShelf = async (id: string | null | undefined, which: 'from' | 'to') => {
          if (!id) return null;
          const warehouseId = which === 'from' ? document.fromWarehouseId : document.toWarehouseId;
          const found = await locationModel.findFirst({
            where: { id: String(id), companyId, warehouseId: warehouseId ?? undefined, deletedAt: null, ...(which === 'to' ? { isActive: true } : {}) },
            select: { id: true },
          });
          if (!found) {
            throw lineErr(which === 'from' ? 'STOCK_DOC_LOCATION_INVALID' : 'STOCK_DOC_TARGET_LOCATION_INVALID', which === 'from' ? 'موقع المصدر ليس في المخزن المحوَّل منه. اختر موقعًا من نفس المخزن.' : 'موقع الاستلام يجب أن يكون نشطًا في المخزن المحوَّل إليه.', which === 'from' ? 'the source location is not in the source warehouse or was deleted. Pick a location of that warehouse.' : 'the receiving location must be an active location of the receiving warehouse.');
          }
          return found.id;
        };
        if (change.splits !== undefined) {
          if (!isTransfer) {
            throw lineErr('STOCK_DOC_LOT_TRANSFER_ONLY', 'تقسيم الكمية متاح لمستند التحويل فقط.', 'Splitting the quantity is available on a transfer only.');
          }
          const parts = change.splits;
          if (!Array.isArray(parts) || parts.length < 2 || parts.length > 20) {
            throw lineErr('STOCK_DOC_SPLIT_INVALID', 'أرسل من 2 إلى 20 جزءًا للتقسيم، لكل جزء دفعة وكمية.', 'send 2 to 20 parts to split, each with a lot and a quantity.');
          }
          // Part quantities are in the line's ENTERED unit when it has one
          // (unitName/unitQuantity/unitFactor), otherwise in base units. The
          // base quantity of each part is the entered quantity times the
          // frozen unit factor; the last part takes the exact remainder.
          const entered = line.unitFactor != null && line.unitQuantity != null;
          const enteredQty = parts.map((part) => this.decimal(part?.quantity, `splits.quantity (line ${line.lineNumber})`));
          if (enteredQty.some((q) => q.lessThanOrEqualTo(0))) {
            throw lineErr('STOCK_DOC_SPLIT_INVALID', 'كل جزء يجب أن تكون كميته أكبر من صفر.', 'every part needs a quantity above zero.');
          }
          const totalEntered = enteredQty.reduce((sum, q) => sum.plus(q), new Prisma.Decimal(0));
          const expectedTotal = entered ? (line.unitQuantity as Prisma.Decimal) : line.quantity;
          if (!totalEntered.equals(expectedTotal)) {
            throw lineErr('STOCK_DOC_SPLIT_TOTAL', `مجموع الأجزاء ${totalEntered.toFixed(MONEY_SCALE)} لا يساوي كمية السطر ${expectedTotal.toFixed(MONEY_SCALE)}${entered ? ` ${line.unitName ?? ''}` : ''}. عدّل الكميات حتى يتساوى المجموع.`, `the parts add up to ${totalEntered.toFixed(MONEY_SCALE)} but the line quantity is ${expectedTotal.toFixed(MONEY_SCALE)}${entered ? ` ${line.unitName ?? ''}` : ''}. Change the quantities so they add up exactly.`);
          }
          const quantities: Prisma.Decimal[] = [];
          let baseUsed = new Prisma.Decimal(0);
          for (let i = 0; i < enteredQty.length; i += 1) {
            const base = i === enteredQty.length - 1
              ? line.quantity.minus(baseUsed)
              : (entered ? enteredQty[i].mul(line.unitFactor as Prisma.Decimal).toDecimalPlaces(MONEY_SCALE) : enteredQty[i]);
            if (base.lessThanOrEqualTo(0)) {
              throw lineErr('STOCK_DOC_SPLIT_INVALID', 'كمية أحد الأجزاء بعد التحويل للوحدة الأساسية صفر أو سالبة. غيّر التوزيع.', 'a part rounds to zero or less in base units. Change the distribution.');
            }
            quantities.push(base);
            baseUsed = baseUsed.plus(base);
          }
          const perLot = new Map<string, Prisma.Decimal>();
          for (let i = 0; i < parts.length; i += 1) {
            if (!parts[i]?.batchId) {
              throw lineErr('STOCK_DOC_SPLIT_INVALID', `الجزء ${i + 1} بلا دفعة. اختر دفعة لكل جزء.`, `part ${i + 1} has no lot. Pick a lot for every part.`);
            }
            const key = String(parts[i].batchId);
            perLot.set(key, (perLot.get(key) ?? new Prisma.Decimal(0)).plus(quantities[i]));
          }
          for (const [lotId, need] of perLot) await checkLot(lotId, need);
          let unitUsed = new Prisma.Decimal(0);
          let costUsed = new Prisma.Decimal(0);
          const created: number[] = [];
          for (let i = 0; i < parts.length; i += 1) {
            const last = i === parts.length - 1;
            const q = quantities[i];
            const unitQuantity = entered ? enteredQty[i] : null;
            const totalCost = last ? line.totalCost.minus(costUsed) : q.mul(line.unitCost).toDecimalPlaces(MONEY_SCALE);
            if (unitQuantity) unitUsed = unitUsed.plus(unitQuantity);
            costUsed = costUsed.plus(totalCost);
            const fields = {
              quantity: q,
              unitQuantity,
              totalCost,
              batchId: String(parts[i].batchId),
              storageLocationId: parts[i].storageLocationId === undefined ? line.storageLocationId : await checkShelf(parts[i].storageLocationId, 'from'),
              toStorageLocationId: parts[i].toStorageLocationId === undefined ? (line as { toStorageLocationId?: string | null }).toStorageLocationId ?? null : await checkShelf(parts[i].toStorageLocationId, 'to'),
            };
            if (i === 0) {
              await tx.stockDocumentLine.update({ where: { id: line.id }, data: fields as never });
            } else {
              await tx.stockDocumentLine.create({
                data: {
                  ...fields,
                  documentId: id,
                  itemId: line.itemId,
                  unitCost: line.unitCost,
                  notes: line.notes,
                  unitName: line.unitName,
                  unitFactor: line.unitFactor,
                  lineNumber: nextFreeLine,
                } as never,
              });
              created.push(nextFreeLine);
              nextFreeLine += 1;
            }
          }
          continue;
        }
        if (change.batchId !== undefined) {
          if (change.batchId === null) data.batchId = null;
          else {
            await checkLot(String(change.batchId), line.quantity);
            data.batchId = String(change.batchId);
          }
        }
        if (change.storageLocationId !== undefined) {
          if (change.storageLocationId === null) data.storageLocationId = null;
          else {
            const found = await locationModel.findFirst({
              where: { id: String(change.storageLocationId), companyId, warehouseId: sourceWarehouse ?? undefined, deletedAt: null, ...(isTransfer || document.kind === StockDocumentKind.WRITE_OFF || ((document.kind === StockDocumentKind.ADJUSTMENT || document.kind === StockDocumentKind.COUNT) && line.quantity.lessThan(0)) ? {} : { isActive: true }) },
              select: { id: true },
            });
            if (!found) {
              throw bad('STOCK_DOC_LOCATION_INVALID', `السطر ${line.lineNumber}: الموقع ليس في ${isTransfer ? 'المخزن المحوَّل منه' : 'مخزن المستند'}. اختر موقعًا من نفس المخزن.`, `Line ${line.lineNumber}: the location is not in the ${isTransfer ? 'source warehouse' : 'document warehouse'}, was deleted, or is switched off for receiving goods. Pick an active location of that warehouse.`, { lineNumber: String(line.lineNumber) });
            }
            data.storageLocationId = found.id;
          }
        }
        if (change.toStorageLocationId !== undefined) {
          if (change.toStorageLocationId === null) data.toStorageLocationId = null;
          else {
            const found = isTransfer && document.toWarehouseId
              ? await locationModel.findFirst({
                  where: { id: String(change.toStorageLocationId), companyId, warehouseId: document.toWarehouseId, deletedAt: null, isActive: true },
                  select: { id: true },
                })
              : null;
            if (!found) {
              throw bad('STOCK_DOC_TARGET_LOCATION_INVALID', `السطر ${line.lineNumber}: موقع الاستلام يجب أن يكون في المخزن المحوَّل إليه وفي مستند تحويل فقط. اتركه فارغًا ليصل الصنف بلا موقع.`, `Line ${line.lineNumber}: the receiving location must be an active location of the receiving warehouse, on a transfer only. Leave it empty so the goods arrive unlocated.`, { lineNumber: String(line.lineNumber) });
            }
            data.toStorageLocationId = found.id;
          }
        }
        if (Object.keys(data).length) {
          await tx.stockDocumentLine.update({ where: { id: line.id }, data: data as never });
        }
      }
      await this.auditInTx(tx, { companyId, userId, action: 'UPDATE', entity: 'stock_documents', entityId: id });
    });
    return this.findOne(companyId, id, mayReadCost);
  }

  private async assertLeafLocation(
    model: { count?: (args: unknown) => Promise<number> },
    companyId: string,
    locationId: string,
    lineNumber: number,
  ): Promise<void> {
    if (typeof model.count !== 'function') return;
    const below = await model.count({ where: { companyId, parentId: locationId, deletedAt: null } });
    if (below > 0) {
      throw new BadRequestException({
        code: 'STOCK_DOC_LOCATION_NOT_LEAF',
        message:
          `السطر ${lineNumber}: الموقع المختار يحتوي مواقع أصغر منه، ولا تُوضع البضاعة إلا في الموقع الأدنى. اختر أحد المواقع التي بداخله وبياناتك محفوظة. / ` +
          `Line ${lineNumber}: the chosen location has smaller locations inside it, and goods can only be put on the lowest level. Choose one of the locations inside it. Your data is kept.`,
        errors: { lineNumber: String(lineNumber) },
      });
    }
  }

  /// A write-off or a transfer out takes from a named shelf. Located stock
  /// may not leave without one; a named shelf must hold the quantity. An item
  /// with no located stock keeps the old behaviour.
  /// When the company has exactly one cost centre that can take postings today, an issue voucher that names none
  /// uses it: a one-person warehouse should not be blocked by a field with only one possible answer. With zero or
  /// several candidates nothing is guessed.
  private async soleCostCenter(tx: Prisma.TransactionClient, companyId: string, day: Date): Promise<string | null> {
    const rows = await tx.costCenter.findMany({
      where: {
        companyId, deletedAt: null, isActive: true,
        AND: [{ OR: [{ startDate: null }, { startDate: { lte: day } }] }, { OR: [{ endDate: null }, { endDate: { gte: day } }] }],
      },
      select: { id: true },
      take: 2,
    });
    return rows.length === 1 ? rows[0].id : null;
  }

  private async assertSourceLocation(
    tx: Prisma.TransactionClient,
    input: {
      companyId: string;
      itemId: string;
      direction: StockDirection;
      quantity: Prisma.Decimal;
      referenceType: string;
      referenceNumber: string;
      warehouseId?: string | null;
      batchId?: string | null;
      storageLocationId?: string | null;
    },
  ) {
    if (input.direction !== StockDirection.OUT || !input.warehouseId) return;
    const isAdjustment = input.referenceType === 'STOCK_ADJUSTMENT';
    if (input.referenceType !== 'STOCK_WRITE_OFF' && input.referenceType !== 'STOCK_TRANSFER_OUT' && !isAdjustment) return;
    // An adjustment or issue voucher may not drain a named location below zero.
    // Without a named location it keeps the old behaviour: the voucher screen
    // has no location picker, so demanding one would block every issue of
    // located stock.
    if (isAdjustment && !input.storageLocationId) return;
    const rows = await tx.$queryRaw<Array<{ id: string; code: string; quantity: Prisma.Decimal }>>(Prisma.sql`
      SELECT l."id" AS "id", l."code" AS "code",
             SUM(CASE WHEN m."direction" = 'IN' THEN m."quantity" ELSE -m."quantity" END) AS "quantity"
        FROM "stock_movements" m
        JOIN "storage_locations" l ON l."id" = m."storageLocationId"
       WHERE m."companyId" = ${input.companyId}::uuid
         AND m."warehouseId" = ${input.warehouseId}::uuid
         AND m."itemId" = ${input.itemId}::uuid
         ${input.batchId ? Prisma.sql`AND m."batchId" = ${input.batchId}::uuid` : Prisma.empty}
       GROUP BY l."id", l."code"
       HAVING SUM(CASE WHEN m."direction" = 'IN' THEN m."quantity" ELSE -m."quantity" END) > 0
       ORDER BY l."code"
    `);
    if (!input.storageLocationId) {
      if (!rows.length) return;
      const list = rows.map((r) => `${r.code}: ${new Prisma.Decimal(r.quantity).toFixed(MONEY_SCALE)}`);
      throw new BadRequestException({
        code: 'STOCK_DOC_LOCATION_REQUIRED',
        message:
          `المستند ${input.referenceNumber}: الصنف له رصيد موزع على مواقع (${list.join('، ')}). اختر الموقع الذي يخرج منه الصنف في هذا السطر ثم رحّل من جديد؛ بياناتك محفوظة ولم يتغير أي رصيد. / ` +
          `Document ${input.referenceNumber}: the item is stored on locations (${list.join(', ')}). Choose the location this line takes from, then post again. Your data is kept and no balance changed.`,
        errors: { locations: rows.map((r) => ({ locationId: r.id, code: r.code, quantity: new Prisma.Decimal(r.quantity).toFixed(MONEY_SCALE) })) },
      });
    }
    const held = rows.find((r) => r.id === input.storageLocationId);
    const have = held ? new Prisma.Decimal(held.quantity) : new Prisma.Decimal(0);
    if (have.lessThan(input.quantity)) {
      const list = rows.map((r) => `${r.code}: ${new Prisma.Decimal(r.quantity).toFixed(MONEY_SCALE)}`);
      throw new BadRequestException({
        code: 'STOCK_DOC_SHELF_SHORT',
        message:
          `المستند ${input.referenceNumber}: الموقع المختار يحتوي ${have.toFixed(MONEY_SCALE)} فقط والمطلوب ${input.quantity.toFixed(MONEY_SCALE)}. ${list.length ? `المتاح: ${list.join('، ')}. ` : ''}خفّض الكمية أو اختر موقعًا آخر أو وزّعها على عدة أسطر ثم رحّل من جديد؛ بياناتك محفوظة. / ` +
          `Document ${input.referenceNumber}: the chosen location holds only ${have.toFixed(MONEY_SCALE)} but ${input.quantity.toFixed(MONEY_SCALE)} is needed. ${list.length ? `Available: ${list.join(', ')}. ` : ''}Lower the quantity, pick another location, or split it over several lines, then post again. Your data is kept.`,
        errors: { locationId: input.storageLocationId, requested: input.quantity.toFixed(MONEY_SCALE), available: have.toFixed(MONEY_SCALE) },
      });
    }
  }

  /// Audit write inside the caller's transaction when the audit service
  /// supports it; otherwise fall back to the standalone record.
  private async auditInTx(tx: Prisma.TransactionClient, input: Parameters<AuditService['recordRequired']>[0]) {
    const audit = this.audit as unknown as { recordRequired?: (i: unknown, t: unknown) => Promise<void>; record: (i: unknown) => Promise<void> };
    if (typeof audit.recordRequired === 'function') return audit.recordRequired(input, tx);
    return audit.record(input);
  }

  private decimal(value: unknown, field: string): Prisma.Decimal {
    let parsed: Prisma.Decimal;
    try { parsed = new Prisma.Decimal(String(value)); }
    catch { throw new BadRequestException({ code: 'STOCKDOC_NUMBER_INVALID', message: `${field} is not a valid number` }); }
    if (!parsed.isFinite() || parsed.abs().greaterThanOrEqualTo('1e15') || !parsed.equals(parsed.toDecimalPlaces(MONEY_SCALE))) {
      throw new BadRequestException({ code: 'STOCKDOC_NUMBER_RANGE', message: `${field} is outside the supported range or precision` });
    }
    return parsed;
  }

  private date(value: string, field: string): Date {
    const day = String(value).slice(0, 10);
    const parsed = new Date(`${day}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) {
      throw new BadRequestException({ code: 'FIELD_BAD_DATE', message: `${field} is not a valid date`, field });
    }
    return parsed;
  }

  /// A voucher records something that already happened. One day of slack
  /// covers a server clock that is behind the user's local date.
  private refuseFutureVoucherDate(date: Date): void {
    const limit = Date.now() + 24 * 60 * 60 * 1000;
    if (date.getTime() > limit) {
      throw new BadRequestException({ code: 'STOCKVOUCHER_DATE_FUTURE', message: 'A stock voucher cannot be dated in the future' });
    }
  }

  private toSummary(document: {
    id: string;
    documentNumber: string;
    kind: StockDocumentKind;
    documentDate: Date;
    status: InvoiceStatus;
    reason: string | null;
    notes: string | null;
    journalEntryId: string | null;
    postedAt: Date | null;
    createdAt: Date;
    branch?: { code: string; nameEn: string; nameAr: string };
    costCenterId?: string | null;
    costCenter?: { id: string; code: string; nameEn: string; nameAr: string } | null;
    voucherKind?: string | null;
    editVersion?: number;
    counterpartyName?: string | null;
    reviewedAt?: Date | null;
    reviewedBy?: string | null;
    approvedAt?: Date | null;
    approvedBy?: string | null;
    approvedByName?: string | null;
    fromWarehouseId?: string | null;
    toWarehouseId?: string | null;
    createdBy?: string | null;
    postedBy?: string | null;
    fromWarehouse?: { id: string; code: string; nameEn: string; nameAr: string } | null;
    toWarehouse?: { id: string; code: string; nameEn: string; nameAr: string } | null;
    createdByName?: string | null;
    postedByName?: string | null;
  }) {
    return {
      id: document.id,
      branchId: (document as { branchId?: string | null }).branchId ?? null,
      documentNumber: document.documentNumber,
      kind: document.kind.toLowerCase(),
      documentDate: document.documentDate.toISOString().slice(0, 10),
      status: document.status.toLowerCase(),
      reason: document.reason,
      notes: document.notes,
      voucherKind: document.voucherKind ?? null,
      editVersion: document.editVersion ?? 0,
      counterpartyName: document.counterpartyName ?? null,
      reviewedAt: document.reviewedAt?.toISOString() ?? null,
      reviewedBy: document.reviewedBy ?? null,
      // Where the goods left and where they arrived. Null means the branch
      // default, which is what the posting used.
      fromWarehouseId: document.fromWarehouseId ?? null,
      toWarehouseId: document.toWarehouseId ?? null,
      fromWarehouse: document.fromWarehouse ?? null,
      toWarehouse: document.toWarehouse ?? null,
      createdById: document.createdBy ?? null,
      createdByName: document.createdByName ?? null,
      postedById: document.postedBy ?? null,
      postedByName: document.postedByName ?? null,
      branch: document.branch,
      costCenterId: document.costCenterId ?? null,
      costCenter: document.costCenter ?? null,
      journalEntryId: document.journalEntryId,
      postedAt: document.postedAt?.toISOString() ?? null,
      // Who signed the loss or the count, and when.
      approvedAt: document.approvedAt?.toISOString() ?? null,
      approvedById: document.approvedBy ?? null,
      approvedByName: document.approvedByName ?? null,
      createdAt: document.createdAt.toISOString(),
    };
  }
}

/// The branch a voucher belongs to, for scoping reads back to the caller.
function voucherBranchIdOf(branchId: string | null): string | null | undefined {
  return branchId === null ? null : branchId;
}
