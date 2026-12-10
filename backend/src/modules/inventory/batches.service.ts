import { randomUUID } from 'node:crypto';
import { refreshLotPrimaryLocation } from './lot-primary-location';
import { companyTodayDate } from '../../common/time/company-today';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, StockDirection } from '@prisma/client';

import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import {
  batchPolicyOf,
  dayOnly,
  daysUntil,
  expiryBand,
  issueAtAverage,
  movingAverage,
  normalizeExpiryDays,
  receiptProblems, receiptProblemCode,
  selectLotsFefo,
} from '../../common/warehouse/batch-policy';
import { movementUnitSnapshot } from '../../common/units/unit-math';
import { StockLedgerService } from '../../common/warehouse/stock-ledger.service';
import { WarehouseScope, WarehouseService } from '../../common/warehouse/warehouse.service';
import { AccountMapService } from '../accounting/account-map.service';
import { DocumentNumberService } from '../accounting/document-number.service';
import { PostingService } from '../accounting/posting.service';
import {
  STOCK_EXPIRED,
  STOCK_EXPIRED_WRITE_OFF_PENDING,
  STOCK_EXPIRY_SOON,
} from '../notifications/notification-kinds';

const MONEY_SCALE = 4;

/// How loud each severity is, for choosing which alert a lot shows. The row
/// also stores this number, but reading it back from the word keeps the two in
/// step if one is ever edited by hand.
const SEVERITY_RANK: Record<string, number> = { INFO: 1, WARNING: 2, CRITICAL: 3 };

/// What a lot needs to know about its item.
///
/// Structural rather than "the whole Item row", so a caller that already has
/// its own select (sales loads the item inside the posting transaction) can
/// pass what it has without a second read.
export interface BatchPolicyItem {
  id: string;
  code: string;
  unit: string;
  requiresBatch?: boolean | null;
  requiresProductionDate?: boolean | null;
  requiresExpiryDate?: boolean | null;
  useFefo?: boolean | null;
  allowExpiredIssue?: boolean | null;
  expiredIssueNeedsApproval?: boolean | null;
}

export interface ReceiveLotInput {
  branchId: string;
  warehouseId: string;
  itemId: string;
  batchNumber?: string | null;
  productionDate?: string | null;
  expiryDate?: string | null;
  /** In base units, like every other stock figure in the program. */
  quantity: QuantityInput;
  unitCost: QuantityInput;
  storageLocationId?: string | null;
  sourceType?: string | null;
  sourceId?: string | null;
  sourceNumber?: string | null;
  notes?: string | null;
  documentDate?: string | null;
  /** Permanent key of this one pending action (8-100 chars). A retry with it never receives twice. */
  requestKey?: string | null;
}

export interface IssueInput {
  /// The document line this issue is for (a sales invoice line), stored on
  /// the OUT movement so a return can find its own source.
  sourceLineId?: string | null;
  branchId: string;
  /// Null only when the branch has no warehouse defined at all; the sale then
  /// issues the way it did before warehouses existed.
  warehouseId: string | null;
  itemId: string;
  quantity: QuantityInput;
  /** Chosen lot. Omitted means FEFO chooses, which is the normal case. */
  batchId?: string | null;
  /**
   * Lets this one issue *consider* expired lots, overriding an item policy
   * that forbids it.
   *
   * Only a caller that has already proved it may approve an expired issue - by
   * checking `inventory.batches.expired.issue` and stamping who did it - passes
   * `true` here. It is never taken straight from a request body: the boolean
   * travels on `IssueInput`, which is constructed by a service, not bound from
   * JSON.
   *
   * Opening this gate does not approve anything by itself. Whoever sets it must
   * also pass `expiredApproval`; the issue is refused otherwise, whatever the
   * item's `expiredIssueNeedsApproval` says.
   */
  allowExpired?: boolean;
  /// Who approved selling expired goods, and why. Required on every issue that
  /// actually takes expired stock - every one, with no setting that waives it -
  /// and written to the audit log with the lots and quantities that left.
  expiredApproval?: { userId: string; reason: string };
  reason?: string | null;
  storageLocationId?: string | null;
  /// An atomic split over several shelves: the quantities must add up to
  /// `quantity` exactly. Mutually exclusive with `storageLocationId`.
  locationAllocations?: Array<{ storageLocationId: string; quantity: QuantityInput }> | null;
  referenceType?: string;
  referenceId?: string | null;
  referenceNumber?: string | null;
  documentDate?: string | null;
  /// How the line was typed. A sale of "1 reel of 500 m" still issues 500 m;
  /// the shape it was entered in belongs on the movement so the stock card can
  /// show it after the invoice is long closed.
  movementUnits?: {
    enteredUnit?: string | null;
    enteredQuantity?: Prisma.Decimal | null;
    unitFactor?: Prisma.Decimal | null;
    baseUnitName?: string | null;
  };
}

export interface WriteOffInput {
  branchId: string;
  warehouseId: string;
  itemId: string;
  batchId: string;
  quantity: QuantityInput;
  /** Required: a write-off without a reason is how stock disappears. */
  reason: string;
  /// The shelf the goods leave. Required when the lot has located stock.
  storageLocationId?: string | null;
  documentDate?: string | null;
}

export interface TransferInput {
  branchId: string;
  fromWarehouseId: string;
  toWarehouseId: string;
  itemId: string;
  batchId: string;
  quantity: QuantityInput;
  reason?: string | null;
  documentDate?: string | null;
  /// Shelf the goods leave in the source warehouse. Required when the lot has
  /// located stock there.
  fromStorageLocationId?: string | null;
  /// Optional shelf the goods land on in the destination warehouse.
  toStorageLocationId?: string | null;
}

export type QuantityInput = string | number | Prisma.Decimal;

const toDecimal = (value: QuantityInput): Prisma.Decimal =>
  value instanceof Prisma.Decimal ? value : new Prisma.Decimal(value);

