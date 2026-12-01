import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { dayInZone } from '../../common/time/company-today';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma, StockDocumentKind } from '@prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import {
  ApprovalActor,
  ApprovalsService,
} from '../../common/approvals/approvals.service';
import { ApprovalChain } from '../../common/approvals/approval-chain';
import { CompanySettingsService } from '../../common/settings/company-settings.module';
import { StockDocumentsService } from './stock-documents.service';
import { resolveUnitSelection } from '../../common/units/unit-math';
import { NotificationsService } from '../notifications/notifications.service';
import {
  DOCUMENT_APPROVED,
  DOCUMENT_REJECTED,
  STOCK_TRANSFER_APPROVAL_REQUIRED,
  STOCK_TRANSFER_CLOSE_REQUIRED,
  STOCK_TRANSFER_DISPATCH_REQUIRED,
  STOCK_TRANSFER_RECEIPT_REQUIRED,
  STOCK_TRANSFER_RECEIVED,
  STOCK_TRANSFER_LEVEL_PENDING,
  STOCK_TRANSFER_RETURNED,
  STOCK_TRANSFER_REVIEW_REQUIRED,
  STOCK_TRANSFER_SETTLEMENT_APPROVAL_REQUIRED,
  dedupeKey,
} from '../notifications/notification-kinds';

const MONEY_SCALE = 4;

type LineInput = { itemId: string; quantity: string | number; unitId?: string; unitName?: string; batchId?: string; sourceStorageLocationId?: string; toStorageLocationId?: string; notes?: string };
type StageLineInput = { lineId: string; quantity: string | number; notes?: string };

@Injectable()
export class StockTransfersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly documents: StockDocumentsService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly approvals: ApprovalsService,
    private readonly settings?: CompanySettingsService,
  ) {}

  /// Segregation of duties is a company setting, and the default (legacy)
  /// transfer chain honours it exactly the way vouchers, write-offs and count
  /// approvals do: with the setting off a one-person company submits, reviews
  /// and approves its own transfer; with it on, the three acts need different
  /// people. A configured approval chain always decides for itself.
  private async segregates(companyId: string): Promise<boolean> {
    if (!this.settings) return true;
    return (await this.settings.get(companyId)).segregationOfDuties;
  }

  /** Dispatch, receipt and return are posted on the day they actually happen (never before the
   * planned date), so a late receipt is not backdated into a period that may already be closed. */
  private postingDay(planned: Date): string {
    const plannedStr = planned.toISOString().slice(0, 10);
    // Today by the company clock (Cairo), not UTC: between 00:00 and 02:00 the UTC day is still
    // yesterday and the posting would land on a day that may already be closed.
    const todayStr = dayInZone(null);
    return plannedStr > todayStr ? plannedStr : todayStr;
  }

  /// The audit row is written in the same transaction as the change it records,
  /// so a lost or failed audit write rolls the change back instead of leaving
  /// stock that moved with no trace.
  private async auditInTx(input: Parameters<AuditService['record']>[0], tx: Prisma.TransactionClient): Promise<void> {
    const audit = this.audit as unknown as { recordRequired?: (i: unknown, t: unknown) => Promise<void>; record: (i: unknown) => Promise<void> };
    if (typeof audit.recordRequired === 'function') return audit.recordRequired(input, tx);
    return audit.record(input);
  }

  async list(companyId: string, query: { status?: string; q?: string; sourceWarehouseId?: string; destinationWarehouseId?: string } = {}) {
    const where: Prisma.StockTransferWhereInput = { companyId };
    if (query.status) where.status = query.status.toUpperCase();
    if (query.sourceWarehouseId) where.sourceWarehouseId = query.sourceWarehouseId;
    if (query.destinationWarehouseId) where.destinationWarehouseId = query.destinationWarehouseId;
    if (query.q?.trim()) where.OR = [
      { documentNumber: { contains: query.q.trim(), mode: 'insensitive' } },
      { reason: { contains: query.q.trim(), mode: 'insensitive' } },
    ];
    return this.prisma.stockTransfer.findMany({
      where, orderBy: [{ transferDate: 'desc' }, { documentNumber: 'desc' }],
      include: { lines: { include: { item: { select: { code: true, nameEn: true, nameAr: true, unit: true } } } },
        sourceWarehouse: { select: { id: true, code: true, nameEn: true, nameAr: true } },
        destinationWarehouse: { select: { id: true, code: true, nameEn: true, nameAr: true } } },
    });
  }

  async findOne(companyId: string, id: string) {
    const transfer = await this.prisma.stockTransfer.findFirst({
      where: { id, companyId },
      include: { lines: { orderBy: { lineNumber: 'asc' }, include: {
        item: { select: { id: true, code: true, nameEn: true, nameAr: true, unit: true, barcode: true } },
        sourceBatch: { select: { id: true, batchNumber: true, productionDate: true, expiryDate: true } },
        transitBatch: { select: { id: true, batchNumber: true, productionDate: true, expiryDate: true } },
      } }, actions: { orderBy: { createdAt: 'asc' } },
        sourceWarehouse: { select: { id: true, code: true, nameEn: true, nameAr: true } },
        destinationWarehouse: { select: { id: true, code: true, nameEn: true, nameAr: true } } },
    });
    if (!transfer) throw new NotFoundException({ code: 'STOCK_TRANSFER_NOT_FOUND', message: 'Stock transfer not found' });
    return transfer;
  }

  async create(companyId: string, userId: string, input: {
    sourceWarehouseId: string; destinationWarehouseId: string; transferDate: string; reason: string;
    notes?: string; idempotencyKey: string; lines: LineInput[];
  }, allowedBranches: string[] | null = null) {
    const key = this.key(input.idempotencyKey);
    const reason = String(input.reason ?? '').trim();
    if (!reason) throw new BadRequestException({ code: 'STOCKXFER_REASON_REQUIRED', message: 'A transfer reason is required' });
    if (!Array.isArray(input.lines) || input.lines.length === 0 || input.lines.length > 500) throw new BadRequestException({ code: 'STOCKXFER_LINE_COUNT', message: 'A transfer needs 1 to 500 lines' });
    const date = this.day(input.transferDate);
    const hash = this.hash({ ...input, idempotencyKey: key });
    const result = await this.prisma.$transaction(async tx => {
      // The lock function returns void, which the typed query API cannot
      // deserialize: every transfer creation answered 500 until this was run
      // as a statement whose result is discarded. The lock itself is held
      // until the transaction ends, which is the whole point of it.
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`stock-transfer-create:${companyId}:${key}`}, 0))`);
      const prior = await tx.stockTransfer.findFirst({ where: { companyId, idempotencyKey: key } });
      if (prior) {
        const recorded = await tx.stockTransferAction.findFirst({ where: { transferId: prior.id, requestKey: `CREATE:${key}` } });
        if (!recorded || recorded.requestHash !== hash) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED_TRANSFER', message: 'The idempotency key belongs to a different transfer request' });
        return prior.id;
      }
      const [source, destination] = await Promise.all([
        tx.warehouse.findFirst({ where: { id: input.sourceWarehouseId, companyId, deletedAt: null, isActive: true, isTransit: false }, include: { branch: { select: { id: true } } } }),
        tx.warehouse.findFirst({ where: { id: input.destinationWarehouseId, companyId, deletedAt: null, isActive: true, isTransit: false }, include: { branch: { select: { id: true } } } }),
      ]);
      if (!source || !destination) throw new BadRequestException({ code: 'STOCKXFER_WAREHOUSE_INVALID', message: 'Source and destination warehouses must be active warehouses in this company' });
      if (allowedBranches && (!allowedBranches.includes(source.branch.id) || !allowedBranches.includes(destination.branch.id))) throw new NotFoundException({ code: 'WAREHOUSE_NOT_FOUND', message: 'Warehouse not found' });
      if (source.id === destination.id) throw new BadRequestException({ code: 'STOCKXFER_SAME_WAREHOUSE', message: 'Choose two different warehouses' });
      const normalized = [] as Array<{ itemId: string; quantity: Prisma.Decimal; enteredQuantity: Prisma.Decimal; unitFactor: Prisma.Decimal; batchId: string | null; unitName: string; sourceShelfId: string | null; toShelfId: string | null; notes: string | null }>;
      for (const [idx, line] of input.lines.entries()) {
        const quantity = this.positive(line.quantity, `Line ${idx + 1} quantity`);
        const item = await tx.item.findFirst({ where: { id: line.itemId, companyId, deletedAt: null, isActive: true }, include: { units: true } });
        if (!item?.isStockTracked) throw new BadRequestException({ code: 'STOCKXFER_LINE_NOT_TRACKED', message: `Line ${idx + 1}: item is not a stock-tracked item` });
        // The shared unit rule: unknown or inactive unit, a unit not allowed for
        // stock documents, a fraction of a whole-units-only unit, and a quantity
        // that does not convert exactly are all refused here, as on every other
        // stock document.
        const resolved = resolveUnitSelection({
          lineLabel: `Line ${idx + 1}`,
          requestedUnitId: line.unitId,
          requestedUnitName: line.unitName,
          enteredQuantity: quantity,
          baseUnitName: item.unit,
          units: item.units as never,
          purpose: 'stock',
        });
        const unitFactor = resolved.snapshot.unitFactor ?? new Prisma.Decimal(1);
        const baseQuantity = resolved.baseQuantity;
        const selectedUnit = { unit: resolved.snapshot.unitName ?? item.unit };
        let batchId: string | null = null;
        if (line.batchId) {
          const batch = await tx.itemBatch.findFirst({ where: { id: line.batchId, companyId, itemId: item.id, warehouseId: source.id, deletedAt: null, remainingQuantity: { gte: baseQuantity } } });
          if (!batch) throw new BadRequestException({ code: 'STOCKXFER_LINE_LOT_UNAVAILABLE', message: `Line ${idx + 1}: source lot is unavailable or has insufficient quantity` });
          batchId = batch.id;
        } else if (item.requiresBatch) throw new BadRequestException({ code: 'STOCKXFER_LINE_LOT_REQUIRED', message: `Line ${idx + 1}: choose a source lot for this batch-controlled item` });
        // A shelf belongs to exactly one warehouse: the source shelf must sit
        // in the source warehouse and the put-away shelf in the destination,
        // or the dispatch would name a shelf the warehouse does not have.
        let sourceShelfId: string | null = null;
        if (line.sourceStorageLocationId) {
          const shelf = await tx.storageLocation.findFirst({ where: { id: line.sourceStorageLocationId, companyId, warehouseId: source.id, deletedAt: null, isActive: true } });
          if (!shelf) throw new BadRequestException({ code: 'STOCKXFER_LINE_SHELF_INVALID', message: `Line ${idx + 1}: the source location is not an active location of the source warehouse` });
          sourceShelfId = shelf.id;
        }
        let toShelfId: string | null = null;
        if (line.toStorageLocationId) {
          const shelf = await tx.storageLocation.findFirst({ where: { id: line.toStorageLocationId, companyId, warehouseId: destination.id, deletedAt: null, isActive: true } });
          if (!shelf) throw new BadRequestException({ code: 'STOCKXFER_LINE_SHELF_INVALID', message: `Line ${idx + 1}: the destination location is not an active location of the destination warehouse` });
          toShelfId = shelf.id;
        }
        normalized.push({ itemId: item.id, quantity: baseQuantity, enteredQuantity: quantity, unitFactor, batchId, unitName: selectedUnit?.unit ?? item.unit, sourceShelfId, toShelfId, notes: line.notes?.trim() || null });
      }
      const number = `TR-${date.toISOString().slice(0,10).replaceAll('-', '')}-${randomSuffix()}`;
      const transfer = await tx.stockTransfer.create({ data: {
        companyId, sourceBranchId: source.branch.id, destinationBranchId: destination.branch.id,
        sourceWarehouseId: source.id, destinationWarehouseId: destination.id,
        documentNumber: number, transferDate: date, reason, notes: input.notes?.trim() || null,
        createdBy: userId, idempotencyKey: key,
        lines: { create: normalized.map((line, i) => ({ lineNumber: i + 1, itemId: line.itemId,
          requestedQuantity: line.quantity, sourceBatchId: line.batchId, unitName: line.unitName,
          unitFactor: line.unitFactor, unitQuantity: line.enteredQuantity,
          sourceStorageLocationId: line.sourceShelfId, toStorageLocationId: line.toShelfId,
          notes: line.notes })) },
      } });
      await tx.stockTransferAction.create({ data: { companyId, transferId: transfer.id, requestKey: `CREATE:${key}`, requestHash: hash, action: 'CREATE', resultVersion: 0 } });
      await this.auditInTx({ companyId, userId, action: 'CREATE', entity: 'stock_transfers', entityId: transfer.id, after: { documentNumber: transfer.documentNumber } }, tx);
      return transfer.id;
    }, { timeout: 30000 });
    const created = await this.findOne(companyId, result);
    await this.notifyNextStages(created);
    return created;
  }

  /// Submit a draft. Under a configured chain this is the requester's own
  /// act — it opens the chain rather than deciding anything — so the
  /// "requester cannot review their own transfer" rule does not apply here;
  /// it applies to every decision, which is where the separation matters.
  async submit(companyId: string, userId: string, id: string, key: string) {
    const row = await this.findOne(companyId, id);
    const chain = await this.chainFor(companyId, row);
    if (chain.source === 'LEGACY') {
      if (row.createdBy === userId && (await this.segregates(companyId))) {
        throw new BadRequestException({ code: 'STOCKXFER_OWN_REVIEW', message: 'The requester cannot review their own transfer' });
      }
      return this.transition(companyId, userId, id, key, ['DRAFT'], 'REVIEWED', {
        reviewedBy: userId,
        reviewedAt: new Date(),
      });
    }
    return this.transition(companyId, userId, id, key, ['DRAFT'], 'PENDING_APPROVAL', {
      submittedBy: userId,
      submittedAt: new Date(),
    });
  }

  /// Kept for clients written against the two-door flow. It means "submit for
  /// review", and under a configured chain that is exactly `submit`.
  async review(companyId: string, userId: string, id: string, key: string) {
    return this.submit(companyId, userId, id, key);
  }

  /// Decide the pending level of the configured chain.
  ///
  /// When the chain becomes complete the transfer moves to APPROVED, which is
  /// the only state from which dispatch is allowed. Until then it stays in
  /// PENDING_APPROVAL and dispatch is refused.
  async approve(
    companyId: string,
    userId: string,
    id: string,
    key: string,
    actor?: ApprovalActor,
    reason?: string | null,
    expectedLevel?: number | null,
  ) {
    const row = await this.findOne(companyId, id);
    const chain = await this.chainFor(companyId, row);
    if (chain.source === 'LEGACY') {
      if (await this.segregates(companyId)) {
        if (row.createdBy === userId) throw new BadRequestException({ code: 'STOCKXFER_OWN_APPROVE', message: 'The requester cannot approve their own transfer' });
        if (row.reviewedBy === userId) throw new BadRequestException({ code: 'STOCKXFER_REVIEWER_APPROVE', message: 'The reviewer cannot also approve the transfer' });
      }
      return this.transition(companyId, userId, id, key, ['REVIEWED'], 'APPROVED', {
        approvedBy: userId,
        approvedAt: new Date(),
      });
    }
    if (!actor) throw new BadRequestException({ code: 'STOCKXFER_ACTOR_REQUIRED', message: 'An approval actor is required for a configured chain' });
    const result = await this.approvals.decide(actor, {
      entityType: 'StockTransfer',
      entityId: id,
      chain,
      requesterId: row.createdBy,
      decision: 'APPROVE',
      requestKey: `APPROVE:${this.key(key)}`,
      reason: reason ?? null,
      expectedLevel: expectedLevel ?? null,
      since: row.submittedAt,
    });
    const replayedDecision = (result as { replayed?: boolean }).replayed ? (result.decision as { completesChain?: boolean | null }) : null;
    // A replay resumes finalization only from the decision's frozen record; a
    // fresh decision uses the state it just produced.
    if (replayedDecision ? replayedDecision.completesChain === true : result.state.isComplete) {
      return this.transition(companyId, userId, id, key, ['PENDING_APPROVAL'], 'APPROVED', {
        approvedBy: userId,
        approvedAt: new Date(),
      });
    }
    const updated = await this.findOne(companyId, id);
    await this.notifyNextStages(updated);
    return updated;
  }

  /// Refuse the request. The chain is marked as stopped and the transfer goes
  /// back to REJECTED; the requester sees the reason and the history keeps it.
  async reject(companyId: string, userId: string, id: string, key: string, reason: string, actor?: ApprovalActor) {
    if (!reason?.trim()) throw new BadRequestException({ code: 'STOCKXFER_REJECT_REASON', message: 'A rejection reason is required' });
    const row = await this.findOne(companyId, id);
    const chain = await this.chainFor(companyId, row);
    if (chain.source === 'LEGACY') {
      if (row.createdBy === userId) throw new BadRequestException({ code: 'STOCKXFER_OWN_REJECT', message: 'The requester cannot reject their own transfer' });
      return this.transition(companyId, userId, id, key, ['REVIEWED'], 'REJECTED', {
        rejectedBy: userId, rejectedAt: new Date(), rejectionReason: reason.trim(),
      });
    }
    if (!actor) throw new BadRequestException({ code: 'STOCKXFER_ACTOR_REQUIRED', message: 'An approval actor is required to reject a configured chain' });
    await this.approvals.decide(actor, {
      entityType: 'StockTransfer', entityId: id, chain,
      requesterId: row.createdBy, decision: 'REJECT', requestKey: `REJECT:${this.key(key)}`, reason: reason.trim(),
      since: row.submittedAt,
    });
    return this.transition(companyId, userId, id, key, ['PENDING_APPROVAL'], 'REJECTED', {
      rejectedBy: userId, rejectedAt: new Date(), rejectionReason: reason.trim(),
    });
  }

  /// Send an in-flight request back to its author for amendment.
  ///
  /// This is the third outcome the company asked for, and it is deliberately
  /// distinct from rejection: RETURN leaves the document editable and
  /// resubmittable, and it keeps the reason on the record. The transfer lands
  /// in DRAFT so the requester can fix the quantities and submit again; the
  /// chain restarts from level 1 in a fresh sequence, and the earlier
  /// decisions stay in the history.
  async returnForAmendment(
    companyId: string,
    userId: string,
    id: string,
    key: string,
    reason: string,
    actor: ApprovalActor,
  ) {
    if (!reason?.trim()) throw new BadRequestException({ code: 'STOCKXFER_RETURN_REASON', message: 'A return reason is required' });
    const row = await this.findOne(companyId, id);
    if (!['PENDING_APPROVAL', 'SUBMITTED', 'REVIEWED'].includes(row.status)) {
      throw new ConflictException({ code: 'STOCKXFER_RETURN_STAGE', message: `A transfer cannot be returned from ${row.status}` });
    }
    const chain = await this.chainFor(companyId, row);
    if (chain.source === 'LEGACY') {
      if (row.createdBy === userId) throw new BadRequestException({ code: 'STOCKXFER_OWN_RETURN', message: 'The requester cannot return their own transfer' });
      return this.transition(companyId, userId, id, key, [row.status], 'DRAFT', {
        returnedBy: userId, returnedAt: new Date(), returnReason: reason.trim(),
      });
    }
    await this.approvals.decide(actor, {
      entityType: 'StockTransfer', entityId: id, chain,
      requesterId: row.createdBy, decision: 'RETURN', requestKey: `RETURN:${this.key(key)}`, reason: reason.trim(),
      since: row.submittedAt,
    });
    return this.transition(companyId, userId, id, key, [row.status], 'DRAFT', {
      returnedBy: userId, returnedAt: new Date(), returnReason: reason.trim(),
    });
  }

  /// The chain that governs this transfer, given its own facts.
  ///
  /// The amount a threshold is compared against is the value of the goods
  /// being moved, because that is what a manager is authorising. A line's
  /// `unitCost` is filled in at dispatch, so a draft transfer would otherwise
  /// value every request at zero and silently dodge its own approval rule.
  /// Before dispatch the item's own cost is used, then its sale price, and
  /// only if the company has priced the item nowhere is the line worth zero.
  async chainFor(
    companyId: string,
    row: {
      sourceBranchId: string;
      destinationBranchId: string;
      sourceWarehouseId: string;
      destinationWarehouseId: string;
      lines: Array<{
        itemId: string;
        requestedQuantity: Prisma.Decimal;
        unitCost: Prisma.Decimal | null;
      }>;
    },
  ): Promise<ApprovalChain> {
    const quantity = row.lines.reduce(
      (sum, line) => sum.add(line.requestedQuantity),
      new Prisma.Decimal(0),
    );
    const needsItemPrice = row.lines.some(
      (line) => (line.unitCost ?? new Prisma.Decimal(0)).isZero(),
    );
    const itemPrices = new Map<string, Prisma.Decimal>();
    if (needsItemPrice) {
      const items = await this.prisma.item.findMany({
        where: { companyId, id: { in: [...new Set(row.lines.map((line) => line.itemId))] } },
        select: { id: true, purchasePrice: true },
      });
      for (const item of items) {
        // Only a purchase price is a cost. The selling price is what we hope to
        // get for the goods, not what they are worth on the shelf, and using it
        // would let a cheap-to-buy/expensive-to-sell item be valued upward into
        // an approval rule it should never have needed - or, for a loss leader,
        // downward out of one it should.
        if (item.purchasePrice !== null) {
          itemPrices.set(item.id, new Prisma.Decimal(item.purchasePrice));
        }
      }
    }
    // A line we cannot price is not a line worth zero: zero is a claim, and it
    // is the claim that makes an amount threshold quietly stop applying.
    let amountUnderstated = false;
    const amount = row.lines.reduce((sum, line) => {
      const recordedCost = line.unitCost ?? new Prisma.Decimal(0);
      let unit = recordedCost;
      if (recordedCost.isZero()) {
        const known = itemPrices.get(line.itemId);
        if (known === undefined) {
          amountUnderstated = true;
          return sum;
        }
        unit = known;
      }
      return sum.add(line.requestedQuantity.mul(unit));
    }, new Prisma.Decimal(0));
    return this.approvals.chainFor(companyId, 'STOCK_TRANSFER', {
      branchIds: [row.sourceBranchId, row.destinationBranchId],
      sourceWarehouseId: row.sourceWarehouseId,
      destinationWarehouseId: row.destinationWarehouseId,
      amount: amount.toFixed(4),
      amountUnderstated,
      quantity: quantity.toString(),
    });
  }

  /// The approval path for one transfer, as the screen shows it.
  ///
  /// Every level states who may close it and whether it already has been, so a
  /// person holding no authority sees a path with no buttons rather than
  /// buttons that fail. That is enforcement *and* explanation from one source.
  async approvalPath(companyId: string, id: string) {
    const row = await this.findOne(companyId, id);
    const chain = await this.chainFor(companyId, row);
    if (chain.source === 'LEGACY') {
      return {
        source: 'LEGACY' as const,
        policy: null,
        levels: [] as unknown[],
        decisions: await this.approvals.decisions(companyId, 'StockTransfer', id),
        status: row.status,
      };
    }
    const { decisions, state } = await this.approvals.stateFor(
      companyId,
      chain,
      'StockTransfer',
      id,
      row.submittedAt,
    );
    return {
      source: 'POLICY' as const,
      policy: {
        id: chain.policyId,
        nameEn: chain.policyNameEn,
        nameAr: chain.policyNameAr,
      },
      status: row.status,
      complete: state.isComplete,
      stopped: state.stopped
        ? { level: state.stopped.level, decision: state.stopped.decision, reason: state.stopped.reason }
        : null,
      levels: chain.levels.map((level) => {
        const recorded = decisions.find(
          (decision) => decision.level === level.level && decision.decision === 'APPROVE',
        );
        return {
          level: level.level,
          nameEn: level.nameEn,
          nameAr: level.nameAr,
          permission: level.permission,
          roleCode: level.roleCode,
          optional: level.optional,
          state: recorded
            ? 'APPROVED'
            : state.stopped && state.stopped.level === level.level
              ? state.stopped.decision === 'RETURN'
                ? 'RETURNED'
                : 'REJECTED'
              : state.pendingLevel === level.level
                ? 'PENDING'
                : 'WAITING',
          decidedBy: recorded ? recorded.actorId : null,
          decidedAt: recorded ? recorded.createdAt : null,
          reason: recorded ? recorded.reason : null,
        };
      }),
    };
  }

  /// What one warehouse's shelves hold of one item (and optionally one lot),
  /// read exactly the way the document poster reads it.
  private shelfStock(companyId: string, warehouseId: string, itemId: string, batchId: string | null) {
    return this.prisma.$queryRaw<Array<{ id: string; code: string; quantity: Prisma.Decimal }>>(Prisma.sql`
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
       ORDER BY l."code"`);
  }

  /// The shelf rule for a staged line, checked BEFORE the stage flips the
  /// transfer into DISPATCHING/RECEIVING and before any draft exists: a
  /// refusal here leaves the transfer exactly where the operator last saw it.
  /// The old order (flip the stage, create the draft, then let the poster
  /// refuse) parked the transfer in DISPATCHING with an orphan draft the
  /// operator could not see.
  private async assertTransferShelf(input: {
    side: 'source' | 'destination';
    documentNumber: string;
    companyId: string;
    warehouseId: string;
    lines: Array<{ line: { lineNumber: number; itemId: string; sourceBatchId: string | null; sourceStorageLocationId: string | null; toStorageLocationId: string | null }; quantity: Prisma.Decimal }>;
  }) {
    for (const { line, quantity } of input.lines) {
      const shelfId = input.side === 'source' ? line.sourceStorageLocationId : line.toStorageLocationId;
      const rows = await this.shelfStock(
        input.companyId, input.warehouseId, line.itemId,
        input.side === 'source' ? line.sourceBatchId : null,
      );
      if (!shelfId) {
        // No shelf named: fine while the item has no shelf stock on this
        // side; the moment it does, a shelf-less move would split the shelf
        // book from the ledger.
        if (!rows.length) continue;
        const list = rows.map((r) => `${r.code}: ${new Prisma.Decimal(r.quantity).toFixed(MONEY_SCALE)}`);
        throw new BadRequestException({
          code: 'STOCKXFER_SHELF_REQUIRED',
          message:
            input.side === 'source'
              ? `التحويل ${input.documentNumber} السطر ${line.lineNumber}: الصنف له رصيد موزع على مواقع في المخزن المحوِّل (${list.join('، ')}). اختر الموقع الذي يخرج منه الصنف في سطر التحويل ثم اصرف من جديد؛ لم يُصرف شيء ولم تتغير حالة التحويل. / ` +
                `Transfer ${input.documentNumber} line ${line.lineNumber}: the item is stored on locations in the source warehouse (${list.join(', ')}). Choose the source location on the transfer line, then dispatch again; nothing was dispatched and the transfer did not change.`
              : `التحويل ${input.documentNumber} السطر ${line.lineNumber}: الصنف له رصيد موزع على مواقع في المخزن المستلم (${list.join('، ')}). اختر موقع التخزين في سطر التحويل ثم استلم من جديد؛ لم يُستلم شيء ولم تتغير حالة التحويل. / ` +
                `Transfer ${input.documentNumber} line ${line.lineNumber}: the item is stored on locations in the destination warehouse (${list.join(', ')}). Choose the put-away location on the transfer line, then receive again; nothing was received and the transfer did not change.`,
          errors: { lineNumber: String(line.lineNumber), locations: rows.map((r) => ({ locationId: r.id, code: r.code, quantity: new Prisma.Decimal(r.quantity).toFixed(MONEY_SCALE) })) },
        });
      }
      if (input.side === 'destination') continue; // put-away needs no stock on the shelf
      const held = rows.find((r) => r.id === shelfId);
      const have = held ? new Prisma.Decimal(held.quantity) : new Prisma.Decimal(0);
      if (have.lessThan(quantity)) {
        const list = rows.map((r) => `${r.code}: ${new Prisma.Decimal(r.quantity).toFixed(MONEY_SCALE)}`);
        throw new BadRequestException({
          code: 'STOCKXFER_SHELF_SHORT',
          message:
            `التحويل ${input.documentNumber} السطر ${line.lineNumber}: الموقع المختار يحتوي ${have.toFixed(MONEY_SCALE)} فقط والمطلوب ${quantity.toFixed(MONEY_SCALE)}. ${list.length ? `المتاح: ${list.join('، ')}. ` : ''}خفّض الكمية أو اختر موقعًا آخر ثم اصرف من جديد؛ لم يُصرف شيء ولم تتغير حالة التحويل. / ` +
            `Transfer ${input.documentNumber} line ${line.lineNumber}: the chosen location holds only ${have.toFixed(MONEY_SCALE)} but ${quantity.toFixed(MONEY_SCALE)} is needed. ${list.length ? `Available: ${list.join(', ')}. ` : ''}Lower the quantity or choose another location, then dispatch again; nothing was dispatched and the transfer did not change.`,
          errors: { lineNumber: String(line.lineNumber), locationId: shelfId, requested: quantity.toFixed(MONEY_SCALE), available: have.toFixed(MONEY_SCALE) },
        });
      }
    }
  }

  async dispatch(companyId: string, userId: string, id: string, key: string, lines?: StageLineInput[]) {
    const transfer = await this.findOne(companyId, id);
    const safeKey = this.key(key);
    const actionKey = `DISPATCH:${safeKey}`;
    const actionHash = this.hash({ lines: lines ?? null });
    let action = await this.prisma.stockTransferAction.findFirst({ where: { companyId, transferId: id, requestKey: actionKey } });
    if (action && action.requestHash !== actionHash) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED_QUANTITIES', message: 'Idempotency key was reused with different dispatch quantities' });
    if (action?.stockDocumentId) {
      await this.notifyNextStages(transfer);
      return transfer;
    }
    let effectiveKey = safeKey;
    let quantities = this.stageQuantities(transfer.lines, lines, 'dispatch');
    await this.assertTransferShelf({
      side: 'source', documentNumber: transfer.documentNumber, companyId,
      warehouseId: transfer.sourceWarehouseId, lines: quantities,
    });
    if (!action && transfer.status === 'DISPATCHING') {
      const reservations = await this.prisma.stockTransferAction.findMany({ where: { companyId, transferId: id, action: 'DISPATCH' }, orderBy: { createdAt: 'desc' } });
      const pending = reservations.find(x => !x.stockDocumentId && x.requestHash === actionHash);
      if (pending) { action = pending; effectiveKey = pending.requestKey.slice('DISPATCH:'.length); }
    }
    if (!action) {
      await this.prisma.$transaction(async tx => {
        await tx.$queryRaw(Prisma.sql`SELECT id FROM stock_transfers WHERE id=${id}::uuid AND "companyId"=${companyId}::uuid FOR UPDATE`);
        const current = await tx.stockTransfer.findFirst({ where: { id, companyId }, include: { lines: true } });
        if (!current) throw new NotFoundException({ code: 'STOCK_TRANSFER_NOT_FOUND', message: 'Stock transfer not found' });
        const currentAction = await tx.stockTransferAction.findFirst({ where: { companyId, transferId: id, requestKey: actionKey } });
        if (currentAction) { if (currentAction.requestHash !== actionHash) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED_QUANTITIES', message: 'Idempotency key was reused with different dispatch quantities' }); return; }
        if (!['APPROVED', 'PARTIALLY_DISPATCHED', 'PARTIALLY_RECEIVED'].includes(current.status)) throw new ConflictException({ code: 'STOCKXFER_DISPATCH_STAGE', message: `Cannot dispatch a transfer in ${current.status}` });
        quantities = this.stageQuantities(current.lines, lines, 'dispatch');
        await tx.stockTransferAction.create({ data: { companyId, transferId: id, requestKey: actionKey, requestHash: actionHash, action: 'DISPATCH', resultVersion: current.version + 1 } });
        await tx.stockTransfer.update({ where: { id }, data: { status: 'DISPATCHING', dispatchedBy: userId, dispatchedAt: new Date(), version: { increment: 1 } } });
      });
      action = await this.prisma.stockTransferAction.findFirst({ where: { companyId, transferId: id, requestKey: actionKey } });
    } else {
      // Recover a reserved dispatch after a process/network failure. If a caller
      // retries with a fresh key, continue only when its exact payload matches
      // the one already reserved; stock cannot be dispatched twice.
      if (transfer.status === 'DISPATCHING') {
        const reservations = await this.prisma.stockTransferAction.findMany({ where: { companyId, transferId: id, action: 'DISPATCH' }, orderBy: { createdAt: 'desc' } });
        const pending = reservations.find(x => !x.stockDocumentId && x.requestHash === actionHash);
        if (pending) { action = pending; effectiveKey = pending.requestKey.slice('DISPATCH:'.length); }
      }
    }
    if (!action) throw new ConflictException({ code: 'STOCKXFER_DISPATCH_BUSY', message: 'Another dispatch is in progress; retry after it completes' });
    if (transfer.status !== 'DISPATCHING' && !['APPROVED','PARTIALLY_DISPATCHED','PARTIALLY_RECEIVED'].includes(transfer.status)) throw new ConflictException({ code: 'STOCKXFER_DISPATCH_STAGE', message: `Cannot dispatch a transfer in ${transfer.status}` });
    const transit = await this.transitWarehouse(companyId, transfer.sourceBranchId, userId);
    const docKey = `transfer:${id}:dispatch:${createHash('sha256').update(effectiveKey).digest('hex').slice(0,24)}`;
    const doc = await this.documents.create(companyId, transfer.sourceBranchId, userId, {
      kind: StockDocumentKind.TRANSFER, fromBranchId: transfer.sourceBranchId, toBranchId: transfer.sourceBranchId,
      fromWarehouseId: transfer.sourceWarehouseId, toWarehouseId: transit.id,
      documentDate: this.postingDay(transfer.transferDate), reason: `Transfer ${transfer.documentNumber} dispatch`, notes: transfer.reason,
      lines: quantities.map(({ line, quantity }) => ({ itemId: line.itemId, quantity: quantity.toString(), batchId: line.sourceBatchId ?? undefined, unitCost: '0', storageLocationId: line.sourceStorageLocationId ?? undefined, notes: line.notes ?? undefined })),
    }, true, { idempotencyKey: docKey });
    // Posting is what writes the cost the goods left at onto the document
    // line; the create-time result still carries the draft zero. Read the
    // POSTED document so the transfer line carries the real dispatch cost and
    // the receipt, the return and the write-off all value the same goods at it.
    const postedDispatch = (await this.postIfDraft(companyId, userId, doc.id)) as { lines?: Array<{ id?: string; unitCost?: string | null }> } | undefined;
    await this.prisma.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM stock_transfers WHERE id=${id}::uuid AND "companyId"=${companyId}::uuid FOR UPDATE`);
      const currentAction = await tx.stockTransferAction.findFirst({ where: { companyId, transferId: id, requestKey: action!.requestKey } });
      if (!currentAction) throw new ConflictException({ code: 'STOCKXFER_RESERVATION_LOST', message: 'Dispatch reservation was lost' });
      if (currentAction.stockDocumentId) return;
      const current = await tx.stockTransfer.findFirst({ where: { id, companyId }, include: { lines: true } });
      if (!current || current.status !== 'DISPATCHING') throw new ConflictException({ code: 'TRANSFER_CHANGED_RELOAD', message: 'Transfer changed while dispatching' });
      for (const [index, entry] of quantities.entries()) {
        const old = current.lines.find(x => x.id === entry.line.id)!;
        const createdLineId = (doc.lines[index] as { id?: string } | undefined)?.id;
        const postedLine = postedDispatch?.lines?.find((posted) => posted.id === createdLineId);
        // The posted line wins; the create-time figure is only a fallback.
        const docLineCost = postedLine?.unitCost ?? (doc.lines[index] as { unitCost?: string } | undefined)?.unitCost;
        await tx.stockTransferLine.update({ where: { id: entry.line.id }, data: { dispatchedQuantity: old.dispatchedQuantity.add(entry.quantity), unitCost: docLineCost !== undefined && docLineCost !== null && old.dispatchedQuantity.greaterThan(0) ? old.dispatchedQuantity.mul(old.unitCost).add(entry.quantity.mul(new Prisma.Decimal(docLineCost))).div(old.dispatchedQuantity.add(entry.quantity)).toDecimalPlaces(4) : (docLineCost ?? old.unitCost) } });
        if (entry.line.sourceBatchId) {
          const sourceBatch = await tx.itemBatch.findFirst({ where: { id: entry.line.sourceBatchId } });
          // The transit lot is the same goods: number AND dates must match,
          // or two lots sharing a number would merge their expiries silently.
          const transitBatch = sourceBatch ? await tx.itemBatch.findFirst({ where: { companyId, warehouseId: transit.id, itemId: entry.line.itemId, batchNumber: sourceBatch.batchNumber, expiryDate: sourceBatch.expiryDate, deletedAt: null } }) : null;
          if (transitBatch) await tx.stockTransferLine.update({ where: { id: entry.line.id }, data: { transitBatchId: transitBatch.id } });
        }
      }
      const latestLines = await tx.stockTransferLine.findMany({ where: { transferId: id } });
      const fullyDispatched = latestLines.every(x => x.dispatchedQuantity.gte(x.requestedQuantity));
      await tx.stockTransfer.update({ where: { id }, data: { status: fullyDispatched ? 'DISPATCHED' : 'PARTIALLY_DISPATCHED', version: { increment: 1 } } });
      await tx.stockTransferAction.update({ where: { id: currentAction.id }, data: { stockDocumentId: doc.id, resultVersion: current.version + 2 } });
      await this.auditInTx({ companyId, userId, action: 'DISPATCH', entity: 'stock_transfers', entityId: id, after: { stockDocumentId: doc.id } }, tx);
    });
    const dispatched = await this.findOne(companyId, id);
    await this.notifyNextStages(dispatched);
    return dispatched;
  }

  async receive(companyId: string, userId: string, id: string, key: string, lines: StageLineInput[]) {
    const transfer = await this.findOne(companyId, id);
    const safeKey = this.key(key);
    const actionKey = `RECEIVE:${safeKey}`;
    const actionHash = this.hash({ lines });
    let action = await this.prisma.stockTransferAction.findFirst({ where: { companyId, transferId: id, requestKey: actionKey } });
    if (action && action.requestHash !== actionHash) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED_QUANTITIES', message: 'Idempotency key was reused with different receipt quantities' });
    if (action?.stockDocumentId) {
      await this.notifyNextStages(transfer);
      return transfer;
    }
    // A cancelled or otherwise closed transfer is refused for its status before
    // any quantity is checked: its in-transit quantity is zero by then, and
    // saying "quantity exceeds" would hide the real reason.
    if (!action && !['RECEIVING', 'DISPATCHED', 'PARTIALLY_DISPATCHED', 'PARTIALLY_RECEIVED'].includes(transfer.status)) {
      throw new ConflictException({ code: 'STOCKXFER_RECEIVE_STAGE', message: `Cannot receive a transfer in ${transfer.status}` });
    }
    let effectiveKey = safeKey;
    let quantities = this.stageQuantities(transfer.lines, lines, 'receive');
    await this.assertTransferShelf({
      side: 'destination', documentNumber: transfer.documentNumber, companyId,
      warehouseId: transfer.destinationWarehouseId, lines: quantities,
    });
    if (!action && transfer.status === 'RECEIVING') {
      const reservations = await this.prisma.stockTransferAction.findMany({ where: { companyId, transferId: id, action: 'RECEIVE' }, orderBy: { createdAt: 'desc' } });
      const pending = reservations.find(x => !x.stockDocumentId && x.requestHash === actionHash);
      if (pending) { action = pending; effectiveKey = pending.requestKey.slice('RECEIVE:'.length); }
    }
    if (!action) {
      await this.prisma.$transaction(async tx => {
        await tx.$queryRaw(Prisma.sql`SELECT id FROM stock_transfers WHERE id=${id}::uuid AND "companyId"=${companyId}::uuid FOR UPDATE`);
        const current = await tx.stockTransfer.findFirst({ where: { id, companyId }, include: { lines: true } });
        if (!current) throw new NotFoundException({ code: 'STOCK_TRANSFER_NOT_FOUND', message: 'Stock transfer not found' });
        const prior = await tx.stockTransferAction.findFirst({ where: { companyId, transferId: id, requestKey: actionKey } });
        if (prior) { if (prior.requestHash !== actionHash) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED_QUANTITIES', message: 'Idempotency key was reused with different receipt quantities' }); return; }
        if (!['DISPATCHED', 'PARTIALLY_DISPATCHED', 'PARTIALLY_RECEIVED'].includes(current.status)) throw new ConflictException({ code: 'STOCKXFER_RECEIVE_STAGE', message: `Cannot receive a transfer in ${current.status}` });
        quantities = this.stageQuantities(current.lines, lines, 'receive');
        await tx.stockTransferAction.create({ data: { companyId, transferId: id, requestKey: actionKey, requestHash: actionHash, action: 'RECEIVE', resultVersion: current.version + 1 } });
        await tx.stockTransfer.update({ where: { id }, data: { status: 'RECEIVING', version: { increment: 1 } } });
      });
      action = await this.prisma.stockTransferAction.findFirst({ where: { companyId, transferId: id, requestKey: actionKey } });
    }
    if (!action) throw new ConflictException({ code: 'STOCKXFER_RECEIVE_BUSY', message: 'Another receipt is in progress; retry after it completes' });
    if (transfer.status !== 'RECEIVING' && !['DISPATCHED','PARTIALLY_DISPATCHED','PARTIALLY_RECEIVED'].includes(transfer.status)) throw new ConflictException({ code: 'STOCKXFER_RECEIVE_STAGE', message: `Cannot receive a transfer in ${transfer.status}` });
    const transit = await this.transitWarehouse(companyId, transfer.sourceBranchId, userId);
    const documentKey = `transfer:${id}:receive:${createHash('sha256').update(effectiveKey).digest('hex').slice(0,24)}`;
    const doc = await this.documents.create(companyId, transfer.destinationBranchId, userId, {
      kind: StockDocumentKind.TRANSFER, fromBranchId: transfer.sourceBranchId, toBranchId: transfer.destinationBranchId,
      fromWarehouseId: transit.id, toWarehouseId: transfer.destinationWarehouseId,
      documentDate: this.postingDay(transfer.transferDate), reason: `Transfer ${transfer.documentNumber} receipt`, notes: transfer.reason,
      // The receipt document moves transit -> destination, so its source-shelf
      // field is checked against the transit warehouse: the put-away shelf
      // travels in the receiving-location field, which posting reads back.
      lines: quantities.map(({ line, quantity }) => ({ itemId: line.itemId, quantity: quantity.toString(), batchId: line.transitBatchId ?? undefined, unitCost: line.unitCost.toString(), toStorageLocationId: line.toStorageLocationId ?? undefined, notes: line.notes ?? undefined })),
    }, true, { idempotencyKey: documentKey });
    await this.postIfDraft(companyId, userId, doc.id);
    await this.prisma.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM stock_transfers WHERE id=${id}::uuid AND "companyId"=${companyId}::uuid FOR UPDATE`);
      const currentAction = await tx.stockTransferAction.findFirst({ where: { companyId, transferId: id, requestKey: action!.requestKey } });
      if (!currentAction) throw new ConflictException({ code: 'STOCKXFER_RESERVATION_LOST', message: 'Receipt reservation was lost' });
      if (currentAction.stockDocumentId) return;
      const current = await tx.stockTransfer.findFirst({ where: { id, companyId }, include: { lines: true } });
      if (!current || current.status !== 'RECEIVING') throw new ConflictException({ code: 'TRANSFER_CHANGED_RELOAD', message: 'Transfer changed while receiving' });
      for (const { line, quantity } of quantities) await tx.stockTransferLine.update({ where: { id: line.id }, data: { receivedQuantity: line.receivedQuantity.add(quantity) } });
      const linesNow = await tx.stockTransferLine.findMany({ where: { transferId: id } });
      const allReceived = linesNow.every(x => x.dispatchedQuantity.gte(x.requestedQuantity) && x.receivedQuantity.add(x.returnedQuantity).add(x.writtenOffQuantity).gte(x.dispatchedQuantity));
      await tx.stockTransfer.update({ where: { id }, data: { status: allReceived ? 'RECEIVED' : 'PARTIALLY_RECEIVED', version: { increment: 1 } } });
      await tx.stockTransferAction.update({ where: { id: currentAction.id }, data: { stockDocumentId: doc.id, resultVersion: current.version + 2 } });
      await this.auditInTx({ companyId, userId, action: 'RECEIVE', entity: 'stock_transfers', entityId: id, after: { stockDocumentId: doc.id } }, tx);
    });
    const received = await this.findOne(companyId, id);
    await this.notifyNextStages(received);
    return received;
  }

  async settle(companyId: string, userId: string, id: string, key: string, lines: Array<{ lineId: string; returnedQuantity?: string | number; shortage?: string | number; damage?: string | number; reason: string }>) {
    const transfer = await this.findOne(companyId, id);
    let requestKey = `SETTLE:${this.key(key)}`;
    const requestHash = this.hash(lines);
    let prior = await this.prisma.stockTransferAction.findFirst({ where: { companyId, transferId: id, requestKey } });
    if (!prior && transfer.status === 'SETTLING') {
      const reservations = await this.prisma.stockTransferAction.findMany({ where: { companyId, transferId: id, action: 'SETTLE' }, orderBy: { createdAt: 'desc' } });
      prior = reservations.find(x => x.requestHash === requestHash) ?? null;
      if (prior) requestKey = prior.requestKey;
    }
    if (prior && prior.requestHash !== requestHash) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED_QUANTITIES', message: 'Idempotency key was reused with different settlement quantities' });
    if (prior && transfer.status !== 'SETTLING') {
      await this.notifyNextStages(transfer);
      return transfer;
    }
    if (!['DISPATCHED', 'PARTIALLY_DISPATCHED', 'RECEIVED', 'PARTIALLY_RECEIVED', 'SETTLING'].includes(transfer.status)) throw new ConflictException({ code: 'STOCKXFER_SETTLE_BEFORE_RECEIVE', message: 'Receive dispatched goods before settling differences' });
    const returns: Array<{ line: typeof transfer.lines[number]; quantity: Prisma.Decimal }> = [];
    const writeOffs: Array<{ line: typeof transfer.lines[number]; quantity: Prisma.Decimal; shortage: Prisma.Decimal; damage: Prisma.Decimal; reason: string }> = [];
    const used = new Set<string>();
    for (const input of lines) {
      const line = transfer.lines.find(x => x.id === input.lineId);
      if (!line || used.has(input.lineId)) throw new BadRequestException({ code: 'STOCKXFER_LINE_UNKNOWN', message: 'Unknown or repeated transfer line' });
      used.add(input.lineId);
      const returned = input.returnedQuantity === undefined ? new Prisma.Decimal(0) : this.nonnegative(input.returnedQuantity, 'returned quantity');
      const shortage = input.shortage === undefined ? new Prisma.Decimal(0) : this.nonnegative(input.shortage, 'shortage');
      const damage = input.damage === undefined ? new Prisma.Decimal(0) : this.nonnegative(input.damage, 'damage');
      const unresolved = line.dispatchedQuantity.sub(line.receivedQuantity).sub(line.returnedQuantity).sub(line.writtenOffQuantity);
      if (returned.plus(shortage).plus(damage).greaterThan(unresolved)) throw new BadRequestException({ code: 'STOCKXFER_SETTLE_EXCEEDS', message: 'Settlement exceeds the unresolved quantity in transit' });
      if ((shortage.greaterThan(0) || damage.greaterThan(0)) && !input.reason?.trim()) throw new BadRequestException({ code: 'STOCKXFER_SETTLE_REASON', message: 'A reason is required for every shortage or damage write-off' });
      if (returned.greaterThan(0)) returns.push({ line, quantity: returned });
      const writeOff = shortage.plus(damage);
      if (writeOff.greaterThan(0)) writeOffs.push({ line, quantity: writeOff, shortage, damage, reason: input.reason.trim() });
    }
    if (!returns.length && !writeOffs.length) throw new BadRequestException({ code: 'STOCKXFER_SETTLE_EMPTY', message: 'Enter returned, missing or damaged quantities to settle' });
    if (!prior) {
      await this.prisma.$transaction(async tx => {
        await tx.$queryRaw(Prisma.sql`SELECT id FROM stock_transfers WHERE id=${id}::uuid AND "companyId"=${companyId}::uuid FOR UPDATE`);
        const current = await tx.stockTransfer.findFirst({ where: { id, companyId } });
        if (!current) throw new NotFoundException({ code: 'STOCK_TRANSFER_NOT_FOUND', message: 'Stock transfer not found' });
        if (!['DISPATCHED', 'PARTIALLY_DISPATCHED', 'RECEIVED', 'PARTIALLY_RECEIVED'].includes(current.status)) throw new ConflictException({ code: 'STOCKXFER_SETTLE_STAGE', message: `Cannot settle a transfer in ${current.status}` });
        await tx.stockTransferAction.create({ data: { companyId, transferId: id, requestKey, requestHash, action: 'SETTLE', resultVersion: current.version + 1 } });
        await tx.stockTransfer.update({ where: { id }, data: { status: 'SETTLING', version: { increment: 1 } } });
      });
    }

    const transit = await this.transitWarehouse(companyId, transfer.sourceBranchId, userId);
    let returnDocumentId: string | null = null;
    if (returns.length) {
      const returnDoc = await this.documents.create(companyId, transfer.sourceBranchId, userId, {
        kind: StockDocumentKind.TRANSFER, fromBranchId: transfer.sourceBranchId, toBranchId: transfer.sourceBranchId,
        fromWarehouseId: transit.id, toWarehouseId: transfer.sourceWarehouseId,
        documentDate: this.postingDay(transfer.transferDate), reason: `Return from transfer ${transfer.documentNumber}`,
        lines: returns.map(x => ({ itemId: x.line.itemId, quantity: x.quantity.toString(), batchId: x.line.transitBatchId ?? undefined, unitCost: x.line.unitCost.toString() })),
      // The document key follows the reservation's key, not the key of this
      // attempt: a retry after a dropped connection carries a fresh key but
      // recovers the reservation above, and must find the document the first
      // attempt posted - not post a second return for the same goods.
      }, true, { idempotencyKey: `transfer:${id}:return:${createHash('sha256').update(requestKey).digest('hex').slice(0,24)}` });
      returnDocumentId = returnDoc.id;
      await this.postIfDraft(companyId, userId, returnDoc.id);
    }
    let settlementDocumentId: string | null = null;
    if (writeOffs.length) {
      const writeOffDoc = await this.documents.create(companyId, transfer.sourceBranchId, userId, {
        kind: StockDocumentKind.WRITE_OFF, toWarehouseId: transit.id,
        documentDate: this.postingDay(transfer.transferDate),
        reason: `Transfer ${transfer.documentNumber} differences: ${writeOffs.map(x=>x.reason).join('; ').slice(0,180)}`,
        lines: writeOffs.map(x => ({ itemId: x.line.itemId, quantity: x.quantity.negated().toString(), batchId: x.line.transitBatchId ?? undefined, unitCost: x.line.unitCost.toString(), notes: x.reason })),
        // Marked so posting keeps the dispatch cost the line carries: the
        // consignment leaves transit at the value it arrived with, and the
        // variance journal is built on that same figure.
      }, true, { idempotencyKey: `transfer:${id}:writeoff:${createHash('sha256').update(requestKey).digest('hex').slice(0,24)}`, statedLineCost: true });
      settlementDocumentId = writeOffDoc.id;
    }
    await this.prisma.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM stock_transfers WHERE id=${id}::uuid AND "companyId"=${companyId}::uuid FOR UPDATE`);
      const previous = await tx.stockTransferAction.findFirst({ where: { companyId, transferId: id, requestKey } });
      if (!previous || previous.requestHash !== requestHash) throw new ConflictException({ code: 'STOCKXFER_SETTLE_CHANGED', message: 'Settlement reservation was lost or changed' });
      const currentTransfer = await tx.stockTransfer.findFirst({ where: { id, companyId } });
      if (!currentTransfer || currentTransfer.status !== 'SETTLING') throw new ConflictException({ code: 'TRANSFER_CHANGED_RELOAD', message: 'Transfer changed while settlement was processing' });
      for (const {line,quantity} of returns) await tx.stockTransferLine.update({ where: { id: line.id }, data: { returnedQuantity: { increment: quantity } } });
      for (const {line,shortage,damage,reason} of writeOffs) await tx.stockTransferLine.update({ where: { id: line.id }, data: { reportedShortage: { increment: shortage }, reportedDamage: { increment: damage }, differenceReason: reason } });
      if (returnDocumentId) await tx.stockTransferAction.create({ data: { companyId, transferId: id, requestKey: `RETURN:${this.key(key)}`, requestHash, action: 'RETURN', stockDocumentId: returnDocumentId, resultVersion: transfer.version + 1 } });
      const updatedLines = await tx.stockTransferLine.findMany({ where: { transferId: id } });
      const unresolved = updatedLines.some(line => line.dispatchedQuantity.lt(line.requestedQuantity) || line.dispatchedQuantity.gt(line.receivedQuantity.add(line.returnedQuantity).add(line.writtenOffQuantity).add(writeOffs.find(x=>x.line.id===line.id)?.quantity ?? new Prisma.Decimal(0))));
      const status = settlementDocumentId ? 'SETTLEMENT_PENDING' : unresolved ? 'PARTIALLY_RECEIVED' : 'SETTLED';
      await tx.stockTransfer.update({ where: { id }, data: { status, settlementDocumentId, settlementRequestedBy: settlementDocumentId ? userId : null, version: { increment: 1 } } });
      await tx.stockTransferAction.update({ where: { id: previous.id }, data: { stockDocumentId: settlementDocumentId, resultVersion: currentTransfer.version + 1 } });
      // Durable completion proof, committed with the state change: later status changes can never be mistaken for it.
      await tx.stockTransferAction.create({ data: { companyId, transferId: id, requestKey: `SETTLED:${requestKey.slice(requestKey.indexOf(':') + 1)}`, requestHash, action: 'SETTLE_DONE', stockDocumentId: settlementDocumentId, resultVersion: currentTransfer.version + 1 } });
      await this.auditInTx({ companyId, userId, action: 'SETTLE', entity: 'stock_transfers', entityId: id, after: { settlementDocumentId, returns: returns.map(x=>[x.line.id,x.quantity.toString()]), writeOffs: writeOffs.map(x=>[x.line.id,x.quantity.toString()]) } }, tx);
    });
    const settled = await this.findOne(companyId, id);
    await this.notifyNextStages(settled);
    return settled;
  }

  async approveSettlement(companyId: string, userId: string, id: string, rawKey?: string) {
    const transfer = await this.findOne(companyId, id);
    // With a key, the approval is recorded under it in the same transaction as
    // the state change: a replay returns the committed result, a different
    // actor or transfer under the same key is a 409. Without a key the legacy
    // behaviour applies and its outcome cannot be reconciled by key.
    const settlementKey = rawKey === undefined ? null : `SETTLEMENT_APPROVED:${this.key(rawKey)}`;
    const settlementHash = this.hash({ id, actor: userId, action: 'APPROVE_SETTLEMENT' });
    if (settlementKey) {
      const prior = await this.prisma.stockTransferAction.findFirst({ where: { companyId, transferId: id, requestKey: settlementKey } });
      if (prior) {
        if (prior.requestHash !== settlementHash) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED_APPROVAL', message: 'Idempotency key was reused for a different settlement approval' });
        return transfer;
      }
    }
    if (transfer.status !== 'SETTLEMENT_PENDING' || !transfer.settlementDocumentId) throw new ConflictException({ code: 'STOCKXFER_NO_PENDING_WRITEOFF', message: 'There is no pending transfer write-off to approve' });
    // Segregation of duties again: with the setting off a one-person company
    // approves the write-off it reported; with it on, someone else must.
    if (transfer.settlementRequestedBy === userId && (await this.segregates(companyId))) throw new BadRequestException({ code: 'STOCKXFER_OWN_WRITEOFF', message: 'The person reporting a transfer difference cannot approve its write-off' });
    const document = await this.documents.findOne(companyId, transfer.settlementDocumentId, true) as { status?: string; approvedAt?: string | null };
    // The document DTO lowercases its status; a posted settlement needs no second post.
    if (document.status !== 'posted') {
      if (!document.approvedAt) await this.documents.approve(companyId, userId, transfer.settlementDocumentId, true);
      await this.documents.post(companyId, userId, transfer.settlementDocumentId, true);
    }
    await this.prisma.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM stock_transfers WHERE id=${id}::uuid AND "companyId"=${companyId}::uuid FOR UPDATE`);
      const current = await tx.stockTransfer.findFirst({ where: { id, companyId }, include: { lines: true } });
      if (!current) throw new NotFoundException({ code: 'STOCK_TRANSFER_NOT_FOUND', message: 'Stock transfer not found' });
      // Same key first, under the lock: a committed first call is a replay even
      // if the transfer moved on (SETTLED or PARTIALLY_RECEIVED) since.
      if (settlementKey) {
        const again = await tx.stockTransferAction.findFirst({ where: { companyId, transferId: id, requestKey: settlementKey } });
        if (again) {
          if (again.requestHash !== settlementHash) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED_APPROVAL', message: 'Idempotency key was reused for a different settlement approval' });
          return;
        }
      }
      if (current.status !== 'SETTLEMENT_PENDING') {
        // Another request already completed it. This key did not apply the
        // approval; record that truthfully so its read is neither absent nor applied.
        if (settlementKey && ['SETTLED', 'PARTIALLY_RECEIVED'].includes(current.status) && current.settlementApprovedAt) {
          await tx.stockTransferAction.create({ data: { companyId, transferId: id, requestKey: settlementKey, requestHash: settlementHash, action: 'SETTLE_ALREADY_DONE', stockDocumentId: transfer.settlementDocumentId, resultVersion: current.version } });
          return;
        }
        if (current.status === 'SETTLED') return;
        throw new ConflictException({ code: 'TRANSFER_CHANGED_RELOAD', message: 'Transfer settlement has changed' });
      }
      for (const line of current.lines) {
        const remainingDifference = line.reportedShortage.add(line.reportedDamage).sub(line.writtenOffQuantity);
        if (remainingDifference.gt(0)) await tx.stockTransferLine.update({ where: { id: line.id }, data: { writtenOffQuantity: { increment: remainingDifference } } });
      }
      const finalLines = await tx.stockTransferLine.findMany({ where: { transferId: id } });
      const unresolved = finalLines.some(line => line.dispatchedQuantity.lt(line.requestedQuantity) || line.dispatchedQuantity.gt(line.receivedQuantity.add(line.returnedQuantity).add(line.writtenOffQuantity)));
      await tx.stockTransfer.update({ where: { id }, data: { status: unresolved ? 'PARTIALLY_RECEIVED' : 'SETTLED', settlementApprovedBy: userId, settlementApprovedAt: new Date(), version: { increment: 1 } } });
      if (settlementKey) await tx.stockTransferAction.create({ data: { companyId, transferId: id, requestKey: settlementKey, requestHash: settlementHash, action: 'SETTLEMENT_APPROVED', stockDocumentId: transfer.settlementDocumentId, resultVersion: current.version + 1 } });
      await this.auditInTx({ companyId, userId, action: 'APPROVE_TRANSFER_SETTLEMENT', entity: 'stock_transfers', entityId: id, after: { stockDocumentId: transfer.settlementDocumentId } }, tx);
    });
    const approved = await this.findOne(companyId, id);
    await this.notifyNextStages(approved);
    return approved;
  }

  async close(companyId: string, userId: string, id: string, key: string) {
    const row = await this.findOne(companyId, id);
    if (!['RECEIVED', 'SETTLED'].includes(row.status)) throw new ConflictException({ code: 'STOCKXFER_CLOSE_UNRECONCILED', message: 'A transfer may close only after receipts and differences are reconciled' });
    const outstanding = row.lines.some(x => x.dispatchedQuantity.lt(x.requestedQuantity) || x.dispatchedQuantity.gt(x.receivedQuantity.add(x.returnedQuantity).add(x.writtenOffQuantity)));
    if (outstanding) throw new ConflictException({ code: 'TRANSIT_UNRESOLVED', message: 'Unresolved goods remain in transit; receive, return or approve a write-off before closing' });
    return this.transition(companyId, userId, id, key, [row.status], 'CLOSED', { closedBy: userId, closedAt: new Date() });
  }

  /// The screen's action names mapped to the prefixes the server stores. A
  /// SETTLE read also needs its SETTLED marker, so both prefixes are listed.
  private storedPrefixes(alias?: string): string[] | null {
    if (alias === undefined || alias === '') return null;
    const map: Record<string, string[]> = {
      create: ['CREATE'], submit: ['PENDING_APPROVAL', 'REVIEWED'], review: ['REVIEWED'], approve: ['APPROVED'],
      reject: ['REJECTED'], return: ['DRAFT'], close: ['CLOSED'], cancel: ['CANCELLED', 'CANCEL'],
      dispatch: ['DISPATCH'], receive: ['RECEIVE'], settle: ['SETTLE', 'SETTLED', 'RETURN'],
      approve_settlement: ['SETTLEMENT_APPROVED', 'SETTLE_ALREADY_DONE'],
    };
    const prefixes = map[String(alias).toLowerCase()];
    if (!prefixes) throw new BadRequestException({ code: 'STOCKXFER_ACTION_UNKNOWN', message: 'Unknown action. Use one of: ' + Object.keys(map).join(', ') });
    return prefixes;
  }

  /// Read-only reconciliation of one idempotency key after an unknown outcome
  /// (a lost response, a restart). It reports what the server COMMITTED for the
  /// key and never inferred from totals or status alone:
  ///   COMPLETED - the action committed (stock-moving actions: the document is
  ///               recorded; settle/cancel: the transfer left its working state;
  ///               plain transitions commit the row and the state together).
  ///   PENDING   - the reservation row exists but the action has not finished.
  ///               Resume by replaying the SAME key and payload: the server
  ///               completes it once, or answers 409 if the payload differs.
  ///   ABSENT    - no row for this key. This does NOT prove the action never
  ///               ran or is not still in flight; it only means nothing is
  ///               committed under the key yet. Replaying the same key and
  ///               payload is safe (applied once, or refused with 409).
  /// It never exposes payload hashes, costs or other users' data, and it is
  /// scoped to the company and the transfer.
  async actionOutcomes(companyId: string, id: string, rawKey: string, actionAlias?: string) {
    const key = this.key(rawKey);
    const prefixes = this.storedPrefixes(actionAlias);
    const transfer = await this.findOne(companyId, id);
    const rows = await this.prisma.stockTransferAction.findMany({
      where: { companyId, transferId: id },
      orderBy: { createdAt: 'asc' },
    });
    const mine = rows.filter((row) => row.requestKey.slice(row.requestKey.indexOf(':') + 1) === key && (!prefixes || prefixes.includes(row.requestKey.slice(0, row.requestKey.indexOf(':')))));
    const done = new Set(rows.filter((row) => row.action === 'SETTLE_DONE').map((row) => row.requestKey.slice(row.requestKey.indexOf(':') + 1)));
    const reversals = rows.filter((row) => row.action === 'REVERSAL').length;
    const outcomes: Array<Record<string, unknown> & { state: string }> = mine.map((row) => {
      let state: 'COMPLETED' | 'PENDING' | 'REVIEW' | 'ALREADY_APPROVED' | 'DECISION_RECORDED';
      if (row.action === 'DISPATCH' || row.action === 'RECEIVE') {
        state = row.stockDocumentId ? 'COMPLETED' : 'PENDING';
      } else if (row.action === 'SETTLE') {
        // Completion needs the marker written with it. A settle row with no
        // marker that is no longer SETTLING (older data) cannot be proven.
        const suffix = row.requestKey.slice(row.requestKey.indexOf(':') + 1);
        state = done.has(suffix) ? 'COMPLETED' : transfer.status === 'SETTLING' ? 'PENDING' : 'REVIEW';
      } else if (row.action === 'SETTLE_ALREADY_DONE') {
        // Recorded by a request that reached the lock after another request had
        // already approved. This key did NOT apply the approval.
        state = 'ALREADY_APPROVED';
      } else {
        // Plain transitions, CREATE, CANCEL, RETURN and markers are committed
        // in the same transaction as the state change they record.
        state = 'COMPLETED';
      }
      return {
        action: row.action,
        requestKey: row.requestKey,
        state,
        resultVersion: row.resultVersion,
        stockDocumentId: row.stockDocumentId ?? null,
        recordedAt: row.createdAt,
        applied: state === 'COMPLETED' ? true : state === 'ALREADY_APPROVED' ? false : null,
      };
    });
    // A cancel after dispatch reverses documents one by one BEFORE its own row
    // is committed, under keys that do not carry the client key. Without a row
    // for this key, those partial reversals are unattributable: do not call it absent.
    // Configured-chain decisions are recorded with their own key before the
    // transfer changes state; read them as exact-key evidence. Only the decision
    // is proven: the transfer may still be waiting for further levels.
    const wanted = !prefixes ? ['APPROVE', 'REJECT', 'RETURN'] : ['APPROVE', 'REJECT', 'RETURN'].filter((kind) => prefixes.includes(kind === 'APPROVE' ? 'APPROVED' : kind === 'REJECT' ? 'REJECTED' : 'DRAFT'));
    const transitionDone = new Set(mine.map((row) => row.requestKey.slice(0, row.requestKey.indexOf(':'))));
    for (const kind of wanted) {
      const decided = await this.approvals.keyedDecision(companyId, 'StockTransfer', id, `${kind}:${key}`);
      if (!decided) continue;
      // The decision commits before the transfer transition. Only the decision is
      // proven here; the whole operation is complete only with the transition row
      // that endpoint writes under the same key. Replaying the same key finishes it.
      const finishing = kind === 'APPROVE' ? 'APPROVED' : kind === 'REJECT' ? 'REJECTED' : 'DRAFT';
      const transitioned = transitionDone.has(finishing);
      // An APPROVE is an accepted intermediate step when it is not the last
      // level of the policy it was recorded under. That is durable and final for
      // THIS request: no transition is owed. The last level owes the APPROVED
      // transition, so without that row it is "decision recorded, finalization pending".
      // Read from the decision's own frozen record, never the current policy:
      // an edited or reordered policy cannot change what this decision was.
      const accepted: boolean | null = kind === 'APPROVE' && !transitioned && decided.completesChain !== null && decided.completesChain !== undefined ? !decided.completesChain : null;
      const state = transitioned ? 'COMPLETED' : accepted === true ? 'ACCEPTED_STEP' : 'DECISION_RECORDED';
      outcomes.push({
        action: `CHAIN_${kind}`, requestKey: `${kind}:${key}`, state, resultVersion: null, stockDocumentId: null,
        recordedAt: decided.createdAt, applied: null, level: decided.level, scope: 'DECISION_ONLY',
        operationComplete: transitioned || accepted === true ? true : null,
        terminalPending: kind === 'APPROVE' && !transitioned && accepted === false ? 'FINAL_TRANSITION' : kind !== 'APPROVE' && !transitioned ? 'TRANSITION' : null,
      } as never);
    }
    const partialCancel = outcomes.length === 0 && reversals > 0 && transfer.status !== 'CANCELLED';
    return {
      transferId: id,
      key,
      state: partialCancel ? 'REVIEW' : outcomes.length === 0 ? 'ABSENT' : outcomes.some((o) => o.state === 'REVIEW') ? 'REVIEW' : outcomes.every((o) => o.state === 'COMPLETED') ? 'COMPLETED' : outcomes.every((o) => o.state === 'ALREADY_APPROVED') ? 'ALREADY_APPROVED' : outcomes.some((o) => o.state === 'DECISION_RECORDED') ? 'DECISION_RECORDED' : outcomes.every((o) => o.state === 'ACCEPTED_STEP' || o.state === 'COMPLETED') ? 'ACCEPTED_STEP' : 'PENDING',
      reason: partialCancel ? 'Partial reversal evidence exists for this transfer that cannot be attributed to this key.' : undefined,
      outcomes,
      // A cancel that stopped midway leaves the transfer claimed CANCELLING
      // with one REVERSAL row per movement it already undid: list them so what
      // was and was not reversed is visible, not only counted.
      partialReversals: partialCancel
        ? rows.filter((row) => row.action === 'REVERSAL').map((row) => ({ stockDocumentId: row.stockDocumentId ?? null, recordedAt: row.createdAt }))
        : undefined,
      transfer: { status: transfer.status, version: transfer.version },
    };
  }

  /// The document an interrupted stage created before it could be linked is
  /// findable: the stage writes it under a key derived from the reservation's
  /// own key. Returns null for a stage that writes no document.
  private transferDocKey(transferId: string, action: { action: string; requestKey: string }): string | null {
    const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 24);
    if (action.action === 'DISPATCH') return `transfer:${transferId}:dispatch:${hash(action.requestKey.slice('DISPATCH:'.length))}`;
    if (action.action === 'RECEIVE') return `transfer:${transferId}:receive:${hash(action.requestKey.slice('RECEIVE:'.length))}`;
    // The return document is keyed by the SETTLE reservation it belongs to.
    if (action.action === 'RETURN') return `transfer:${transferId}:return:${hash(`SETTLE:${action.requestKey.slice('RETURN:'.length)}`)}`;
    if (action.action === 'SETTLE') return `transfer:${transferId}:writeoff:${hash(action.requestKey)}`;
    return null;
  }

  async cancel(companyId: string, userId: string, id: string, key: string) {
    const safeKey = this.key(key);
    const row = await this.findOne(companyId, id);
    if (row.status === 'CANCELLED') return row;
    const actionKey = `CANCEL:${safeKey}`;
    const actionHash = this.hash({ id, action: 'CANCEL' });
    const existing = await this.prisma.stockTransferAction.findFirst({ where: { companyId, transferId: id, requestKey: actionKey } });
    if (existing) { if (existing.requestHash !== actionHash) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED_CANCEL', message: 'Idempotency key was reused for a different cancellation' }); return row; }
    if (['DRAFT', 'REVIEWED', 'REJECTED', 'APPROVED'].includes(row.status)) {
      return this.transition(companyId, userId, id, safeKey, [row.status], 'CANCELLED', { cancelledBy: userId, cancelledAt: new Date() });
    }
    if (row.status === 'SETTLEMENT_PENDING') throw new ConflictException({ code: 'STOCKXFER_CANCEL_PENDING_WRITEOFF', message: 'Approve or reconcile the pending write-off before cancellation' });
    if (['DISPATCHED', 'PARTIALLY_DISPATCHED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'SETTLED', 'DISPATCHING', 'RECEIVING', 'SETTLING', 'CANCELLING'].includes(row.status)) {
      // Claim the transfer before the first reversal. Every other stage moves
      // through transition(), which refuses a status it does not expect, so a
      // receipt arriving while the reversals run is refused instead of posting
      // on a transfer that is being cancelled and then never reversible.
      // A claim that finds the row changed refuses instead of half-cancelling.
      if (row.status !== 'CANCELLING') {
        const claimed = await this.prisma.stockTransfer.updateMany({
          where: { id, companyId, status: row.status, version: row.version },
          data: { status: 'CANCELLING', version: { increment: 1 } },
        });
        if (claimed.count !== 1) throw new ConflictException({ code: 'TRANSFER_CHANGED_RELOAD', message: 'Transfer changed; reload and retry' });
      }
      const actions = await this.prisma.stockTransferAction.findMany({
        where: { companyId, transferId: id, action: { in: ['RECEIVE', 'DISPATCH', 'RETURN', 'SETTLE'] } },
        orderBy: { createdAt: 'desc' },
      });
      const priority: Record<string, number> = { SETTLE: 0, RETURN: 1, RECEIVE: 2, DISPATCH: 3 };
      actions.sort((a,b)=>(priority[a.action] ?? 9)-(priority[b.action] ?? 9) || b.createdAt.getTime()-a.createdAt.getTime());
      for (const action of actions) {
        if (!action.stockDocumentId) {
          // An interrupted stage can leave its movement unlinked: posted but
          // not recorded on the reservation. Skipping it here was what
          // stranded goods in the transit warehouse while every counter and
          // report read zero. The document is found by its deterministic key,
          // linked, and then reversed like any other.
          const docKey = this.transferDocKey(id, action);
          const orphan = docKey
            ? await this.prisma.stockDocument.findFirst({ where: { companyId, idempotencyKey: docKey, deletedAt: null }, select: { id: true } })
            : null;
          if (!orphan) continue; // the stage never produced a document: nothing to undo
          action.stockDocumentId = orphan.id;
          await this.prisma.stockTransferAction.update({ where: { id: action.id }, data: { stockDocumentId: orphan.id } });
        }
        const reverseKey = `REVERSE:${action.stockDocumentId}`;
        const reversed = await this.prisma.stockTransferAction.findFirst({ where: { transferId: id, requestKey: reverseKey } });
        if (reversed) continue;
        const document = await this.documents.findOne(companyId, action.stockDocumentId, true) as { status?: string };
        // The document DTO lowercases its status. A posted movement is reversed;
        // an unposted draft of an interrupted attempt is simply discarded.
        if (document.status === 'posted') await this.documents.reverse(companyId, userId, action.stockDocumentId, true, null, true);
        else if (document.status === 'draft') await this.documents.discardDraft(companyId, userId, action.stockDocumentId, true);
        else if (document.status !== 'reversed') throw new ConflictException({ code: 'STOCKXFER_MOVEMENT_NOT_REVERSIBLE', message: 'A transfer movement is not in a reversible posted state' });
        await this.prisma.stockTransferAction.create({ data: { companyId, transferId: id, requestKey: reverseKey, requestHash: this.hash({ documentId: action.stockDocumentId }), action: 'REVERSAL', stockDocumentId: action.stockDocumentId, resultVersion: row.version } });
      }
      await this.prisma.$transaction(async tx => {
        await tx.$queryRaw(Prisma.sql`SELECT id FROM stock_transfers WHERE id=${id}::uuid AND "companyId"=${companyId}::uuid FOR UPDATE`);
        const current = await tx.stockTransfer.findFirst({ where: { id, companyId } });
        // Only the claim this cancellation made may be turned into CANCELLED.
        // Anything else means somebody else moved the transfer while the
        // movements were being reversed.
        if (!current || current.status !== 'CANCELLING') throw new ConflictException({ code: 'TRANSFER_CHANGED_RELOAD', message: 'Transfer changed and cannot be cancelled' });
        // The row is claimed CANCELLING above, so this is the one place it
        // becomes CANCELLED, after every movement it reversed has committed.
        await tx.stockTransfer.update({ where: { id }, data: { status: 'CANCELLED', cancelledBy: userId, cancelledAt: new Date(), version: { increment: 1 } } });
        // Every movement is reversed above before this row commits, so the
        // counters must return to zero with it: a cancelled transfer holds
        // nothing in transit, and the transfer report reads these counters.
        await tx.stockTransferLine.updateMany({
          where: { transferId: id },
          data: {
            dispatchedQuantity: 0, receivedQuantity: 0, returnedQuantity: 0,
            writtenOffQuantity: 0, reportedShortage: 0, reportedDamage: 0,
          },
        });
        const old = await tx.stockTransferAction.findFirst({ where: { transferId: id, requestKey: actionKey } });
        if (!old) await tx.stockTransferAction.create({ data: { companyId, transferId: id, requestKey: actionKey, requestHash: actionHash, action: 'CANCEL', resultVersion: current.version + 1 } });
        await this.auditInTx({ companyId, userId, action: 'CANCEL_AND_REVERSE', entity: 'stock_transfers', entityId: id }, tx);
      });
      const cancelled = await this.findOne(companyId, id);
      await this.notifyNextStages(cancelled);
      return cancelled;
    }
    throw new ConflictException({ code: 'STOCKXFER_CANCEL_STAGE', message: 'This transfer cannot be cancelled at its current stage' });
  }

  async report(companyId: string, query: { from?: string; to?: string; status?: string } = {}) {
    const rows = await this.list(companyId, { status: query.status });
    const filtered = rows.filter(row => (!query.from || row.transferDate >= this.day(query.from)) && (!query.to || row.transferDate <= this.day(query.to)));
    return { rows: filtered.map(row => ({ id: row.id, documentNumber: row.documentNumber, transferDate: row.transferDate,
      status: row.status, sourceBranchId: row.sourceBranchId, destinationBranchId: row.destinationBranchId,
      sourceWarehouseId: row.sourceWarehouseId, destinationWarehouseId: row.destinationWarehouseId,
      sourceWarehouse: row.sourceWarehouse, destinationWarehouse: row.destinationWarehouse,
      requested: row.lines.reduce((s,l)=>s.plus(l.requestedQuantity),new Prisma.Decimal(0)).toString(),
      dispatched: row.lines.reduce((s,l)=>s.plus(l.dispatchedQuantity),new Prisma.Decimal(0)).toString(),
      received: row.lines.reduce((s,l)=>s.plus(l.receivedQuantity),new Prisma.Decimal(0)).toString(),
      inTransit: row.lines.reduce((s,l)=>s.plus(l.dispatchedQuantity).minus(l.receivedQuantity).minus(l.returnedQuantity).minus(l.writtenOffQuantity),new Prisma.Decimal(0)).toString(),
      differences: row.lines.reduce((s,l)=>s.plus(l.reportedShortage).plus(l.reportedDamage),new Prisma.Decimal(0)).toString() })) };
  }

  private async transition(companyId: string, userId: string, id: string, key: string, allowed: string[], status: string, extra: Record<string, unknown>) {
    const requestKey = `${status}:${this.key(key)}`;
    // The fingerprint is the user's intent, not the server clock: timestamps in
    // `extra` change on every call and would turn a legitimate same-key replay
    // into a 409. Actor and stable fields (reason) are kept.
    const stable = Object.fromEntries(Object.entries(extra).filter(([, value]) => !(value instanceof Date)).sort(([a], [b]) => a.localeCompare(b)));
    const hash = this.hash({ id, status, actor: userId, stable });
    await this.prisma.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM stock_transfers WHERE id=${id}::uuid AND "companyId"=${companyId}::uuid FOR UPDATE`);
      const row = await tx.stockTransfer.findFirst({ where: { id, companyId } });
      if (!row) throw new NotFoundException({ code: 'STOCK_TRANSFER_NOT_FOUND', message: 'Stock transfer not found' });
      const previous = await tx.stockTransferAction.findFirst({ where: { transferId: id, requestKey } });
      if (previous) { if (previous.requestHash !== hash) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED_ACTION', message: 'Idempotency key was reused with a different action' }); return; }
      if (!allowed.includes(row.status)) throw new ConflictException({ code: 'STOCKXFER_STAGE_INVALID', message: `Cannot transition transfer from ${row.status} to ${status}` });
      const updated = await tx.stockTransfer.updateMany({ where: { id, companyId, status: row.status, version: row.version }, data: { status, version: { increment: 1 }, ...extra } as never });
      if (updated.count !== 1) throw new ConflictException({ code: 'TRANSFER_CHANGED_RELOAD', message: 'Transfer changed; reload and retry' });
      await tx.stockTransferAction.create({ data: { companyId, transferId: id, requestKey, requestHash: hash, action: status, resultVersion: row.version + 1 } });
      await this.auditInTx({ companyId, userId, action: status, entity: 'stock_transfers', entityId: id }, tx);
    });
    const updated = await this.findOne(companyId, id);
    await this.notifyNextStages(updated);
    return updated;
  }

  /// Runs after the transfer step has committed. A failure to raise an alert must never
  /// turn a transfer that moved into an error. Note the 30-minute notification scan is
  /// NOT a backstop here: it reads no transfer tables, so an alert lost in this catch
  /// stays lost until the transfer's next status change raises it again.
  private async notifyNextStages(transfer: Awaited<ReturnType<StockTransfersService['findOne']>>) {
    try {
      await this.notifyNextStagesUnsafe(transfer);
    } catch {
      // Swallowed on purpose (see above); a periodic rescan for transfers is
      // not built - it is on the held list with the transfer-age reminders.
    }
  }

  private async notifyNextStagesUnsafe(transfer: Awaited<ReturnType<StockTransfersService['findOne']>>) {
    const stages: string[] = [];
    // A configured chain announces the level that is actually waiting, not the
    // generic "awaiting approval". That is what makes the alert land in front
    // of the right person: the kind carries the level's own permission.
    const chain = await this.chainFor(transfer.companyId, transfer);
    if (transfer.status === 'PENDING_APPROVAL' && chain.source === 'POLICY') {
      const current = await this.approvals.stateFor(
        transfer.companyId,
        chain,
        'StockTransfer',
        transfer.id,
        transfer.submittedAt,
      );
      const level = chain.levels.find((candidate) => candidate.level === current.state.pendingLevel);
      // Only the level that is waiting keeps an open task: the "awaiting
      // review" alert raised at draft time and any earlier stage must go.
      await this.notifications.resolveEntity(
        transfer.companyId,
        'StockTransfer',
        transfer.id,
        level ? [STOCK_TRANSFER_LEVEL_PENDING] : [],
      );
      for (const type of level ? [STOCK_TRANSFER_LEVEL_PENDING] : []) {
        await this.notifyStage(transfer, type, level ?? undefined);
      }
      return;
    }
    // A returned request is the requester's own news, and it must reach them
    // rather than the approvers who have just finished with it.
    if (transfer.status === 'DRAFT' && transfer.returnedAt) {
      // The approvers have finished with it: their open tasks must not outlive
      // the return.
      await this.notifications.resolveEntity(
        transfer.companyId,
        'StockTransfer',
        transfer.id,
        [STOCK_TRANSFER_RETURNED],
      );
      await this.notifications.raise({
        recipientUserId: transfer.createdBy,
        companyId: transfer.companyId,
        branchId: transfer.sourceBranchId,
        warehouseId: transfer.sourceWarehouseId,
        type: STOCK_TRANSFER_RETURNED,
        titleAr: 'تحويل أُعيد للتعديل',
        titleEn: 'Transfer returned for amendment',
        bodyAr: `أُعيد التحويل ${transfer.documentNumber} للتعديل: ${transfer.returnReason ?? ''}`,
        bodyEn: `Transfer ${transfer.documentNumber} was returned for amendment: ${transfer.returnReason ?? ''}`,
        entityType: 'StockTransfer',
        entityId: transfer.id,
        entityRef: transfer.documentNumber,
        actionPath: `/inventory/stock-transfers?transferId=${encodeURIComponent(transfer.id)}`,
        dedupe: dedupeKey({ type: STOCK_TRANSFER_RETURNED, entityId: transfer.id }),
      });
      return;
    }
    if (transfer.status === 'DRAFT') stages.push(STOCK_TRANSFER_REVIEW_REQUIRED);
    if (transfer.status === 'REVIEWED') stages.push(STOCK_TRANSFER_APPROVAL_REQUIRED);
    if (['APPROVED', 'PARTIALLY_DISPATCHED', 'PARTIALLY_RECEIVED'].includes(transfer.status) &&
        transfer.lines.some(line => line.dispatchedQuantity.lt(line.requestedQuantity))) {
      stages.push(STOCK_TRANSFER_DISPATCH_REQUIRED);
    }
    if (['DISPATCHED', 'PARTIALLY_DISPATCHED', 'PARTIALLY_RECEIVED'].includes(transfer.status) &&
        transfer.lines.some(line => line.dispatchedQuantity.gt(line.receivedQuantity.add(line.returnedQuantity).add(line.writtenOffQuantity)))) {
      stages.push(STOCK_TRANSFER_RECEIPT_REQUIRED);
    }
    if (['PARTIALLY_RECEIVED', 'RECEIVED', 'SETTLED'].includes(transfer.status)) {
      stages.push(STOCK_TRANSFER_RECEIVED);
    }
    if (transfer.status === 'SETTLEMENT_PENDING') stages.push(STOCK_TRANSFER_SETTLEMENT_APPROVAL_REQUIRED);
    if (['RECEIVED', 'SETTLED'].includes(transfer.status)) stages.push(STOCK_TRANSFER_CLOSE_REQUIRED);
    // Keep the current human task visible until it is completed; close the
    // previous stage so a dispatched task does not linger after receipt.
    await this.notifications.resolveEntity(
      transfer.companyId,
      'StockTransfer',
      transfer.id,
      stages,
    );
    for (const type of stages) await this.notifyStage(transfer, type);
    await this.notifyRequesterOutcome(transfer);
  }

  /// Tells the person who asked what was decided. Addressed to them alone: the
  /// row carries their user id, so a colleague in the same branch with the same
  /// permission does not read it.
  private async notifyRequesterOutcome(transfer: Awaited<ReturnType<StockTransfersService['findOne']>>) {
    const approved = transfer.status === 'APPROVED';
    const rejected = transfer.status === 'REJECTED';
    if (!approved && !rejected) return;
    const decidedBy = approved ? transfer.approvedBy : transfer.rejectedBy;
    if (decidedBy && decidedBy === transfer.createdBy) return;
    const decidedAt = approved ? transfer.approvedAt : transfer.rejectedAt;
    const type = approved ? DOCUMENT_APPROVED : DOCUMENT_REJECTED;
    const reason = (transfer.rejectionReason ?? '').trim();
    await this.notifications.raise({
      companyId: transfer.companyId,
      branchId: transfer.sourceBranchId,
      warehouseId: transfer.sourceWarehouseId,
      type,
      recipientUserId: transfer.createdBy,
      titleAr: approved ? 'تم اعتماد طلب التحويل' : 'تم رفض طلب التحويل',
      titleEn: approved ? 'Your transfer request was approved' : 'Your transfer request was rejected',
      bodyAr: approved
        ? `اعتُمد التحويل ${transfer.documentNumber} ويمكن تسليمه الآن.`
        : `رُفض التحويل ${transfer.documentNumber}${reason ? `: ${reason}` : ''}.`,
      bodyEn: approved
        ? `Transfer ${transfer.documentNumber} was approved and can now be dispatched.`
        : `Transfer ${transfer.documentNumber} was rejected${reason ? `: ${reason}` : ''}.`,
      entityType: 'StockTransfer',
      entityId: transfer.id,
      entityRef: transfer.documentNumber,
      actionPath: `/inventory/stock-transfers?transferId=${encodeURIComponent(transfer.id)}`,
      dedupe: dedupeKey({ type, entityId: transfer.id, suffix: String(decidedAt ? decidedAt.getTime() : 0) }),
    });
  }

  private async notifyStage(
    transfer: Awaited<ReturnType<StockTransfersService['findOne']>>,
    type: string,
    level?: { level: number; nameEn: string; nameAr: string; permission: string; roleCode?: string | null },
  ) {
    const destinationStage = type === STOCK_TRANSFER_RECEIPT_REQUIRED ||
      type === STOCK_TRANSFER_SETTLEMENT_APPROVAL_REQUIRED ||
      type === STOCK_TRANSFER_CLOSE_REQUIRED;
    const warehouse = destinationStage ? transfer.destinationWarehouse : transfer.sourceWarehouse;
    const fromName = transfer.sourceWarehouse.nameAr || transfer.sourceWarehouse.nameEn;
    const toName = transfer.destinationWarehouse.nameAr || transfer.destinationWarehouse.nameEn;
    const documentNumber = transfer.documentNumber;
    const date = transfer.transferDate.toISOString().slice(0, 10);
    const labels: Record<string, { titleAr: string; titleEn: string; bodyAr: string; bodyEn: string }> = {
      [STOCK_TRANSFER_REVIEW_REQUIRED]: {
        titleAr: 'طلب تحويل بانتظار المراجعة', titleEn: 'Transfer awaiting review',
        bodyAr: `التحويل ${documentNumber} من ${fromName} إلى ${toName} بتاريخ ${date} بانتظار المراجعة.`,
        bodyEn: `Transfer ${documentNumber} from ${fromName} to ${toName}, dated ${date}, is awaiting review.`,
      },
      [STOCK_TRANSFER_APPROVAL_REQUIRED]: {
        titleAr: 'تحويل بانتظار الاعتماد', titleEn: 'Transfer awaiting approval',
        bodyAr: `التحويل ${documentNumber} من ${fromName} إلى ${toName} بتاريخ ${date} بانتظار الاعتماد.`,
        bodyEn: `Transfer ${documentNumber} from ${fromName} to ${toName}, dated ${date}, is awaiting approval.`,
      },
      [STOCK_TRANSFER_DISPATCH_REQUIRED]: {
        titleAr: 'تحويل معتمد بانتظار التسليم', titleEn: 'Approved transfer awaiting dispatch',
        bodyAr: `التحويل ${documentNumber} من ${fromName} إلى ${toName} بتاريخ ${date} بانتظار التسليم من المخزن المصدر.`,
        bodyEn: `Transfer ${documentNumber} from ${fromName} to ${toName}, dated ${date}, is awaiting dispatch from the source warehouse.`,
      },
      [STOCK_TRANSFER_RECEIPT_REQUIRED]: {
        titleAr: 'بضاعة بالطريق بانتظار الاستلام', titleEn: 'Goods in transit awaiting receipt',
        bodyAr: `تم تسليم التحويل ${documentNumber} من ${fromName} بتاريخ ${date} إلى البضاعة بالطريق. يُرجى استكمال الاستلام أو الإبلاغ عن الفروق في ${toName}.`,
        bodyEn: `Transfer ${documentNumber} was dispatched from ${fromName} on ${date}. Complete receipt or report differences at ${toName}.`,
      },
      [STOCK_TRANSFER_RECEIVED]: {
        titleAr: 'تم استلام بضاعة التحويل', titleEn: 'Transfer goods received',
        bodyAr: `تم تسجيل استلام التحويل ${documentNumber} في ${toName} بتاريخ ${date}.`,
        bodyEn: `Receipt for transfer ${documentNumber} was recorded at ${toName} on ${date}.`,
      },
      [STOCK_TRANSFER_SETTLEMENT_APPROVAL_REQUIRED]: {
        titleAr: 'فروق تحويل بانتظار الاعتماد', titleEn: 'Transfer differences awaiting approval',
        bodyAr: `التحويل ${documentNumber} من ${fromName} إلى ${toName} بتاريخ ${date} لديه فروق بانتظار اعتماد التسوية.`,
        bodyEn: `Transfer ${documentNumber} from ${fromName} to ${toName}, dated ${date}, has differences awaiting settlement approval.`,
      },
      [STOCK_TRANSFER_LEVEL_PENDING]: {
        titleAr: level ? `اعتماد التحويل — ${level.nameAr}` : 'اعتماد تحويل',
        titleEn: level ? `Transfer approval — ${level.nameEn}` : 'Transfer approval',
        bodyAr: `التحويل ${documentNumber} من ${fromName} إلى ${toName} بتاريخ ${date} بانتظار المستوى ${level?.level ?? ''} من الاعتماد.`,
        bodyEn: `Transfer ${documentNumber} from ${fromName} to ${toName}, dated ${date}, is awaiting approval level ${level?.level ?? ''}.`,
      },
      [STOCK_TRANSFER_CLOSE_REQUIRED]: {
        titleAr: 'تحويل مكتمل بانتظار الإغلاق', titleEn: 'Completed transfer awaiting closure',
        bodyAr: `اكتمل استلام وتسوية التحويل ${documentNumber} بين ${fromName} و${toName} بتاريخ ${date}؛ يمكن إغلاقه.`,
        bodyEn: `Transfer ${documentNumber} between ${fromName} and ${toName} was received and reconciled on ${date}; it can be closed.`,
      },
    };
    const label = labels[type];
    if (!label) return;
    await this.notifications.raise({
      companyId: transfer.companyId,
      branchId: destinationStage ? transfer.destinationBranchId : transfer.sourceBranchId,
      warehouseId: warehouse.id,
      type,
      ...label,
      entityType: 'StockTransfer',
      entityId: transfer.id,
      entityRef: documentNumber,
      actionPath: `/inventory/stock-transfers?transferId=${encodeURIComponent(transfer.id)}`,
      // A configured level names the permission that may close it, so the
      // alert names that permission rather than the kind's default.
      permission: level?.permission ?? null,
      // A level that names a role is for that role's holders only; the earlier
      // level's manager does not keep seeing the task after deciding.
      audienceRoles: level?.roleCode ? [level.roleCode] : null,
      // A transfer's current task is one deduplicated alert, even if the
      // shipment arrives in several dispatch/receipt batches.
      dedupe: dedupeKey({ type, entityId: transfer.id }),
    });
  }

  private async transitWarehouse(companyId: string, branchId: string, userId: string) {
    const existing = await this.prisma.warehouse.findFirst({ where: { companyId, branchId, isTransit: true, deletedAt: null } });
    if (existing) return existing;
    try {
      return await this.prisma.warehouse.create({ data: { companyId, branchId, code: `TRANSIT-${branchId.slice(0,8)}`, nameEn: 'Goods in transit', nameAr: 'بضاعة بالطريق', isTransit: true, isDefault: false, isActive: true, createdBy: userId } });
    } catch {
      const created = await this.prisma.warehouse.findFirst({ where: { companyId, branchId, isTransit: true, deletedAt: null } });
      if (created) return created;
      throw new ConflictException({ code: 'STOCKXFER_TRANSIT_WAREHOUSE', message: 'Could not initialize the company transit warehouse' });
    }
  }

  private async postIfDraft(companyId: string, userId: string, id: string) {
    const doc = await this.documents.findOne(companyId, id, true);
    // The document DTO lowercases its status; an earlier attempt that already
    // posted must be found here, or its retry posts a second time and fails,
    // leaving the transfer stuck mid-stage.
    if ((doc as { status?: string }).status === 'posted') return doc;
    return this.documents.post(companyId, userId, id, true);
  }
  private stageQuantities(lines: Array<{ id: string; itemId: string; lineNumber: number; requestedQuantity: Prisma.Decimal; dispatchedQuantity: Prisma.Decimal; receivedQuantity: Prisma.Decimal; returnedQuantity: Prisma.Decimal; writtenOffQuantity: Prisma.Decimal; sourceBatchId: string | null; transitBatchId: string | null; sourceStorageLocationId: string | null; toStorageLocationId: string | null; unitName: string | null; unitCost: Prisma.Decimal; notes: string | null }>, input: StageLineInput[] | undefined, stage: 'dispatch'|'receive') {
    const remaining = (line: typeof lines[number]) => stage === 'dispatch'
      ? line.requestedQuantity.sub(line.dispatchedQuantity)
      : line.dispatchedQuantity.sub(line.receivedQuantity).sub(line.returnedQuantity).sub(line.writtenOffQuantity);
    // No list at all means "the whole remaining quantity". An EMPTY list is a client that lost its lines (for
    // example a digit it could not read), so it is refused instead of moving everything.
    if (Array.isArray(input) && input.length === 0) throw new BadRequestException({ code: 'STOCKXFER_NOTHING_AVAILABLE', message: 'No quantities were sent for this action' });
    const source = input?.length ? input : lines.filter(x => remaining(x).gt(0)).map(x => ({ lineId: x.id, quantity: remaining(x).toString() }));
    if (!source.length) throw new BadRequestException({ code: 'STOCKXFER_NOTHING_AVAILABLE', message: 'No quantities are available for this action' });
    const seen = new Set<string>();
    return source.map(x => {
      const line = lines.find(l => l.id === x.lineId); if (!line || seen.has(x.lineId)) throw new BadRequestException({ code: 'STOCKXFER_LINE_UNKNOWN', message: 'Unknown or repeated transfer line' }); seen.add(x.lineId);
      const quantity = this.positive(x.quantity, 'quantity');
      const available = stage==='dispatch' ? line.requestedQuantity.sub(line.dispatchedQuantity) : line.dispatchedQuantity.sub(line.receivedQuantity).sub(line.returnedQuantity).sub(line.writtenOffQuantity);
      if (quantity.gt(available)) throw new BadRequestException({ code: 'STOCKXFER_QTY_EXCEEDS', message: `Quantity exceeds the ${stage==='dispatch'?'undispatched':'in-transit'} quantity` });
      if (stage==='receive' && line.sourceBatchId && !line.transitBatchId) throw new ConflictException({ code: 'STOCKXFER_TRANSIT_LOT', message: 'Transit lot is not available; refresh the transfer' });
      return { line, quantity };
    });
  }
  private positive(v: string|number, label: string) { return this.nonnegative(v,label).gt(0) ? this.nonnegative(v,label) : (()=>{throw new BadRequestException({ code: 'STOCKXFER_NUMBER_INVALID', message: `${label} must be greater than zero` })})(); }
  private nonnegative(v: string|number, label: string) { let n: Prisma.Decimal; try { n = new Prisma.Decimal(String(v)); } catch { throw new BadRequestException({ code: 'STOCKXFER_NUMBER_INVALID', message: `${label} must be numeric` }); } if (!n.isFinite() || n.lessThan(0) || !n.equals(n.toDecimalPlaces(4))) throw new BadRequestException({ code: 'STOCKXFER_NUMBER_INVALID', message: `${label} must be non-negative with at most four decimal places` }); return n; }
  private key(v: string) { const key=String(v??'').trim(); if (!key || key.length>120) throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_INVALID', message: 'A valid idempotency key is required' }); if (!/^[A-Za-z0-9_-]{8,100}$/.test(key)) throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_INVALID', message: 'Idempotency keys use 8 to 100 letters, digits, - or _' }); return key; }
  private hash(v: unknown) { return createHash('sha256').update(JSON.stringify(v)).digest('hex'); }
  private day(v: string) { const s=String(v??'').slice(0,10), d=new Date(`${s}T00:00:00.000Z`); if (!/^\d{4}-\d{2}-\d{2}$/.test(s)||Number.isNaN(d.getTime())||d.toISOString().slice(0,10)!==s) throw new BadRequestException({ code: 'STOCKXFER_DATE_INVALID', message: 'A valid YYYY-MM-DD date is required' }); return d; }
}
function randomSuffix() { return randomUUID().slice(0, 8).toUpperCase(); }