/// Lots: receiving them, issuing from them, moving them, and destroying them.
///
/// The rules themselves - which lot FEFO picks, what an issue costs, which
/// band a lot is in - live in `batch-policy.ts` and are unit tested there.
/// This service is the part that has to touch the database: it locks the
/// balances, writes the movements, keeps the lot's remaining quantity honest
/// and posts the accounting, all in one transaction, so a lot can never hold
/// more than it received and a shelf can never disagree with its own card.
@Injectable()
export class BatchesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly warehouses: WarehouseService,
    private readonly posting: PostingService,
    private readonly accounts: AccountMapService,
    private readonly numbers: DocumentNumberService,
    private readonly audit: AuditService,
    /// The per-warehouse cost book. Appended, never inserted: the specs build
    /// this service positionally.
    private readonly ledger: StockLedgerService,
  ) {}

  /// The audit row is written in the same transaction as the lot movement it records, so a failed
  /// audit write rolls the movement back instead of leaving stock moved with no trace.
  private async auditInTx(tx: Prisma.TransactionClient, input: Parameters<AuditService['record']>[0]): Promise<void> {
    const audit = this.audit as unknown as { recordRequired?: (i: unknown, t: unknown) => Promise<void>; record: (i: unknown) => Promise<void> };
    if (typeof audit.recordRequired === 'function') return audit.recordRequired(input, tx);
    return audit.record(input);
  }

  // ─────────────────────────────────────────────────────────────── reading

  async list(
    companyId: string,
    query: {
      itemId?: string;
      warehouseId?: string;
      status?: string;
      expiringInDays?: number;
      includeEmpty?: boolean;
      page?: number;
      pageSize?: number;
    } = {},
    scope: WarehouseScope = null,
    grants: Array<{ warehouseId: string; canView: boolean }> | null = null,
  ) {
    const page = Math.max(query.page ?? 1, 1);
    const pageSize = Math.min(Math.max(query.pageSize ?? 50, 1), 200);
    const where: Prisma.ItemBatchWhereInput = { companyId, deletedAt: null };
    if (query.itemId) where.itemId = query.itemId;
    if (query.warehouseId) where.warehouseId = query.warehouseId;
    if (query.status) where.status = query.status.toUpperCase();
    if (!query.includeEmpty) where.remainingQuantity = { gt: 0 };
    if (query.expiringInDays !== undefined) {
      const today = companyTodayDate();
      // "Expiring within N days" is what still has time left: a lot already
      // past its date belongs to the expired list, not to this one.
      where.expiryDate = {
        not: null,
        gte: today,
        lte: new Date(today.getTime() + query.expiringInDays * 86_400_000),
      };
    }
    if (scope !== null) {
      where.warehouse = { branchId: { in: scope } };
    }
    // Configuration, not decoration: a user with warehouse grants is shown the
    // lots of those warehouses and told nothing about the rest.
    if (grants) {
      const visible = grants.filter((grant) => grant.canView).map((grant) => grant.warehouseId);
      where.warehouseId = query.warehouseId
        ? visible.includes(query.warehouseId)
          ? query.warehouseId
          : '__none__'
        : { in: visible };
    }

    const [rows, total] = await Promise.all([
      this.prisma.itemBatch.findMany({
        where,
        orderBy: [{ expiryDate: 'asc' }, { batchNumber: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          item: { select: { code: true, nameEn: true, nameAr: true, unit: true } },
          warehouse: { select: { code: true, nameEn: true, nameAr: true } },
        },
      }),
      this.prisma.itemBatch.count({ where }),
    ]);

    // A lot stores only the id of the shelf it sits on: the schema keeps
    // `storageLocationId` as a plain column, without a relation, so Prisma
    // cannot join it. One query for every distinct id on the page keeps this
    // to two round trips rather than one per row.
    const locationIds = [
      ...new Set(rows.map((row) => row.storageLocationId).filter((id): id is string => !!id)),
    ];
    const locations = locationIds.length
      ? await this.prisma.storageLocation.findMany({
          where: { id: { in: locationIds }, companyId },
          select: { id: true, code: true, nameEn: true, nameAr: true, kind: true },
        })
      : [];
    const byId = new Map(locations.map((location) => [location.id, location]));

    // Where each lot on this page really lies, from the ledger. A lot can be
    // split over shelves or only partly placed, which `storageLocationId`
    // (set only when the whole lot is on one shelf) cannot say.
    const batchIds = rows.map((row) => row.id);
    const placed = batchIds.length
      ? await this.prisma.$queryRaw<
          Array<{ batchId: string; storageLocationId: string | null; quantity: Prisma.Decimal }>
        >(Prisma.sql`
          SELECT "batchId", "storageLocationId",
                 SUM(CASE WHEN "direction" = 'IN' THEN "quantity" ELSE -"quantity" END) AS "quantity"
            FROM "stock_movements"
           WHERE "companyId" = ${companyId}::uuid AND "batchId" = ANY(${batchIds}::uuid[])
           GROUP BY "batchId", "storageLocationId"
          HAVING SUM(CASE WHEN "direction" = 'IN' THEN "quantity" ELSE -"quantity" END) <> 0
        `)
      : [];
    const placedLocationIds = [...new Set(placed.map((r) => r.storageLocationId).filter((x): x is string => !!x))]
      .filter((id) => !byId.has(id));
    if (placedLocationIds.length) {
      for (const l of await this.prisma.storageLocation.findMany({
        where: { id: { in: placedLocationIds }, companyId },
        select: { id: true, code: true, nameEn: true, nameAr: true, kind: true },
      })) byId.set(l.id, l);
    }

    const today = new Date();
    return {
      items: rows.map((row) => ({
        ...row,
        locations: placed
          .filter((r) => r.batchId === row.id && r.storageLocationId)
          .map((r) => ({
            locationId: r.storageLocationId,
            code: byId.get(r.storageLocationId as string)?.code ?? null,
            nameEn: byId.get(r.storageLocationId as string)?.nameEn ?? null,
            nameAr: byId.get(r.storageLocationId as string)?.nameAr ?? null,
            quantity: new Prisma.Decimal(r.quantity).toFixed(MONEY_SCALE),
          })),
        unplacedQuantity: placed
          .filter((r) => r.batchId === row.id && !r.storageLocationId)
          .reduce((acc, r) => acc.plus(r.quantity), new Prisma.Decimal(0))
          .toFixed(MONEY_SCALE),
        // The same field name the receive and issue calls accept, so a form
        // that reads a lot back can send the shelf unchanged.
        storageLocation: row.storageLocationId
          ? (byId.get(row.storageLocationId) ?? null)
          : null,
        receivedQuantity: row.receivedQuantity.toFixed(MONEY_SCALE),
        remainingQuantity: row.remainingQuantity.toFixed(MONEY_SCALE),
        unitCost: row.unitCost.toFixed(MONEY_SCALE),
        value: row.remainingQuantity.mul(row.unitCost).toFixed(MONEY_SCALE),
        daysToExpiry: row.expiryDate ? daysUntil(row.expiryDate, today) : null,
        band: expiryBand(row.expiryDate, today),
      })),
      total,
      page,
      pageSize,
    };
  }

  async findOne(
    companyId: string,
    id: string,
    scope: WarehouseScope = null,
    grants: Array<{ warehouseId: string; canView: boolean }> | null = null,
  ) {
    const visibleWarehouseIds = grants
      ?.filter((grant) => grant.canView)
      .map((grant) => grant.warehouseId);
    const row = await this.prisma.itemBatch.findFirst({
      where: {
        id,
        companyId,
        deletedAt: null,
        ...(scope !== null ? { warehouse: { branchId: { in: scope } } } : {}),
        ...(visibleWarehouseIds !== undefined
          ? { warehouseId: { in: visibleWarehouseIds } }
          : {}),
      },
      include: {
        item: { select: { id: true, code: true, nameEn: true, nameAr: true, unit: true } },
        warehouse: { select: { id: true, code: true, nameEn: true, nameAr: true } },
        movements: {
          where: {
            ...(scope !== null ? { branchId: { in: scope } } : {}),
            ...(visibleWarehouseIds !== undefined
              ? { warehouseId: { in: visibleWarehouseIds } }
              : {}),
          },
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            warehouseId: true,
            movementDate: true,
            direction: true,
            quantity: true,
            unitCost: true,
            totalCost: true,
            referenceType: true,
            referenceNumber: true,
            createdAt: true,
          },
        },
      },
    });
    if (!row) throw new NotFoundException({ code: 'BATCH_NOT_FOUND', message: 'Batch not found' });
    return row;
  }

  /// The whole story of one lot: purchase, receipt, moves, issues, returns.
  ///
  /// Reading the movements is what makes an audit possible in one screen: the
  /// purchase that brought the lot in, every shelf it sat on, every document
  /// that took some out, and - through the reference ids - the customer it
  /// went to.
  async trace(
    companyId: string,
    id: string,
    scope: WarehouseScope = null,
    grants: Array<{ warehouseId: string; canView: boolean }> | null = null,
  ) {
    const lot = await this.findOne(companyId, id, scope, grants);
    const movements = lot.movements;
    const references = movements
      .filter((row) => row.referenceType)
      .map((row) => ({ type: row.referenceType, number: row.referenceNumber }));

    const customers: Array<{ invoiceNumber: string; customerName: string | null }> = [];
    const salesIds = movements
      .filter((row) => (row.referenceType ?? '').startsWith('SALES'))
      .map((row) => row.referenceNumber)
      .filter((value): value is string => Boolean(value));
    if (salesIds.length > 0) {
      const invoices = await this.prisma.salesInvoice.findMany({
        where: { companyId, invoiceNumber: { in: salesIds } },
        select: {
          invoiceNumber: true,
          customer: { select: { nameEn: true, nameAr: true } },
        },
      });
      for (const invoice of invoices) {
        customers.push({
          invoiceNumber: invoice.invoiceNumber,
          customerName: invoice.customer?.nameAr || invoice.customer?.nameEn || null,
        });
      }
    }

    return {
      batch: {
        id: lot.id,
        batchNumber: lot.batchNumber,
        status: lot.status,
        productionDate: lot.productionDate,
        expiryDate: lot.expiryDate,
        receivedQuantity: lot.receivedQuantity.toFixed(MONEY_SCALE),
        remainingQuantity: lot.remainingQuantity.toFixed(MONEY_SCALE),
        unitCost: lot.unitCost.toFixed(MONEY_SCALE),
        sourceType: lot.sourceType,
        sourceNumber: lot.sourceNumber,
        item: lot.item,
        warehouse: lot.warehouse,
      },
      movements,
      references,
      customers,
      band: expiryBand(lot.expiryDate, companyTodayDate()),
    };
  }

  // ────────────────────────────────────────────────────────────── receiving

  /// Records a lot that arrived, and adds its value to the shelf's average.
  async receive(
    companyId: string,
    userId: string,
    input: ReceiveLotInput,
    scope: WarehouseScope = null,
  ) {
    const quantity = toDecimal(input.quantity);
    if (quantity.lessThanOrEqualTo(0)) {
      throw new BadRequestException({ code: 'LOT_RECEIVE_QTY', message: 'الكمية يجب أن تكون أكبر من صفر. / The received quantity must be greater than zero.' });
    }
    const unitCost = toDecimal(input.unitCost);
    if (unitCost.lessThan(0)) {
      throw new BadRequestException({ code: 'LOT_COST_NEGATIVE', message: 'التكلفة لا تكون سالبة. / The unit cost cannot be negative.' });
    }

    const warehouse = await this.requireWarehouse(companyId, input.warehouseId, scope);
    const item = await this.requireItem(companyId, input.itemId);
    const policy = batchPolicyOf(item);

    const problems = receiptProblems(
      {
        batchNumber: input.batchNumber,
        productionDate: input.productionDate,
        expiryDate: input.expiryDate,
      },
      policy,
    );
    if (problems.length > 0) {
      throw new BadRequestException({ code: receiptProblemCode({ batchNumber: input.batchNumber, productionDate: input.productionDate, expiryDate: input.expiryDate }, policy) ?? 'LOT_NUMBER_REQUIRED', message: problems.join(' ') });
    }
    if (input.storageLocationId) {
      await this.requireLocation(companyId, warehouse.id, input.storageLocationId);
    }

    const date = input.documentDate ? dayOnly(input.documentDate) : companyTodayDate();

    const requestKey = input.requestKey?.trim() || null;
    if (requestKey && (requestKey.length < 8 || requestKey.length > 100)) {
      throw new BadRequestException({ code: 'LOT_REQUEST_KEY_INVALID', message: 'requestKey must be 8 to 100 characters', field: 'requestKey' });
    }

    return this.prisma.$transaction(async (tx) => {
      if (requestKey) {
        // One receipt per key: serialise the retries, then answer from the first movement.
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`lot-receipt:${companyId}:${requestKey}`}))`;
        const first = (await tx.stockMovement.findMany({ where: { companyId, requestKey }, take: 1 }))[0];
        if (first) {
          if (first.itemId !== item.id || first.warehouseId !== warehouse.id || !toDecimal(first.quantity).equals(quantity)) {
            throw new ConflictException({ code: 'REQUEST_KEY_REUSED', message: 'This request key was already used for a different receipt.' });
          }
          // The same answer shape as the first call, with the shelf as it stands now.
          const shelfNow = await this.shelf(tx, companyId, warehouse, item.id);
          return {
            batchId: first.batchId as string,
            quantity: toDecimal(first.quantity).toFixed(MONEY_SCALE),
            unitCost: toDecimal(first.unitCost).toFixed(MONEY_SCALE),
            averageCost: (shelfNow.quantity.isZero() ? toDecimal(first.unitCost) : shelfNow.value.div(shelfNow.quantity)).toFixed(4),
            balanceQuantity: shelfNow.quantity.toFixed(MONEY_SCALE),
          };
        }
      }
      const { batchId, batchNumber } = await this.recordLotInTx(tx, {
        companyId,
        userId,
        warehouse,
        item,
        batchNumber: input.batchNumber,
        productionDate: input.productionDate,
        expiryDate: input.expiryDate,
        quantity,
        unitCost,
        storageLocationId: input.storageLocationId,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        sourceNumber: input.sourceNumber,
        notes: input.notes,
        date,
      });
      // The receipt's own movement is the journal's source: the batch id is
      // NOT unique per receipt, because topping up an existing lot reuses the
      // same batch row, and posting keys on (sourceType, sourceId).
      const { movementId, ...received } = await this.applyReceipt(tx, {
        companyId,
        userId,
        warehouse,
        item,
        batchId,
        batchNumber,
        quantity,
        unitCost,
        date,
        input,
      });
      // The stock card and the books must move together: a receipt through the
      // lot screen is the only door for a lot-controlled item in a
      // warehouse-only edition, so without this the valuation report would run
      // ahead of the inventory account.
      await this.postLotJournal(tx, {
        companyId,
        userId,
        branchId: warehouse.branchId,
        date,
        direction: 'IN',
        value: quantity.mul(unitCost).toDecimalPlaces(MONEY_SCALE),
        sourceType: 'LOT_RECEIPT',
        sourceId: movementId,
        description: `Lot receipt ${batchNumber}`,
      });
      return received;
    });
  }

  /// The journal of a direct lot receipt or issue, in the caller's
  /// transaction: inventory against inventory differences, the same pair the
  /// stock vouchers and the lot write-off use. A zero value books nothing.
  private async postLotJournal(
    tx: Prisma.TransactionClient,
    entry: {
      companyId: string;
      userId: string;
      branchId: string;
      date: Date;
      direction: 'IN' | 'OUT';
      value: Prisma.Decimal;
      sourceType: 'LOT_RECEIPT' | 'LOT_ISSUE';
      sourceId: string;
      description: string;
    },
  ) {
    if (entry.value.isZero()) return;
    const accounts = await this.accounts.resolve(tx, entry.companyId, ['inventory', 'inventoryDifference']);
    const amount = entry.value.abs();
    const debitInventory = entry.direction === 'IN';
    await this.posting.post(tx, {
      companyId: entry.companyId,
      branchId: entry.branchId,
      userId: entry.userId,
      entryDate: entry.date,
      description: entry.description,
      sourceType: entry.sourceType,
      sourceId: entry.sourceId,
      sourceNumber: await this.numbers.next(tx, entry.companyId, entry.sourceType, entry.sourceType === 'LOT_RECEIPT' ? 'LR' : 'LI'),
      lines: [
        { accountId: debitInventory ? accounts.inventory : accounts.inventoryDifference, debit: amount, description: entry.description },
        { accountId: debitInventory ? accounts.inventoryDifference : accounts.inventory, credit: amount, description: entry.description },
      ],
    });
  }

  /// Records a lot inside a caller's transaction, without moving any stock.
  ///
  /// A purchase invoice already writes its own movement and balance row; what
  /// it lacks is the lot those goods belong to. Recording the lot here, rather
  /// than making purchases write movements twice, keeps one stock movement per
  /// receipt - which is what the stock card and every report expect.
  async recordLotInTx(
    tx: Prisma.TransactionClient,
    lot: {
      companyId: string;
      userId: string;
      warehouse: { id: string; branchId: string };
      item: BatchPolicyItem;
      batchNumber?: string | null;
      productionDate?: string | null;
      expiryDate?: string | null;
      quantity: Prisma.Decimal;
      unitCost: Prisma.Decimal;
      storageLocationId?: string | null;
      sourceType?: string | null;
      sourceId?: string | null;
      sourceNumber?: string | null;
      notes?: string | null;
      date: Date;
    },
  ): Promise<{ batchId: string; batchNumber: string }> {
    const policy = batchPolicyOf(lot.item);
    const problems = receiptProblems(
      {
        batchNumber: lot.batchNumber,
        productionDate: lot.productionDate,
        expiryDate: lot.expiryDate,
      },
      policy,
    );
    if (problems.length > 0) {
      throw new BadRequestException({ code: receiptProblemCode({ batchNumber: lot.batchNumber, productionDate: lot.productionDate, expiryDate: lot.expiryDate }, policy) ?? 'LOT_NUMBER_REQUIRED', message: problems.join(' ') });
    }

    const batchNumber = (lot.batchNumber ?? '').trim();
    const existing = batchNumber
      ? await tx.itemBatch.findFirst({
          where: {
            companyId: lot.companyId,
            warehouseId: lot.warehouse.id,
            itemId: lot.item.id,
            batchNumber,
            deletedAt: null,
          },
        })
      : null;

    if (existing) {
      // A held or destroyed lot must not take new goods: the receipt would either release a quarantine silently
      // or put stock into a lot no issue can pick from.
      if (existing.status === 'WRITTEN_OFF' || existing.status === 'QUARANTINE') {
        throw new ConflictException({
          code: 'LOT_NOT_RECEIVABLE',
          message: `Lot ${batchNumber} is ${existing.status === 'QUARANTINE' ? 'in quarantine' : 'written off'} and cannot receive goods. Use a new lot number.`,
          params: { lot: batchNumber },
        });
      }
      if (lot.expiryDate && existing.expiryDate) {
        const before = dayOnly(existing.expiryDate).getTime();
        const after = dayOnly(lot.expiryDate).getTime();
        if (before !== after) {
          throw new ConflictException({ code: 'LOT_EXPIRY_LOCKED', message: `الدفعة ${batchNumber} مسجلة بتاريخ صلاحية ${existing.expiryDate
              .toISOString()
              .slice(0, 10)} ولا يمكن تغييره. / Lot ${batchNumber} is already recorded with ` +
              `expiry ${existing.expiryDate.toISOString().slice(0, 10)}, which cannot be changed.` });
        }
      }
      // A lot recorded without dates learns them from the first receipt that
      // carries them; a date already written is still protected by the lock
      // above, so nothing is ever silently changed or dropped.
      const learntDates = {
        ...(!existing.productionDate && lot.productionDate ? { productionDate: dayOnly(lot.productionDate) } : {}),
        ...(!existing.expiryDate && lot.expiryDate ? { expiryDate: dayOnly(lot.expiryDate) } : {}),
      };
      const expiryOnRecord = existing.expiryDate ?? (lot.expiryDate ? dayOnly(lot.expiryDate) : null);
      const expiredOnArrival = expiryOnRecord !== null && expiryOnRecord.getTime() < companyTodayDate().getTime();
      await tx.itemBatch.updateMany({ where: { id: existing.id, status: 'CLOSED' }, data: { status: 'OPEN' } }); // goods arriving reopen an emptied lot
      await tx.itemBatch.update({
        where: { id: existing.id },
        data: {
          receivedQuantity: { increment: lot.quantity },
          remainingQuantity: { increment: lot.quantity },
          ...learntDates,
          // The lot keeps the average of what it actually cost.
          unitCost: movingAverage(
            {
              // weighted by what is still on hand: units already sold or
              // reversed out no longer carry any of the lot's cost
              quantity: existing.remainingQuantity,
              value: existing.remainingQuantity.mul(existing.unitCost),
            },
            { quantity: lot.quantity, value: lot.quantity.mul(lot.unitCost) },
          ).unitCost.toDecimalPlaces(MONEY_SCALE),
          updatedBy: lot.userId,
          // Goods that arrive already expired are flagged at the door, so the
          // shelf, the reports and the next picker all see it - and a return
          // to the supplier still works from an expired lot.
          status: expiredOnArrival ? 'EXPIRED' : 'OPEN',
        },
      });
      return { batchId: existing.id, batchNumber };
    }

    const created = await tx.itemBatch.create({
      data: {
        companyId: lot.companyId,
        branchId: lot.warehouse.branchId,
        warehouseId: lot.warehouse.id,
        itemId: lot.item.id,
        batchNumber:
          batchNumber || `${lot.date.toISOString().slice(0, 10)}-${lot.userId.slice(0, 4)}`,
        productionDate: lot.productionDate ? dayOnly(lot.productionDate) : null,
        expiryDate: lot.expiryDate ? dayOnly(lot.expiryDate) : null,
        receivedQuantity: lot.quantity,
        remainingQuantity: lot.quantity,
        unitCost: lot.unitCost,
        // Already expired at the door: flagged from the first moment, so it
        // never reads as good stock on the shelf or in a report.
        status: lot.expiryDate && dayOnly(lot.expiryDate).getTime() < companyTodayDate().getTime() ? 'EXPIRED' : 'OPEN',
        storageLocationId: lot.storageLocationId ?? null,
        sourceType: lot.sourceType ?? 'STOCK_RECEIPT',
        sourceId: lot.sourceId ?? null,
        sourceNumber: lot.sourceNumber ?? null,
        notes: lot.notes ?? null,
        createdBy: lot.userId,
      },
    });
    return { batchId: created.id, batchNumber: created.batchNumber };
  }

  /// The movement, the average and the history of one receipt.
  private async applyReceipt(
    tx: Prisma.TransactionClient,
    receipt: {
      companyId: string;
      userId: string;
      warehouse: { id: string; branchId: string };
      item: { id: string; code: string };
      batchId: string;
      batchNumber: string;
      quantity: Prisma.Decimal;
      unitCost: Prisma.Decimal;
      date: Date;
      input: ReceiveLotInput;
    },
  ) {
    const { companyId, userId, warehouse, item, batchId, batchNumber, quantity, unitCost, date, input } =
      receipt;
      const shelf = await this.shelf(tx, companyId, warehouse, item.id);
      const onHand = shelf.quantity;
      const onHandValue = shelf.value;
      const totalCost = quantity.mul(unitCost).toDecimalPlaces(MONEY_SCALE);
      const after = movingAverage(
        { quantity: onHand, value: onHandValue },
        { quantity, value: totalCost },
      );

      const movement = await tx.stockMovement.create({
        data: {
          companyId,
          branchId: warehouse.branchId,
          warehouseId: warehouse.id,
          itemId: item.id,
          batchId,
          storageLocationId: input.storageLocationId ?? null,
          movementDate: date,
          direction: StockDirection.IN,
          quantity,
          unitCost,
          totalCost,
          referenceType: input.sourceType ?? 'STOCK_RECEIPT',
          referenceId: input.sourceId ?? batchId,
          referenceNumber: input.sourceNumber ?? batchNumber ?? null,
          notes: input.notes ?? null,
          requestKey: input.requestKey?.trim() || null,
          createdBy: userId,
        },
      });

      // The shelf re-averages on its own terms: a warehouse that bought at 30
      // is not diluted by a different warehouse that bought at 15.
      await this.ledger.post(tx, {
        companyId,
        branchId: warehouse.branchId,
        warehouseId: warehouse.id,
        itemId: item.id,
        quantity,
        value: totalCost,
      });

      await tx.itemCostHistory.create({
        data: {
          companyId,
          branchId: warehouse.branchId,
          warehouseId: warehouse.id,
          itemId: item.id,
          occurredAt: date,
          quantityIn: quantity,
          valueIn: totalCost,
          quantityAfter: after.quantity,
          valueAfter: after.value,
          unitCostAfter: after.unitCost,
          sourceType: input.sourceType ?? 'STOCK_RECEIPT',
          sourceId: input.sourceId ?? batchId,
          createdBy: userId,
        },
      });

      await this.auditInTx(tx, {
        companyId,
        userId,
        action: 'RECEIVE_BATCH',
        entity: 'stock_movements',
        entityId: batchId,
        after: {
          batchNumber,
          quantity: quantity.toFixed(MONEY_SCALE),
          unitCost: unitCost.toFixed(MONEY_SCALE),
          averageAfter: after.unitCost.toFixed(4),
        },
      });

      return {
        movementId: movement.id,
        batchId,
        quantity: quantity.toFixed(MONEY_SCALE),
        unitCost: unitCost.toFixed(MONEY_SCALE),
        averageCost: after.unitCost.toFixed(4),
        balanceQuantity: after.quantity.toFixed(MONEY_SCALE),
      };
  }

  // ──────────────────────────────────────────────────────────────── issuing

  /// Takes stock out of the soonest-expiring lots, at the shelf's average.
  ///
  /// The cost is the warehouse's moving average, not the lot's own cost: an
  /// issue answers "what did this sale cost us out of this shelf?", and the
  /// lot keeps its own figure for the write-off report. When the whole shelf
  /// leaves, the whole value leaves with it, so an empty shelf is worth zero.
  async issue(
    companyId: string,
    userId: string,
    input: IssueInput,
    scope: WarehouseScope = null,
  ) {
    const quantity = toDecimal(input.quantity);
    if (quantity.lessThanOrEqualTo(0)) {
      throw new BadRequestException({ code: 'LOT_ISSUE_QTY', message: 'الكمية يجب أن تكون أكبر من صفر. / The issued quantity must be greater than zero.' });
    }
    if (!input.warehouseId) {
      throw new BadRequestException({ code: 'LOT_ISSUE_WAREHOUSE', message: 'اسم المخزن مطلوب للصرف. / A warehouse is required to issue stock.' });
    }
    const warehouse = await this.requireWarehouse(companyId, input.warehouseId, scope);
    const item = await this.requireItem(companyId, input.itemId);

    // One journal per issue operation. The batch id cannot key it: issuing
    // twice from the same lot (or, unbatched, the same item) would collide on
    // (sourceType, sourceId) and the second issue would be refused as already
    // posted. A repeated call is a repeated issue and books a second journal.
    const journalSourceId = randomUUID();
    if (input.locationAllocations?.length) {
      const slices = this.normalizeIssueSlices(input, quantity, item.code);
      return this.prisma.$transaction(async (tx) => {
        const results: Array<Awaited<ReturnType<BatchesService['issueTx']>>> = [];
        for (const slice of slices) {
          results.push(
            await this.issueTx(
              tx,
              companyId,
              userId,
              { warehouse, branchId: warehouse.branchId, item },
              { ...input, locationAllocations: null, storageLocationId: slice.storageLocationId },
              slice.quantity,
            ),
          );
        }
        const value = results.reduce((a, r) => a.plus(r.value), new Prisma.Decimal(0));
        await this.postIssueJournal(tx, companyId, userId, warehouse.branchId, input, item.id, value, journalSourceId);
        return {
          lots: results.flatMap((r) => r.lots),
          quantity: quantity.toFixed(MONEY_SCALE),
          unitCost: quantity.isZero() ? '0.0000' : value.div(quantity).toFixed(4),
          value: value.toFixed(MONEY_SCALE),
          expiredQuantity: results
            .reduce((a, r) => a.plus(r.expiredQuantity), new Prisma.Decimal(0))
            .toFixed(MONEY_SCALE),
        };
      });
    }

    return this.prisma.$transaction(async (tx) => {
      const issued = await this.issueTx(
        tx,
        companyId,
        userId,
        { warehouse, branchId: warehouse.branchId, item },
        input,
        quantity,
      );
      await this.postIssueJournal(tx, companyId, userId, warehouse.branchId, input, item.id, new Prisma.Decimal(issued.value), journalSourceId);
      return issued;
    });
  }

  /// A direct issue from the lot screen books what left, at the cost it left
  /// at. A sale does not come through here: it calls issueTx and posts its
  /// own journal.
  private async postIssueJournal(
    tx: Prisma.TransactionClient,
    companyId: string,
    userId: string,
    branchId: string,
    input: IssueInput,
    itemId: string,
    value: Prisma.Decimal,
    journalSourceId: string,
  ) {
    await this.postLotJournal(tx, {
      companyId,
      userId,
      branchId,
      date: input.documentDate ? dayOnly(input.documentDate) : companyTodayDate(),
      direction: 'OUT',
      value,
      sourceType: 'LOT_ISSUE',
      sourceId: journalSourceId,
      description: 'Lot issue',
    });
  }

  /// The issuing half of a sale, callable from inside somebody else's
  /// transaction.
  ///
  /// A sales invoice must record the movement, the cost and the journal in one
  /// transaction; if the lot engine opened its own, a failure between the two
  /// would leave goods issued that no invoice ever claimed. The caller resolves
  /// the warehouse and item (it has already checked its own permissions on
  /// them) and passes them in.
  async issueTx(
    tx: Prisma.TransactionClient,
    companyId: string,
    userId: string,
    resolved: {
      warehouse: { id: string; branchId: string } | null;
      branchId: string;
      item: BatchPolicyItem;
    },
    input: IssueInput,
    quantity: Prisma.Decimal,
  ) {
    const { warehouse, item } = resolved;
    const policy = batchPolicyOf(item);
    // The movement belongs to the document's day, not to the day it was keyed
    // in: a November invoice posted in December still moved the stock in
    // November, and the stagnant and aging reports read that date.
    const today = input.documentDate ? dayOnly(input.documentDate) : companyTodayDate();
    if (warehouse) await this.lockItemStock(tx, warehouse.id, item.id);
    if (warehouse && !input.storageLocationId) {
      await this.assertNoLocatedStock(tx, companyId, warehouse.id, item);
    }
    if (!warehouse) {
      // The branch has no shelf at all: there is nothing for a lot to belong
      // to, so this is exactly the behaviour before warehouses existed.
      if (policy.requiresBatch) {
        throw new BadRequestException({ code: 'LOT_NO_BRANCH_WAREHOUSE', message: 'هذا الصنف يتطلب دفعة ولا يوجد مخزن للفرع. / This item is lot-controlled, but the '
            + 'branch has no warehouse, so a lot cannot be issued from a shelf.' });
      }
      return this.issueUnbatched(
        tx,
        companyId,
        userId,
        { id: null, branchId: resolved.branchId },
        item,
        quantity,
        input,
        today,
      );
    }
    {
      // Lock the shelf before looking at its lots. Two simultaneous issues
      // that each read the lots first would both see the same quantity and
      // both promise it away; taken in this order the second waits here.
      const shelf = await this.shelf(tx, companyId, warehouse, item.id);
      const lots = await tx.itemBatch.findMany({
        where: {
          companyId,
          warehouseId: warehouse.id,
          itemId: item.id,
          deletedAt: null,
          remainingQuantity: { gt: 0 },
          ...(input.batchId ? { id: input.batchId } : {}),
        },
        // Locked, so two simultaneous issues cannot both take the last unit
        // of the same lot.
        orderBy: { expiryDate: 'asc' },
      });
      if (input.batchId && lots.length === 0) {
        throw new NotFoundException({ code: 'LOT_MISSING_OR_EMPTY', message: 'الدفعة غير موجودة أو لا يوجد بها رصيد. / The chosen lot does not exist or is empty.' });
      }
      if (lots.length === 0) {
        if (policy.requiresBatch) {
          throw new BadRequestException({ code: 'LOT_NONE_AVAILABLE', message: 'هذا الصنف يتطلب دفعة. / This item is lot-controlled: no lot is available to issue from.' });
        }
        // An item without lots issues from the shelf's plain balance, which is
        // exactly how the program worked before lots existed.
        return this.issueUnbatched(tx, companyId, userId, warehouse, item, quantity, input, today);
      }

      // Only a recorded approval lets an issue *consider* expired lots.
      //
      // The rule used to be written as
      //
      //     if (allowExpired && (input.allowExpired ?? false))
      //
      // so an item whose own policy allowed expired handling, with no
      // `allowExpired` on the request, skipped the check entirely: the policy
      // opened the gate and nothing was ever asked for. An item policy is a
      // standing decision about how an item is tracked; it is not the record of
      // a person taking responsibility for selling out-of-date goods on this
      // document. `expiredIssueNeedsApproval` cannot waive the approval either -
      // it could only ever add to the requirement, never subtract from it.
      //
      // An approval is a complete thing: a person and a reason. The controller
      // builds it from `inventory.batches.expired.issue` on the authenticated
      // user, never from the body. Half of one is not one, and a caller that
      // supplies neither gets the behaviour of a caller that may not touch
      // expired stock at all.
      const approval = input.expiredApproval;
      const approvalRecorded =
        !!approval && !!approval.userId && (approval.reason ?? '').trim().length >= 3;
      // An approval lets this issue touch expired stock. An explicit `false` is
      // still a refusal: a caller that knows it has no such permission must not
      // be surprised by a lot it never agreed to use.
      const expiredEligible = approvalRecorded && input.allowExpired !== false;

      // When the caller names the shelf the goods come from, a lot may only
      // give what is physically on that shelf. A lot's own remaining quantity
      // is the whole lot, wherever it sits, so it is capped here by the
      // movement ledger's figure for that shelf.
      let atLocation: Map<string, Prisma.Decimal> | null = null;
      if (input.storageLocationId) {
        await this.requireLocationForIssue(tx, companyId, warehouse.id, input.storageLocationId);
        atLocation = await this.lotQuantitiesAt(tx, companyId, warehouse.id, item.id, input.storageLocationId);
      }
      const lotsForFefo = lots
        .map((lot) => ({
          batchId: lot.id,
          batchNumber: lot.batchNumber,
          expiryDate: lot.expiryDate,
          productionDate: lot.productionDate,
          unitCost: lot.unitCost,
          remainingQuantity: atLocation
            ? Prisma.Decimal.min(lot.remainingQuantity, atLocation.get(lot.id) ?? new Prisma.Decimal(0))
            : lot.remainingQuantity,
          status: lot.status,
        }))
        .filter((lot) => lot.remainingQuantity.greaterThan(0));
      if (atLocation) {
        const here = lotsForFefo.reduce((acc, lot) => acc.plus(lot.remainingQuantity), new Prisma.Decimal(0));
        if (here.lessThan(quantity)) {
          throw new BadRequestException({ code: 'LOT_LOCATION_SHORT', message: `الموقع المختار يحوي ${here.toFixed(MONEY_SCALE)} فقط من هذا الصنف. / ` +
              `The chosen location holds ${here.toFixed(MONEY_SCALE)} of this item, not ${quantity.toFixed(MONEY_SCALE)}.` });
        }
      }

      // Expired lots stay out of the running for anyone who cannot approve
      // them, so a cashier selling an item that happens to have an old lot in
      // front still gets it out of the fresh stock behind it. Refusing the whole
      // sale because of stock the caller was never allowed to use would block
      // the shop over a rule that does not concern it.
      const selection = selectLotsFefo(lotsForFefo, quantity, {
        today,
        allowExpired: expiredEligible,
        useFefo: policy.useFefo,
      });

      if (!selection.shortfall.isZero() && !expiredEligible) {
        // Would the expired stock have covered it? Then the honest answer is
        // "this needs an approval", not "there is none".
        const withExpired = selectLotsFefo(lotsForFefo, quantity, {
          today,
          allowExpired: true,
          useFefo: policy.useFefo,
        });
        if (withExpired.shortfall.isZero()) {
          throw new ForbiddenException({ code: 'LOT_EXPIRED_ONLY', message: 'الكمية المطلوبة متوفرة في دفعات منتهية الصلاحية فقط. صرفها يتطلب اعتمادًا مسجّلًا: ' +
              'صلاحية صرف المنتهي، واسم المعتمِد، وسبب الصرف. / ' +
              'The requested quantity is only available in expired lots. Issuing it needs a ' +
              'recorded approval: the expiry-issue permission, the person who approved it, and a reason.' });
        }
      }

      if (!selection.shortfall.isZero()) {
        const expired = lots.filter(
          (lot) => lot.expiryDate && daysUntil(lot.expiryDate, today) < 0,
        ).length;
        throw new BadRequestException({ code: 'BATCHES_ISSUE_TX_E122', message: `مش ممكن نصرف: الكمية المطلوبة من الدفعات المتاحة أكبر من المتاح — ينقص ${selection.shortfall.toFixed(MONEY_SCALE)}. اختار دفعة تانية فيها رصيد يكفي أو قلّل الكمية. / ` +
            `Not enough stock in the available lots: ${selection.shortfall.toFixed(MONEY_SCALE)} short.` +
            (expired > 0
              ? ` (فيه ${expired} دفعة موجودة لكن منتهية، وصرفها محتاج صلاحية.) / ` +
                `(${expired} lot(s) exist but have expired; issuing them needs permission.)`
              : ''), params: { shortfall: selection.shortfall.toFixed(MONEY_SCALE) } });
      }

      // Priced at what *this shelf* averages, which is what makes two
      // warehouses holding the same item two different costs.
      const cost = issueAtAverage({ quantity: shelf.quantity, value: shelf.value }, quantity);

      const movements: Array<{ batchId: string; quantity: string; expired: boolean }> = [];
      // The value the shelf lost, split across the lots it left from. Each lot
      // takes its proportional share and the last one takes the remainder, so
      // the movements add up to the balance change to the last fils - a sale
      // that posted 189.0910 of cost against 189.0909 of stock movement would
      // be a rounding leak nobody would ever find on a report.
      const totalValue = cost.value.toDecimalPlaces(MONEY_SCALE);
      let allocatedValue = new Prisma.Decimal(0);
      for (const [index, allocation] of selection.allocations.entries()) {
        const emptied = allocation.quantity.equals(
          lots.find((lot) => lot.id === allocation.batchId)?.remainingQuantity ??
            allocation.quantity,
        );
        const taken = await tx.itemBatch.updateMany({
          // Conditional, so a concurrent issue cannot take a lot below zero
          // even if both of them got past the read above.
          where: {
            id: allocation.batchId,
            remainingQuantity: { gte: allocation.quantity },
          },
          data: {
            remainingQuantity: { decrement: allocation.quantity },
            // A lot emptied by an issue is closed; it is not deleted, because
            // the history of where the goods went is the point of a lot.
            ...(emptied ? { status: 'CLOSED' } : {}),
            updatedBy: userId,
          },
        });
        if (taken.count !== 1) {
          throw new ConflictException({ code: 'LOT_CHANGED_ISSUING', message: 'تغير رصيد الدفعة أثناء الصرف. أعد المحاولة. / The lot changed while it was being issued.' });
        }
        const isLast = index === selection.allocations.length - 1;
        const lineValue = isLast
          ? totalValue.minus(allocatedValue)
          : allocation.quantity.mul(cost.unitCost).toDecimalPlaces(MONEY_SCALE);
        allocatedValue = allocatedValue.plus(lineValue);
        await tx.stockMovement.create({
          data: {
            companyId,
            branchId: warehouse.branchId,
            warehouseId: warehouse.id,
            itemId: item.id,
            batchId: allocation.batchId,
            ...(input.sourceLineId ? ({ sourceLineId: input.sourceLineId } as object) : {}),
            storageLocationId: input.storageLocationId ?? null,
            movementDate: input.documentDate ? dayOnly(input.documentDate) : today,
            direction: StockDirection.OUT,
            quantity: allocation.quantity,
            unitCost: cost.unitCost.toDecimalPlaces(MONEY_SCALE),
            totalCost: lineValue,
            ...(input.movementUnits
              ? movementUnitSnapshot({
                  enteredUnit: input.movementUnits.enteredUnit,
                  enteredQuantity: input.movementUnits.enteredQuantity,
                  unitFactor: input.movementUnits.unitFactor,
                  baseUnitName: input.movementUnits.baseUnitName ?? 'unit',
                  baseQuantity: allocation.quantity,
                })
              : {}),
            referenceType: input.referenceType ?? 'STOCK_ISSUE',
            referenceId: input.referenceId ?? allocation.batchId,
            referenceNumber: input.referenceNumber ?? null,
            notes: input.reason ?? null,
            createdBy: userId,
          },
        });
        if (input.storageLocationId) {
          await refreshLotPrimaryLocation(tx, companyId, allocation.batchId, null);
        }
        movements.push({
          batchId: allocation.batchId,
          quantity: allocation.quantity.toFixed(MONEY_SCALE),
          expired: allocation.expired,
        });
      }

      await this.ledger.post(tx, {
        companyId,
        branchId: warehouse.branchId,
        warehouseId: warehouse.id,
        itemId: item.id,
        quantity: quantity.negated(),
        value: totalValue.negated(),
      });

      await tx.itemCostHistory.create({
        data: {
          companyId,
          branchId: warehouse.branchId,
          warehouseId: warehouse.id,
          itemId: item.id,
          occurredAt: today,
          quantityIn: quantity.negated(),
          valueIn: totalValue.negated(),
          quantityAfter: cost.remainingQuantity,
          valueAfter: cost.remainingValue,
          unitCostAfter: cost.unitCost,
          sourceType: input.referenceType ?? 'STOCK_ISSUE',
          sourceId: input.referenceId ?? null,
          createdBy: userId,
        },
      });

      await this.auditInTx(tx, {
        companyId,
        userId,
        action: 'ISSUE_BATCH',
        entity: 'stock_movements',
        entityId: input.referenceId ?? movements[0]?.batchId ?? item.id,
        after: {
          quantity: quantity.toFixed(MONEY_SCALE),
          averageCost: cost.unitCost.toFixed(4),
          lots: movements.map((row) => `${row.batchId}:${row.quantity}`).join(', '),
          expiredQuantity: selection.expiredQuantity.toFixed(MONEY_SCALE),
          // Who let the expired goods go, why, when, and exactly which lots and
          // quantities left. A boolean in a request body is not an audit trail;
          // this is.
          ...(input.expiredApproval
            ? {
                expiredApproval: {
                  approvedBy: input.expiredApproval.userId,
                  reason: input.expiredApproval.reason,
                  decidedAt: today.toISOString(),
                  expiredLots: movements
                    .filter((row) => row.expired)
                    .map((row) => `${row.batchId}:${row.quantity}`)
                    .join(', '),
                  reference: input.referenceNumber ?? null,
                },
              }
            : {}),
        },
      });

      return {
        lots: movements,
        quantity: quantity.toFixed(MONEY_SCALE),
        unitCost: cost.unitCost.toFixed(4),
        value: totalValue.toFixed(MONEY_SCALE),
        expiredQuantity: selection.expiredQuantity.toFixed(MONEY_SCALE),
      };
    }
  }

  /// An item that keeps no lots still issues - and still costs - the old way.
  private async issueUnbatched(
    tx: Prisma.TransactionClient,
    companyId: string,
    userId: string,
    warehouse: { id: string | null; branchId: string },
    item: { id: string; code: string },
    quantity: Prisma.Decimal,
    input: IssueInput,
    today: Date,
  ) {
    const shelf = await this.shelf(tx, companyId, warehouse, item.id);
    const onHand = shelf.quantity;
    if (input.storageLocationId && warehouse.id) {
      await this.requireLocationForIssue(tx, companyId, warehouse.id, input.storageLocationId);
      const here = (
        await this.lotQuantitiesAt(tx, companyId, warehouse.id, item.id, input.storageLocationId)
      ).get('') ?? new Prisma.Decimal(0);
      if (here.lessThan(quantity)) {
        throw new BadRequestException({ code: 'LOT_LOCATION_SHORT', message: `الموقع المختار يحوي ${here.toFixed(MONEY_SCALE)} فقط من هذا الصنف. / ` +
            `The chosen location holds ${here.toFixed(MONEY_SCALE)} of this item, not ${quantity.toFixed(MONEY_SCALE)}.` });
      }
    }
    if (onHand.lessThan(quantity)) {
      throw new BadRequestException({ code: 'LOT_WAREHOUSE_SHORT', message: `مش ممكن نصرف: رصيد المخزن ${onHand.toFixed(MONEY_SCALE)} والمطلوب ${quantity.toFixed(MONEY_SCALE)}. ` +
          `قلّل الكمية أو اختار مخزن تاني. / Not enough stock in this warehouse.` });
    }
    const cost = issueAtAverage({ quantity: onHand, value: shelf.value }, quantity);
    await tx.stockMovement.create({
      data: {
        companyId,
        branchId: warehouse.branchId,
        warehouseId: warehouse.id,
        itemId: item.id,
        ...(input.sourceLineId ? ({ sourceLineId: input.sourceLineId } as object) : {}),
        storageLocationId: input.storageLocationId ?? null,
        movementDate: today,
        direction: StockDirection.OUT,
        quantity,
        unitCost: cost.unitCost.toDecimalPlaces(MONEY_SCALE),
        totalCost: cost.value.toDecimalPlaces(MONEY_SCALE),
        ...(input.movementUnits
          ? movementUnitSnapshot({
              enteredUnit: input.movementUnits.enteredUnit,
              enteredQuantity: input.movementUnits.enteredQuantity,
              unitFactor: input.movementUnits.unitFactor,
              baseUnitName: input.movementUnits.baseUnitName ?? 'unit',
              baseQuantity: quantity,
            })
          : {}),
        referenceType: input.referenceType ?? 'STOCK_ISSUE',
        referenceId: input.referenceId ?? item.id,
        referenceNumber: input.referenceNumber ?? null,
        createdBy: userId,
      },
    });
    await this.ledger.post(tx, {
      companyId,
      branchId: warehouse.branchId,
      warehouseId: warehouse.id,
      itemId: item.id,
      quantity: quantity.negated(),
      value: cost.value.toDecimalPlaces(MONEY_SCALE).negated(),
    });
    return {
      lots: [],
      quantity: quantity.toFixed(MONEY_SCALE),
      unitCost: cost.unitCost.toFixed(4),
      value: cost.value.toFixed(MONEY_SCALE),
      expiredQuantity: '0.0000',
    };
  }

  // ────────────────────────────────────────────────────────────── write-off

  /// Destroys a quantity from one lot, at that lot's cost, with the ledger.
  ///
  /// The lot is the only thing that may be written off: writing off "some
  /// stock" without naming which lot is how a discrepancy becomes invisible.
  /// The entry debits the inventory-difference account and credits stock, and
  /// the reason travels with it - a write-off without a reason is refused.
  async writeOff(
    companyId: string,
    userId: string,
    input: WriteOffInput,
    scope: WarehouseScope = null,
    costCenterId?: string | null,
  ) {
    const quantity = toDecimal(input.quantity);
    if (quantity.lessThanOrEqualTo(0)) {
      throw new BadRequestException({ code: 'LOT_WRITEOFF_QTY', message: 'كمية الإعدام يجب أن تكون أكبر من صفر. / The written-off quantity must be positive.' });
    }
    const reason = (input.reason ?? '').trim();
    if (reason.length < 3) {
      throw new BadRequestException({ code: 'LOT_WRITEOFF_REASON', message: 'سبب الإعدام مطلوب. / A reason is required to write stock off.' });
    }
    const warehouse = await this.requireWarehouse(companyId, input.warehouseId, scope);
    await this.requireItem(companyId, input.itemId);

    const batch = await this.prisma.itemBatch.findFirst({
      where: {
        id: input.batchId,
        companyId,
        warehouseId: warehouse.id,
        itemId: input.itemId,
        deletedAt: null,
      },
    });
    if (!batch) throw new NotFoundException({ code: 'BATCH_NOT_IN_WAREHOUSE', message: 'Batch not found in this warehouse' });
    if (batch.remainingQuantity.lessThan(quantity)) {
      throw new BadRequestException({ code: 'LOT_WRITEOFF_SHORT', message: `الدفعة تحتوي ${batch.remainingQuantity.toFixed(MONEY_SCALE)} فقط. / ` +
          `The lot holds ${batch.remainingQuantity.toFixed(MONEY_SCALE)}, not ${quantity.toFixed(MONEY_SCALE)}.` });
    }
    if (batch.status === 'WRITTEN_OFF') {
      throw new ConflictException({ code: 'LOT_ALREADY_WRITTEN_OFF', message: 'الدفعة تم إعدامها بالفعل. / This lot has already been written off.' });
    }
    let writeOffShelf: string | null = null;

    const date = input.documentDate ? dayOnly(input.documentDate) : companyTodayDate();

    return this.prisma.$transaction(async (tx) => {
      // Source availability is read and acted on under one lock per item and
      // warehouse, so two write-offs (or an issue) against the same shelf
      // cannot both pass the check and drive it negative.
      await this.lockItemStock(tx, warehouse.id, input.itemId);
        // Located stock may only be written off from a named shelf, and only up
        // to what that shelf holds of this lot.
        const lotShelves = await this.placedRows(tx, companyId, warehouse.id, input.itemId, batch.id);
        if (input.storageLocationId) {
          const here = lotShelves.find((r) => r.id === input.storageLocationId);
          const have = here?.quantity ?? new Prisma.Decimal(0);
          if (have.lessThan(quantity)) {
            throw new BadRequestException({
              code: 'WRITEOFF_LOCATION_SHORT',
              message:
                `الموقع المختار يحوي ${have.toFixed(MONEY_SCALE)} فقط من هذه الدفعة، والمطلوب ${quantity.toFixed(MONEY_SCALE)}. ` +
                'قلل الكمية أو اختر موقعًا آخر. / ' +
                `The chosen location holds ${have.toFixed(MONEY_SCALE)} of this lot, not ${quantity.toFixed(MONEY_SCALE)}. Reduce the quantity or choose another location.`,
              errors: { available: have.toFixed(MONEY_SCALE), quantity: quantity.toFixed(MONEY_SCALE) },
            });
          }
          writeOffShelf = input.storageLocationId;
        } else if (lotShelves.length) {
          const list = lotShelves.map((r) => `${r.code}: ${r.quantity.toFixed(MONEY_SCALE)}`);
          throw new BadRequestException({
            code: 'WRITEOFF_LOCATION_REQUIRED',
            message:
              `هذه الدفعة موزعة على مواقع (${list.join('، ')}). اختر الموقع الذي يُعدم منه ثم أعد المحاولة؛ بياناتك محفوظة. / ` +
              `This lot is stored on locations (${list.join(', ')}). Choose the location to write off from, then try again; what you entered is kept.`,
            errors: { locations: lotShelves.map((r) => ({ locationId: r.id, code: r.code, quantity: r.quantity.toFixed(MONEY_SCALE) })) },
          });
        }


      // The lot row is claimed before anything is posted: two simultaneous
      // write-offs of the last unit would otherwise both succeed.
      const claimed = await tx.itemBatch.updateMany({
        where: { id: batch.id, remainingQuantity: { gte: quantity }, status: { not: 'WRITTEN_OFF' } },
        data: {
          remainingQuantity: { decrement: quantity },
          ...(batch.remainingQuantity.equals(quantity) ? { status: 'WRITTEN_OFF' } : {}),
          updatedBy: userId,
        },
      });
      if (claimed.count !== 1) {
        throw new ConflictException({ code: 'LOT_CHANGED_WRITING_OFF', message: 'تم تعديل الدفعة أثناء الإعدام. أعد المحاولة. / The lot changed while it was being written off.' });
      }

      // The lot write-off keeps its own counter, and its visible prefix must
      // differ from the stock write-off document's WO: two independent
      // counters would otherwise both print WO-000001 for different records.
      const documentNumber = await this.numbers.next(tx, companyId, 'INVENTORY_WRITE_OFF', 'LWO');
      // Priced at what this shelf averages, exactly like an issue: a write-off
      // at the lot's own cost would take a different value from the shelf than
      // the units it removes, and the ledger could go negative while the
      // physical stock is zero.
      const writeOffShelfBalance = await this.shelf(tx, companyId, warehouse, batch.itemId);
      const atAverage = writeOffShelfBalance.quantity.greaterThanOrEqualTo(quantity)
        ? issueAtAverage({ quantity: writeOffShelfBalance.quantity, value: writeOffShelfBalance.value }, quantity)
        : null;
      const value = (atAverage ? atAverage.value : quantity.mul(batch.unitCost)).toDecimalPlaces(MONEY_SCALE);
      const writeOffUnitCost = atAverage ? atAverage.unitCost : batch.unitCost;

      await tx.stockMovement.create({
        data: {
          companyId,
          branchId: warehouse.branchId,
          warehouseId: warehouse.id,
          itemId: batch.itemId,
          batchId: batch.id,
          storageLocationId: writeOffShelf,
          movementDate: date,
          direction: StockDirection.OUT,
          quantity,
          unitCost: writeOffUnitCost,
          totalCost: value,
          referenceType: 'STOCK_WRITE_OFF',
          referenceId: batch.id,
          referenceNumber: documentNumber,
          notes: reason,
          createdBy: userId,
        },
      });
      if (writeOffShelf) await refreshLotPrimaryLocation(tx, companyId, batch.id, null);

      await this.ledger.post(tx, {
        companyId,
        branchId: warehouse.branchId,
        warehouseId: warehouse.id,
        itemId: batch.itemId,
        quantity: quantity.negated(),
        value: value.negated(),
      });

      const accounts = await this.accounts.resolve(tx, companyId, [
        'inventory',
        'inventoryDifference',
      ]);
      const journal = await this.posting.post(tx, {
        companyId,
        branchId: warehouse.branchId,
        userId,
        entryDate: date,
        description: `Write-off of lot ${batch.batchNumber}: ${reason}`,
        sourceType: 'INVENTORY_WRITE_OFF',
        sourceId: batch.id,
        sourceNumber: documentNumber,
        lines: [
          {
            accountId: accounts.inventoryDifference,
            debit: value,
            description: `Write-off ${batch.batchNumber}`,
            costCenterId: costCenterId ?? null,
          },
          {
            accountId: accounts.inventory,
            credit: value,
            description: `Write-off ${batch.batchNumber}`,
          },
        ],
      });

      const remaining = batch.remainingQuantity.minus(quantity);
      await tx.itemCostHistory.create({
        data: {
          companyId,
          branchId: warehouse.branchId,
          warehouseId: warehouse.id,
          itemId: batch.itemId,
          occurredAt: date,
          quantityIn: quantity.negated(),
          valueIn: value.negated(),
          quantityAfter: remaining,
          valueAfter: new Prisma.Decimal(0),
          unitCostAfter: batch.unitCost,
          sourceType: 'STOCK_WRITE_OFF',
          sourceId: batch.id,
          createdBy: userId,
        },
      });

      await this.auditInTx(tx, {
        companyId,
        userId,
        action: 'WRITE_OFF_BATCH',
        entity: 'item_batches',
        entityId: batch.id,
        before: { remaining: batch.remainingQuantity.toFixed(MONEY_SCALE) },
        after: {
          remaining: remaining.toFixed(MONEY_SCALE),
          value: value.toFixed(MONEY_SCALE),
          reason,
          documentNumber,
          journal: journal.entryNumber,
        },
      });

      return {
        batchId: batch.id,
        documentNumber,
        quantity: quantity.toFixed(MONEY_SCALE),
        value: value.toFixed(MONEY_SCALE),
        remaining: remaining.toFixed(MONEY_SCALE),
        journalEntryNumber: journal.entryNumber,
      };
    });
  }

  // ─────────────────────────────────────────────────────────────── transfers

  /// Moves a quantity of one lot to another warehouse, keeping its identity.
  ///
  /// The lot keeps its number, its dates and its own cost across the move -
  /// otherwise a transfer would launder an expiry date. The destination lot is
  /// the same lot seen from the other shelf: same number, same dates, and the
  /// value it arrived with.
  async transfer(
    companyId: string,
    userId: string,
    input: TransferInput,
    scope: WarehouseScope = null,
  ) {
    const quantity = toDecimal(input.quantity);
    if (quantity.lessThanOrEqualTo(0)) {
      throw new BadRequestException({ code: 'LOT_TRANSFER_QTY', message: 'كمية التحويل يجب أن تكون أكبر من صفر. / The transferred quantity must be positive.' });
    }
    if (input.fromWarehouseId === input.toWarehouseId) {
      throw new BadRequestException({ code: 'LOT_TRANSFER_SAME_WAREHOUSE', message: 'لا يمكن التحويل إلى نفس المخزن. / The source and destination warehouses are the same.' });
    }
    const from = await this.requireWarehouse(companyId, input.fromWarehouseId, scope);
    const to = await this.requireWarehouse(companyId, input.toWarehouseId, scope);
    if (from.branchId !== to.branchId) {
      throw new BadRequestException({ code: 'LOT_TRANSFER_OTHER_BRANCH', message: 'التحويل بين مخزنين في فرعين مختلفين غير مدعوم هنا؛ استخدم تحويل المخازن. / ' +
          'A move between two branches is a stock transfer document, not a lot transfer.' });
    }

    const batch = await this.prisma.itemBatch.findFirst({
      where: { id: input.batchId, companyId, warehouseId: from.id, deletedAt: null },
    });
    if (!batch) throw new NotFoundException({ code: 'BATCH_NOT_IN_SOURCE', message: 'Batch not found in the source warehouse' });
    if (batch.remainingQuantity.lessThan(quantity)) {
      throw new BadRequestException({ code: 'LOT_TRANSFER_SHORT', message: `الدفعة تحتوي ${batch.remainingQuantity.toFixed(MONEY_SCALE)} فقط. / ` +
          `The lot holds ${batch.remainingQuantity.toFixed(MONEY_SCALE)}.` });
    }

    const date = input.documentDate ? dayOnly(input.documentDate) : companyTodayDate();

    return this.prisma.$transaction(async (tx) => {
      // Both warehouses' item locks, in one fixed order, before anything is read.
      for (const key of [`${from.id}:${batch.itemId}`, `${to.id}:${batch.itemId}`].sort()) {
        const [w, i] = key.split(':');
        await this.lockItemStock(tx, w, i);
      }
      const fromShelf = input.fromStorageLocationId || null;
      if (fromShelf) {
        await this.requireLocationForIssue(tx, companyId, from.id, fromShelf);
        const here = (await this.lotQuantitiesAt(tx, companyId, from.id, batch.itemId, fromShelf)).get(batch.id) ?? new Prisma.Decimal(0);
        if (here.lessThan(quantity)) {
          throw new BadRequestException({
            code: 'TRANSFER_LOCATION_SHORT',
            message:
              `الموقع المختار يحوي ${here.toFixed(MONEY_SCALE)} فقط من هذه الدفعة والمطلوب ${quantity.toFixed(MONEY_SCALE)}. اختر موقعًا آخر أو قلل الكمية؛ بياناتك محفوظة. / ` +
              `The chosen location holds ${here.toFixed(MONEY_SCALE)} of this lot, not ${quantity.toFixed(MONEY_SCALE)}. Pick another location or lower the quantity; what you entered is kept.`,
            errors: { available: here.toFixed(MONEY_SCALE), quantity: quantity.toFixed(MONEY_SCALE) },
          });
        }
      } else {
        const placed = await this.placedRows(tx, companyId, from.id, batch.itemId, batch.id);
        if (placed.length) {
          const list = placed.map((r) => `${r.code}: ${r.quantity.toFixed(MONEY_SCALE)}`);
          throw new BadRequestException({
            code: 'TRANSFER_LOCATION_REQUIRED',
            message:
              `هذه الدفعة موزعة على مواقع (${list.join('، ')}). حدد الموقع الذي تخرج منه البضاعة ثم أعد التحويل؛ بياناتك محفوظة. / ` +
              `This lot is stored on locations (${list.join(', ')}). Choose the location the goods leave from, then transfer again; what you entered is kept.`,
            errors: { locations: placed.map((r) => ({ locationId: r.id, code: r.code, quantity: r.quantity.toFixed(MONEY_SCALE) })) },
          });
        }
      }
      const toShelf = input.toStorageLocationId || null;
      if (toShelf) {
        const target = await tx.storageLocation.findFirst({
          where: { id: toShelf, companyId, warehouseId: to.id, deletedAt: null, isActive: true },
          select: { id: true },
        });
        if (!target) {
          throw new BadRequestException({
            code: 'TRANSFER_TARGET_LOCATION_INVALID',
            message:
              'موقع الوجهة غير موجود أو غير مفعّل في المخزن المستلم. اختر موقعًا نشطًا من المخزن المستلم أو اتركه فارغًا؛ بياناتك محفوظة. / ' +
              'The destination location is not an active location of the receiving warehouse. Choose an active location there, or leave it empty; what you entered is kept.',
          });
        }
      }
      const claimed = await tx.itemBatch.updateMany({
        where: { id: batch.id, remainingQuantity: { gte: quantity } },
        data: { remainingQuantity: { decrement: quantity }, updatedBy: userId },
      });
      if (claimed.count !== 1) {
        throw new ConflictException({ code: 'LOT_CHANGED_TRANSFERRING', message: 'تم تعديل الدفعة أثناء التحويل. أعد المحاولة. / The lot changed during the transfer.' });
      }

      // A move between shelves must not launder a quality hold. Goods that are
      // quarantined or expired stay that way on the destination shelf; creating
      // the pair as OPEN silently released them for sale. CLOSED is the one
      // state that cannot travel - a closed lot is empty - so anything that
      // arrives is open by definition.
      // A lot emptied by this transfer is closed, not deleted: the history of
      // where the goods went is the point of a lot, but an empty lot left OPEN
      // shows in the lot list as a lot goods can still be received onto.
      await tx.$executeRaw(Prisma.sql`
        UPDATE "item_batches"
           SET "status" = 'CLOSED'
         WHERE "id" = ${batch.id}::uuid
           AND "remainingQuantity" = 0
           AND "status" <> 'WRITTEN_OFF'
      `);

      const sourceHold = batch.status === 'CLOSED' ? 'OPEN' : batch.status;
      // The lot is its number AND its dates. Two lots can carry the same
      // number in different warehouses with different expiries, and one of them
      // spoils first: merging them by number alone would quietly move the
      // arriving goods onto the other lot's expiry. The transfer document
      // matches number and expiry for the same reason.
      const destination = await tx.itemBatch.findFirst({
        where: {
          companyId,
          warehouseId: to.id,
          itemId: batch.itemId,
          batchNumber: batch.batchNumber,
          expiryDate: batch.expiryDate,
          deletedAt: null,
        },
      });
      let destinationId: string;
      if (destination) {
        await tx.itemBatch.updateMany({ where: { id: destination.id, status: 'CLOSED' }, data: { status: 'OPEN' } }); // goods arriving reopen an emptied lot
        await tx.itemBatch.update({
          where: { id: destination.id },
          data: {
            receivedQuantity: { increment: quantity },
            remainingQuantity: { increment: quantity },
            // What arrives keeps its cost: the lot averages the goods already
            // there with the goods that came in, weighted by quantity on hand.
            unitCost: movingAverage(
              { quantity: destination.remainingQuantity, value: destination.remainingQuantity.mul(destination.unitCost) },
              { quantity, value: quantity.mul(batch.unitCost) },
            ).unitCost.toDecimalPlaces(MONEY_SCALE),
            // Merging held goods into a lot that sits OPEN would release them,
            // so the destination copy takes the source state when it is held.
            ...(sourceHold !== 'OPEN' && destination.status === 'OPEN'
              ? { status: sourceHold }
              : {}),
            updatedBy: userId,
          },
        });
        destinationId = destination.id;
      } else {
        // The lot key is (warehouse, item, number): a same-number lot with a
        // different expiry cannot sit beside the arriving one, and merging
        // would move these goods onto the other lot's date. Refuse and say
        // why instead of dying on the unique index.
        const numberClash = await tx.itemBatch.findFirst({
          where: {
            companyId,
            warehouseId: to.id,
            itemId: batch.itemId,
            batchNumber: batch.batchNumber,
            deletedAt: null,
          },
          select: { expiryDate: true },
        });
        if (numberClash) {
          throw new ConflictException({
            code: 'LOT_NUMBER_EXPIRY_CONFLICT',
            message:
              `المخزن المستلم به دفعة بنفس الرقم ${batch.batchNumber} بتاريخ صلاحية مختلف؛ راجع الدفعتين وطابق البيانات أو استخدم رقم دفعة جديدًا. / ` +
              'The receiving warehouse already holds a lot with this number but a different expiry. Review the two lots and align their details, or receive under a new lot number.',
          });
        }
        const created = await tx.itemBatch.create({
          data: {
            companyId,
            branchId: to.branchId,
            warehouseId: to.id,
            itemId: batch.itemId,
            batchNumber: batch.batchNumber,
            productionDate: batch.productionDate,
            expiryDate: batch.expiryDate,
            receivedQuantity: quantity,
            remainingQuantity: quantity,
            unitCost: batch.unitCost,
            status: sourceHold,
            sourceType: 'BATCH_TRANSFER',
            sourceNumber: input.reason ?? null,
            createdBy: userId,
          },
        });
        destinationId = created.id;
      }

      // The goods leave at what the source shelf averages, like an issue, so the shelf's book and the lots
      // it holds cannot drift apart (a lot-cost transfer could take more value than the shelf had).
      const sourceShelfBalance = await this.shelf(tx, companyId, from, batch.itemId);
      const value = (sourceShelfBalance.quantity.greaterThanOrEqualTo(quantity)
        ? issueAtAverage({ quantity: sourceShelfBalance.quantity, value: sourceShelfBalance.value }, quantity).value
        : quantity.mul(batch.unitCost)
      ).toDecimalPlaces(MONEY_SCALE);
      for (const [warehouse, direction, batchId] of [
        [from, StockDirection.OUT, batch.id],
        [to, StockDirection.IN, destinationId],
      ] as const) {
        await tx.stockMovement.create({
          data: {
            companyId,
            branchId: warehouse.branchId,
            warehouseId: warehouse.id,
            itemId: batch.itemId,
            batchId,
            storageLocationId: direction === StockDirection.OUT ? fromShelf : toShelf,
            movementDate: date,
            direction,
            quantity,
            unitCost: batch.unitCost,
            totalCost: value,
            referenceType: direction === StockDirection.OUT ? 'BATCH_TRANSFER_OUT' : 'BATCH_TRANSFER_IN',
            referenceId: batch.id,
            referenceNumber: null,
            notes: input.reason ?? null,
            createdBy: userId,
          },
        });
      }

      await refreshLotPrimaryLocation(tx, companyId, batch.id, null);
      await refreshLotPrimaryLocation(tx, companyId, destinationId, null);

      // Both sides are in the same branch, so the branch book nets to zero
      // while each shelf's own average moves by exactly what the goods were
      // worth when they left. The destination re-averages from the value it
      // was handed, not from whatever its neighbour happened to pay.
      await this.ledger.post(tx, {
        companyId,
        branchId: from.branchId,
        warehouseId: from.id,
        itemId: batch.itemId,
        quantity: quantity.negated(),
        value: value.negated(),
      });
      await this.ledger.post(tx, {
        companyId,
        branchId: to.branchId,
        warehouseId: to.id,
        itemId: batch.itemId,
        quantity,
        value,
      });

      await this.auditInTx(tx, {
        companyId,
        userId,
        action: 'TRANSFER_BATCH',
        entity: 'item_batches',
        entityId: batch.id,
        after: {
          toWarehouseId: to.id,
          quantity: quantity.toFixed(MONEY_SCALE),
          value: value.toFixed(MONEY_SCALE),
          reason: input.reason ?? null,
        },
      });

      return {
        from: { warehouseId: from.id, batchId: batch.id },
        to: { warehouseId: to.id, batchId: destinationId },
        quantity: quantity.toFixed(MONEY_SCALE),
        value: value.toFixed(MONEY_SCALE),
      };
    });
  }

  // ───────────────────────────────────────────────────────────────── reports

  /// Lots by expiry band, with the value at risk.
  async expiryReport(
    companyId: string,
    query: {
      band?: string;
      warehouseId?: string;
      itemId?: string;
      categoryId?: string;
      asOf?: string;
      days?: string;
    } = {},
    scope: WarehouseScope = null,
    warehouseIds?: string[],
  ) {
    const asOf = query.asOf ? dayOnly(query.asOf) : companyTodayDate();
    const days = query.days ? normalizeExpiryDays(String(query.days).split(',')) : [7, 30, 60, 90];
    const horizon = Math.max(...days, 0);
    const where: Prisma.ItemBatchWhereInput = {
      companyId,
      deletedAt: null,
      remainingQuantity: { gt: 0 },
      expiryDate: { not: null },
      status: { notIn: ['WRITTEN_OFF', 'CLOSED'] },
    };
    if (warehouseIds !== undefined || query.warehouseId) {
      const allowed = warehouseIds === undefined ? undefined : warehouseIds;
      where.warehouseId = {
        in: allowed === undefined
          ? [query.warehouseId!]
          : query.warehouseId
            ? allowed.filter((id) => id === query.warehouseId)
            : allowed,
      };
    }
    if (query.itemId) where.itemId = query.itemId;
    if (query.categoryId) where.item = { categoryId: query.categoryId };
    if (scope !== null) where.warehouse = { branchId: { in: scope } };

    const rows = await this.prisma.itemBatch.findMany({
      where,
      orderBy: [{ expiryDate: 'asc' }, { batchNumber: 'asc' }],
      take: 5000,
      include: {
        item: {
          select: {
            code: true,
            nameEn: true,
            nameAr: true,
            unit: true,
            category: { select: { nameEn: true, nameAr: true } },
          },
        },
        warehouse: { select: { code: true, nameEn: true, nameAr: true } },
      },
    });

    const buckets: Record<string, { count: number; quantity: Prisma.Decimal; value: Prisma.Decimal }> = {
      EXPIRED: { count: 0, quantity: new Prisma.Decimal(0), value: new Prisma.Decimal(0) },
      TODAY: { count: 0, quantity: new Prisma.Decimal(0), value: new Prisma.Decimal(0) },
      IN_7: { count: 0, quantity: new Prisma.Decimal(0), value: new Prisma.Decimal(0) },
      IN_30: { count: 0, quantity: new Prisma.Decimal(0), value: new Prisma.Decimal(0) },
      IN_60: { count: 0, quantity: new Prisma.Decimal(0), value: new Prisma.Decimal(0) },
      IN_90: { count: 0, quantity: new Prisma.Decimal(0), value: new Prisma.Decimal(0) },
      LATER: { count: 0, quantity: new Prisma.Decimal(0), value: new Prisma.Decimal(0) },
    };

    const items = rows
      .map((row) => {
        const band = expiryBand(row.expiryDate, asOf);
        const value = row.remainingQuantity.mul(row.unitCost).toDecimalPlaces(MONEY_SCALE);
        buckets[band].count += 1;
        buckets[band].quantity = buckets[band].quantity.plus(row.remainingQuantity);
        buckets[band].value = buckets[band].value.plus(value);
        return {
          id: row.id,
          batchNumber: row.batchNumber,
          itemCode: row.item.code,
          itemNameEn: row.item.nameEn,
          itemNameAr: row.item.nameAr,
          categoryEn: row.item.category?.nameEn ?? null,
          categoryAr: row.item.category?.nameAr ?? null,
          warehouseCode: row.warehouse.code,
          warehouseNameEn: row.warehouse.nameEn,
          expiryDate: row.expiryDate,
          productionDate: row.productionDate,
          daysToExpiry: daysUntil(row.expiryDate!, asOf),
          band,
          quantity: row.remainingQuantity.toFixed(MONEY_SCALE),
          unitCost: row.unitCost.toFixed(MONEY_SCALE),
          value: value.toFixed(MONEY_SCALE),
          status: row.status,
        };
      })
      .filter((row) => {
        if (!query.band) return row.daysToExpiry <= horizon || query.band === 'EXPIRED';
        if (query.band.toUpperCase() === 'EXPIRED') return row.daysToExpiry < 0;
        return row.band === query.band.toUpperCase();
      });

    return {
      asOf: asOf.toISOString().slice(0, 10),
      days,
      buckets: Object.fromEntries(
        Object.entries(buckets).map(([band, value]) => [
          band,
          {
            count: value.count,
            quantity: value.quantity.toFixed(MONEY_SCALE),
            value: value.value.toFixed(MONEY_SCALE),
          },
        ]),
      ),
      // The number a manager asks for: how much money is at risk right now.
      atRisk: buckets.EXPIRED.value
        .plus(buckets.TODAY.value)
        .plus(buckets.IN_7.value)
        .toDecimalPlaces(MONEY_SCALE)
        .toFixed(MONEY_SCALE),
      items,
    };
  }

  /// The expiry screen's feed: one row per live lot, grouped the three ways a
  /// person acts on it.
  ///
  /// `expiryReport` above answers "how much is at risk, by band" and stops at
  /// the announcement horizon. This answers "which lots, and where are they",
  /// from the same `itemBatch` rows, the same `expiryBand` bands and the same
  /// warehouse/scope filters - so the screen and the report can never disagree
  /// about what is expiring.
  ///
  /// It deliberately does not reuse `list()`: that one hides empty lots and
  /// asks for a page, while this one has to add each lot's shelf, which is a
  /// separate table. Reading it here keeps `list()`'s contract intact.
  async expiryAlerts(
    companyId: string,
    query: {
      warehouseId?: string;
      itemId?: string;
      asOf?: string;
      days?: string;
    } = {},
    scope: WarehouseScope = null,
    warehouseIds?: string[],
  ) {
    const asOf = query.asOf ? dayOnly(query.asOf) : companyTodayDate();
    const days = query.days ? normalizeExpiryDays(String(query.days).split(',')) : [7, 30, 60, 90];
    const horizon = Math.max(...days, 0);

    const where: Prisma.ItemBatchWhereInput = {
      companyId,
      deletedAt: null,
      // An emptied lot is history. Nothing to sell, nothing to warn about.
      remainingQuantity: { gt: 0 },
      expiryDate: { not: null },
      status: { notIn: ['WRITTEN_OFF', 'CLOSED'] },
    };
    if (warehouseIds !== undefined || query.warehouseId) {
      const allowed = warehouseIds === undefined ? undefined : warehouseIds;
      where.warehouseId = {
        in:
          allowed === undefined
            ? [query.warehouseId!]
            : query.warehouseId
              ? allowed.filter((id) => id === query.warehouseId)
              : allowed,
      };
    }
    if (query.itemId) where.itemId = query.itemId;
    if (scope !== null) where.warehouse = { branchId: { in: scope } };

    const rows = await this.prisma.itemBatch.findMany({
      where,
      orderBy: [{ expiryDate: 'asc' }, { batchNumber: 'asc' }],
      take: 5000,
      include: {
        item: { select: { id: true, code: true, nameEn: true, nameAr: true, unit: true } },
        warehouse: { select: { id: true, code: true, nameEn: true, nameAr: true } },
      },
    });

    // The shelf is a plain column without a relation, so Prisma cannot join
    // it. One query for the distinct ids on the page, like `list()` does.
    const locationIds = [
      ...new Set(rows.map((row) => row.storageLocationId).filter((id): id is string => !!id)),
    ];
    const locations = locationIds.length
      ? await this.prisma.storageLocation.findMany({
          where: { id: { in: locationIds }, companyId },
          select: { id: true, code: true, nameEn: true, nameAr: true },
        })
      : [];
    const byId = new Map(locations.map((location) => [location.id, location]));

    const feed = rows.map((row) => {
      const band = expiryBand(row.expiryDate, asOf);
      const daysToExpiry = daysUntil(row.expiryDate!, asOf);
      const group = band === 'EXPIRED' ? 'EXPIRED' : band === 'LATER' ? 'VALID' : 'EXPIRING_SOON';
      const location = row.storageLocationId ? (byId.get(row.storageLocationId) ?? null) : null;
      return {
        id: row.id,
        batchNumber: row.batchNumber,
        itemId: row.item.id,
        itemCode: row.item.code,
        itemNameEn: row.item.nameEn,
        itemNameAr: row.item.nameAr,
        unit: row.item.unit,
        warehouseId: row.warehouse.id,
        warehouseCode: row.warehouse.code,
        warehouseNameEn: row.warehouse.nameEn,
        warehouseNameAr: row.warehouse.nameAr,
        storageLocation: location
          ? {
              id: location.id,
              code: location.code,
              nameEn: location.nameEn,
              nameAr: location.nameAr,
            }
          : null,
        productionDate: row.productionDate,
        expiryDate: row.expiryDate,
        daysToExpiry,
        band,
        group,
        status: row.status,
        quantity: row.remainingQuantity.toFixed(MONEY_SCALE),
        unitCost: row.unitCost.toFixed(MONEY_SCALE),
        value: row.remainingQuantity.mul(row.unitCost).toDecimalPlaces(MONEY_SCALE).toFixed(MONEY_SCALE),
      };
    });

    const countOf = (group: string) => feed.filter((row) => row.group === group).length;
    return {
      asOf: asOf.toISOString().slice(0, 10),
      days,
      // The horizon the "expiring soon" tab uses, so the screen can say it.
      horizonDays: horizon,
      counts: {
        expired: countOf('EXPIRED'),
        expiringSoon: countOf('EXPIRING_SOON'),
        valid: countOf('VALID'),
        total: feed.length,
      },
      items: feed,
    };
  }

  /// Which alert stands against which lot, for the screen's status column.
  ///
  /// Read from the notification centre rather than guessed from `daysToExpiry`:
  /// the scanner decides what was raised, whether it is still open, and how
  /// many times it has been asked. A screen that recomputed the answer would
  /// eventually disagree with the centre, which is the one thing an alert list
  /// must never do.
  async expiryAlertStates(
    companyId: string,
    batchIds: string[],
  ): Promise<Map<string, { status: string; severity: string; raisedCount: number; lastRaisedAt: Date | null }>> {
    if (batchIds.length === 0) return new Map();
    const rows = await this.prisma.notification.findMany({
      where: {
        companyId,
        entityType: 'ItemBatch',
        entityId: { in: batchIds },
        type: { in: [STOCK_EXPIRED, STOCK_EXPIRY_SOON, STOCK_EXPIRED_WRITE_OFF_PENDING] },
      },
      orderBy: { severityRank: 'desc' },
      select: {
        entityId: true,
        type: true,
        status: true,
        severity: true,
        severityRank: true,
        raisedCount: true,
        lastRaisedAt: true,
      },
    });
    // The loudest alert wins, and it is chosen here rather than left to the
    // database's ordering: "which warning does this lot show" is a fact about
    // the alerts, and reading it off an `orderBy` would silently change the
    // answer the day a caller adds another sort key.
    const rank = (row: { severityRank: number; status: string }) =>
      // An open alert outranks a read one of the same severity: it is the one
      // still asking for something.
      row.severityRank * 2 + (row.status === 'OPEN' ? 1 : 0);
    const byBatch = new Map<
      string,
      { status: string; severity: string; raisedCount: number; lastRaisedAt: Date | null; type: string }
    >();
    for (const row of rows) {
      if (!row.entityId) continue;
      const current = byBatch.get(row.entityId);
      const best = current
        ? rank({ severityRank: SEVERITY_RANK[current.severity] ?? 1, status: current.status })
        : -1;
      if (current && rank(row) <= best) continue;
      byBatch.set(row.entityId, {
        type: row.type,
        status: row.status,
        severity: row.severity,
        raisedCount: row.raisedCount,
        lastRaisedAt: row.lastRaisedAt,
      });
    }
    return byBatch;
  }

  // ───────────────────────────────────────────────────────────────── helpers

  private async requireWarehouse(
    companyId: string,
    warehouseId: string,
    scope: WarehouseScope,
  ) {
    const warehouse = await this.prisma.warehouse.findFirst({
      where: { id: warehouseId, companyId, deletedAt: null, isActive: true },
      select: { id: true, branchId: true, code: true, kind: true, parentId: true },
    });
    if (!warehouse) throw new NotFoundException({ code: 'WAREHOUSE_NOT_FOUND', message: 'Warehouse not found' });
    if (scope !== null && !scope.includes(warehouse.branchId)) {
      throw new ForbiddenException({ code: 'LOT_WAREHOUSE_OTHER_BRANCH', message: 'هذا المخزن يخص فرعًا غير مسند إليك. / This warehouse belongs to a branch you are not assigned to.' });
    }
    return warehouse;
  }

  async requireItem(companyId: string, itemId: string): Promise<BatchPolicyItem & { isStockTracked: boolean }> {
    const item = await this.prisma.item.findFirst({
      where: { id: itemId, companyId, deletedAt: null },
      select: {
        id: true,
        code: true,
        unit: true,
        isStockTracked: true,
        requiresBatch: true,
        requiresProductionDate: true,
        requiresExpiryDate: true,
        useFefo: true,
        allowExpiredIssue: true,
        expiredIssueNeedsApproval: true,
      },
    });
    if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND', message: 'Item not found' });
    if (!item.isStockTracked) {
      throw new BadRequestException({ code: 'BATCH_ITEM_NOT_TRACKED', message: `الصنف ${item.code} غير مخزني. / Item ${item.code} is not stock-tracked.`, params: { code: item.code } });
    }
    return item;
  }

  /// Serialises writers that read a shelf's quantity and then act on it.
  /// Held until the surrounding transaction ends.
  private async lockItemStock(tx: Prisma.TransactionClient, warehouseId: string, itemId: string) {
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${warehouseId}:${itemId}`}, 0))`,
    );
  }

  /// Takes the per-item locks of a multi-item document in one fixed order
  /// (sorted by key), so two documents that list the same items in opposite
  /// order queue instead of deadlocking. Call it before any single-item lock
  /// or stock row lock of the same transaction. Same key as lockItemStock.
  async lockItemsStock(tx: Prisma.TransactionClient, warehouseId: string, itemIds: string[]) {
    for (const id of [...new Set(itemIds)].sort()) {
      await this.lockItemStock(tx, warehouseId, id);
    }
  }

  /// Shelves holding stock of an item (or of one lot), from the movement
  /// ledger. Only positive balances are returned.
  private async placedRows(
    tx: Prisma.TransactionClient,
    companyId: string,
    warehouseId: string,
    itemId: string,
    batchId?: string,
  ) {
    const rows = await tx.$queryRaw<Array<{ id: string; code: string; quantity: Prisma.Decimal }>>(Prisma.sql`
      SELECT l."id" AS "id", l."code" AS "code",
             SUM(CASE WHEN m."direction" = 'IN' THEN m."quantity" ELSE -m."quantity" END) AS "quantity"
        FROM "stock_movements" m
        JOIN "storage_locations" l ON l."id" = m."storageLocationId"
       WHERE m."companyId" = ${companyId}::uuid
         AND m."warehouseId" = ${warehouseId}::uuid
         AND m."itemId" = ${itemId}::uuid
         ${batchId ? Prisma.sql`AND m."batchId" = ${batchId}::uuid` : Prisma.empty}
       GROUP BY l."id", l."code"
       HAVING SUM(CASE WHEN m."direction" = 'IN' THEN m."quantity" ELSE -m."quantity" END) > 0
       ORDER BY l."code"
    `);
    return rows.map((r) => ({ id: r.id, code: r.code, quantity: new Prisma.Decimal(r.quantity) }));
  }

  /// Located stock may not leave without naming the shelf. An item that is
  /// entirely unlocated keeps the old behaviour.
  private async assertNoLocatedStock(
    tx: Prisma.TransactionClient,
    companyId: string,
    warehouseId: string,
    item: { id: string; code?: string },
  ) {
    const rows = await this.placedRows(tx, companyId, warehouseId, item.id);
    if (!rows.length) return;
    const list = rows.map((r) => `${r.code}: ${r.quantity.toFixed(MONEY_SCALE)}`);
    throw new BadRequestException({
      code: 'ISSUE_LOCATION_REQUIRED',
      message:
        `الصنف ${item.code ?? ''} له رصيد موزع على مواقع (${list.join('، ')}). حدد الموقع (أو عدة مواقع بكميات) ثم أعد الصرف؛ بياناتك محفوظة في الشاشة. / ` +
        `Item ${item.code ?? ''} is stored on locations (${list.join(', ')}). Choose the location, or several locations with quantities, then issue again; what you entered is kept on screen.`,
      errors: {
        itemCode: (item.code ?? '').slice(0, 64),
        locations: rows.map((r) => ({ locationId: r.id, code: r.code, quantity: r.quantity.toFixed(MONEY_SCALE) })),
      },
    });
  }

  private normalizeIssueSlices(input: IssueInput, quantity: Prisma.Decimal, itemCode: string) {
    if (input.storageLocationId) {
      throw new BadRequestException({
        code: 'ISSUE_LOCATION_AMBIGUOUS',
        message:
          'أرسل موقعًا واحدًا أو توزيعًا على مواقع، وليس الاثنين. / Send either one location or a split over locations, not both.',
        errors: { itemCode: itemCode.slice(0, 64) },
      });
    }
    const seen = new Set<string>();
    let sum = new Prisma.Decimal(0);
    const slices = (input.locationAllocations ?? []).map((row, i) => {
      const q = toDecimal(row.quantity);
      if (!row.storageLocationId || q.lessThanOrEqualTo(0)) {
        throw new BadRequestException({
          code: 'ISSUE_ALLOCATION_INVALID',
          message:
            `الصف ${i + 1}: اختر موقعًا وكمية أكبر من صفر. / Row ${i + 1}: choose a location and a quantity above zero.`,
          errors: { row: String(i + 1) },
        });
      }
      if (seen.has(row.storageLocationId)) {
        throw new BadRequestException({
          code: 'ISSUE_ALLOCATION_DUPLICATE',
          message:
            `الصف ${i + 1}: هذا الموقع مذكور مرتين. ادمج الكميتين في صف واحد. / Row ${i + 1}: this location appears twice. Merge the two quantities into one row.`,
          errors: { row: String(i + 1) },
        });
      }
      seen.add(row.storageLocationId);
      sum = sum.plus(q);
      return { storageLocationId: row.storageLocationId, quantity: q };
    });
    if (!sum.equals(quantity)) {
      throw new BadRequestException({
        code: 'ISSUE_ALLOCATION_SUM',
        message:
          `مجموع الكميات الموزعة ${sum.toFixed(MONEY_SCALE)} لا يساوي كمية الصرف ${quantity.toFixed(MONEY_SCALE)}. عدّل الكميات حتى تتطابق. / ` +
          `The split adds up to ${sum.toFixed(MONEY_SCALE)} but the issued quantity is ${quantity.toFixed(MONEY_SCALE)}. Adjust the rows so they match.`,
        errors: { allocated: sum.toFixed(MONEY_SCALE), quantity: quantity.toFixed(MONEY_SCALE) },
      });
    }
    return slices;
  }

  /// An issue may leave an inactive shelf (the goods are still on it), but
  /// never a shelf of another warehouse.
  private async requireLocationForIssue(
    tx: Prisma.TransactionClient,
    companyId: string,
    warehouseId: string,
    locationId: string,
  ) {
    const location = await tx.storageLocation.findFirst({
      where: { id: locationId, companyId, warehouseId, deletedAt: null },
      select: { id: true },
    });
    if (!location) {
      throw new BadRequestException({ code: 'LOCATION_NOT_IN_WAREHOUSE', message: 'موقع التخزين غير موجود في هذا المخزن. / The storage location is not in this warehouse.' });
    }
  }

  /// What one shelf holds of one item, by lot, from the movement ledger.
  /// Movements with no lot are keyed by the empty string.
  private async lotQuantitiesAt(
    tx: Prisma.TransactionClient,
    companyId: string,
    warehouseId: string,
    itemId: string,
    locationId: string,
  ) {
    const rows = await tx.$queryRaw<Array<{ batchId: string | null; quantity: Prisma.Decimal | null }>>(
      Prisma.sql`
        SELECT "batchId",
               SUM(CASE WHEN "direction" = 'IN' THEN "quantity" ELSE -"quantity" END) AS "quantity"
          FROM "stock_movements"
         WHERE "companyId" = ${companyId}::uuid
           AND "warehouseId" = ${warehouseId}::uuid
           AND "itemId" = ${itemId}::uuid
           AND "storageLocationId" = ${locationId}::uuid
         GROUP BY "batchId"
      `,
    );
    return new Map(rows.map((r) => [r.batchId ?? '', new Prisma.Decimal(r.quantity ?? 0)]));
  }

  private async requireLocation(companyId: string, warehouseId: string, locationId: string) {
    const location = await this.prisma.storageLocation.findFirst({
      where: { id: locationId, companyId, warehouseId, deletedAt: null, isActive: true },
      select: { id: true },
    });
    if (!location) {
      throw new BadRequestException({ code: 'LOCATION_NOT_IN_WAREHOUSE', message: 'موقع التخزين غير موجود في هذا المخزن. / The storage location is not in this warehouse.' });
    }
    return location;
  }

  /// One shelf's position, locked for the rest of the transaction.
  ///
  /// This is the number an issue is priced at and the number a receipt
  /// re-averages, so it has to come from the warehouse's own book rather than
  /// from a branch total that averages every shelf together.
  private async shelf(
    tx: Prisma.TransactionClient,
    companyId: string,
    warehouse: { id: string | null; branchId: string },
    itemId: string,
  ) {
    return this.ledger.position(
      tx,
      {
        companyId,
        branchId: warehouse.branchId,
        warehouseId: warehouse.id,
        itemId,
      },
      { forUpdate: true },
    );
  }
}
