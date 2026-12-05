import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma, StockDocumentKind } from '@prisma/client';
import { createHash } from 'crypto';
import { NotificationsService } from '../notifications/notifications.service';
import { STOCKTAKE_PENDING_APPROVAL, dedupeKey } from '../notifications/notification-kinds';

import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { StockLedgerService } from '../../common/warehouse/stock-ledger.service';
import { WarehouseScope, WarehouseService } from '../../common/warehouse/warehouse.service';
import { resolveUnitSelection } from '../../common/units/unit-math';
import { companyTodayDate, dayInZone } from '../../common/time/company-today';
import { DocumentNumberService } from '../accounting/document-number.service';
import { StockDocumentsService } from './stock-documents.service';
import { CompanySettingsService } from '../../common/settings/company-settings.module';

const MONEY_SCALE = 4;

/// A refusal that belongs to one submitted line, keyed the way the app already
/// places per-line reasons (`lines.3.countedQuantity`). The counter then reads
/// the sentence under the line that needs fixing instead of one message for the
/// whole save. Used only where the service already knows which line it is
/// refusing; the general sentence stays in `message` for older clients.
const LINE_REASONS: Record<string, string> = {
  UNIT_NOT_OF_ITEM: 'الوحدة المختارة لا تتبع هذا الصنف',
  UNIT_NOT_DEFINED: 'هذه الوحدة غير معرّفة للصنف؛ راجع وحدات الصنف أو أدخل الكمية بالوحدة الأساسية',
  UNIT_INACTIVE: 'هذه الوحدة موقوفة ولا تُستخدم',
  UNIT_LINE_PROBLEM: 'هذه الوحدة غير مسموحة لهذا الغرض',
  UNIT_WHOLE_ONLY: 'هذه الوحدة تُعدّ بأعداد صحيحة فقط؛ أدخل عددًا صحيحًا',
  UNIT_CONVERTED_ZERO: 'الكمية بعد التحويل صفر؛ راجع معامل الوحدة والكمية',
};

/// Adds the line key to a refusal the unit helper already threw. The exception
/// itself is kept (same class, same status, same code) so nothing downstream
/// changes shape; only the `errors` map the app reads is added.
function withLineErrors(lineKey: string, error: unknown): unknown {
  if (!(error instanceof HttpException)) return error;
  const body = error.getResponse();
  if (!body || typeof body !== 'object' || 'errors' in body) return error;
  const reason = LINE_REASONS[String((body as { code?: unknown }).code ?? '')];
  if (!reason) return error;
  (body as Record<string, unknown>).errors = { [lineKey]: reason };
  return error;
}

/// A counting session, from "the doors are shut" to "the difference is booked".
///
/// The session exists because counting is not instantaneous: the system figure
/// must stop moving while a person walks the shelves, and the difference must
/// be approved once by somebody who did not count it. Without the session those
/// two facts have nowhere to live, and a count becomes an adjustment typed by
/// whoever holds the keyboard.
@Injectable()
export class StockTakesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly warehouses: WarehouseService,
    private readonly ledger: StockLedgerService,
    private readonly numbers: DocumentNumberService,
    private readonly documents: StockDocumentsService,
    private readonly audit: AuditService,
    private readonly settings: CompanySettingsService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  /// The audit row is written in the same transaction as the count it records,
  /// so a failed audit write rolls the count back instead of losing the trace.
  private async auditInTx(input: Parameters<AuditService['record']>[0], tx: Prisma.TransactionClient): Promise<void> {
    const audit = this.audit as unknown as { recordRequired?: (i: unknown, t: unknown) => Promise<void>; record: (i: unknown) => Promise<void> };
    if (typeof audit.recordRequired === 'function') return audit.recordRequired(input, tx);
    return audit.record(input);
  }

  async list(
    companyId: string,
    query: { status?: string; warehouseId?: string; page?: number; pageSize?: number } = {},
    scope: WarehouseScope = null,
    warehouseIds?: string[],
  ) {
    const page = Math.max(query.page ?? 1, 1);
    const pageSize = Math.min(Math.max(query.pageSize ?? 50, 1), 200);
    const where: Prisma.StockTakeSessionWhereInput = {
      companyId,
      ...(scope !== null ? { branchId: { in: scope } } : {}),
      ...(warehouseIds !== undefined || query.warehouseId
        ? {
            warehouseId: {
              in:
                warehouseIds !== undefined
                  ? query.warehouseId
                    ? warehouseIds.filter((id) => id === query.warehouseId)
                    : warehouseIds
                  : [query.warehouseId!],
            },
          }
        : {}),
      ...(query.status ? { status: query.status.toUpperCase() } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.stockTakeSession.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          warehouse: { select: { code: true, nameEn: true, nameAr: true } },
          _count: { select: { lines: true } },
        },
      }),
      this.prisma.stockTakeSession.count({ where }),
    ]);
    return {
      items: rows.map((row) => this.toSummary(row)),
      total,
      page,
      pageSize,
    };
  }

  async findOne(companyId: string, id: string, scope: WarehouseScope = null) {
    const session = await this.prisma.stockTakeSession.findFirst({
      where: {
        id,
        companyId,
        ...(scope !== null ? { branchId: { in: scope } } : {}),
      },
      include: {
        warehouse: { select: { id: true, code: true, nameEn: true, nameAr: true } },
        lines: {
          orderBy: { id: 'asc' },
          include: {
            item: { select: { id: true, code: true, nameEn: true, nameAr: true, unit: true } },
            batch: { select: { id: true, batchNumber: true, expiryDate: true } },
          },
        },
      },
    });
    if (!session) throw new NotFoundException({ code: 'STOCK_TAKE_SESSION_NOT_FOUND', message: 'Stock-take session not found' });

    const shelfIds = [...new Set(session.lines.map((l) => (l as { storageLocationId?: string | null }).storageLocationId).filter((x): x is string => !!x))];
    const shelves = shelfIds.length
      ? await this.prisma.storageLocation.findMany({ where: { id: { in: shelfIds }, companyId }, select: { id: true, code: true, nameEn: true, nameAr: true } })
      : [];
    const lines = session.lines.map((line) => ({
      id: line.id,
      storageLocationId: (line as { storageLocationId?: string | null }).storageLocationId ?? null,
      storageLocationCode: shelves.find((x) => x.id === (line as { storageLocationId?: string | null }).storageLocationId)?.code ?? null,
      storageLocationNameEn: shelves.find((x) => x.id === (line as { storageLocationId?: string | null }).storageLocationId)?.nameEn ?? null,
      storageLocationNameAr: shelves.find((x) => x.id === (line as { storageLocationId?: string | null }).storageLocationId)?.nameAr ?? null,
      itemId: line.itemId,
      itemCode: line.item.code,
      itemNameEn: line.item.nameEn,
      itemNameAr: line.item.nameAr,
      unit: line.item.unit,
      batchId: line.batchId,
      batchNumber: line.batch?.batchNumber ?? null,
      expiryDate: line.batch?.expiryDate ?? null,
      systemQuantity: line.systemQuantity.toFixed(MONEY_SCALE),
      countedQuantity: line.countedQuantity?.toFixed(MONEY_SCALE) ?? null,
      unitCost: line.unitCost.toFixed(MONEY_SCALE),
      varianceQuantity: line.varianceQuantity.toFixed(MONEY_SCALE),
      varianceValue: line.varianceValue.toFixed(MONEY_SCALE),
      countedAt: line.countedAt,
      notes: line.notes,
    }));
    // A quantity found on a shelf that the unlocated bucket of the same item
    // (and lot) is short by is a stock ASSIGNMENT, not a stock difference: the
    // goods were always there, they only had no shelf. It moves no quantity and
    // no value in total, so it is shown apart from the real variance.
    const neutral = new Map<string, number>();
    const groups = new Map<string, typeof lines>();
    for (const line of lines) {
      const key = `${line.itemId}|${line.batchId ?? ''}`;
      groups.set(key, [...(groups.get(key) ?? []), line]);
    }
    for (const rows of groups.values()) {
      const unlocated = rows.find((r) => r.storageLocationId === null && Number(r.varianceQuantity) < 0);
      if (!unlocated) continue;
      // Value-neutral only when the shelf row and the unlocated row carry the
      // same frozen unit cost. Otherwise moving the quantity would change value,
      // so the pair stays a real variance and nothing is hidden as neutral.
      const found = rows.filter((r) =>
        r.storageLocationId !== null &&
        Number(r.varianceQuantity) > 0 &&
        Math.abs(Number(r.unitCost) - Number(unlocated.unitCost)) < 0.00005);
      const foundTotal = found.reduce((sum, r) => sum + Number(r.varianceQuantity), 0);
      const moved = Math.min(foundTotal, -Number(unlocated.varianceQuantity));
      if (moved <= 0) continue;
      neutral.set(unlocated.id, moved);
      let left = moved;
      for (const r of found) {
        const part = Math.min(left, Number(r.varianceQuantity));
        if (part > 0) neutral.set(r.id, part);
        left -= part;
      }
    }
    const classified = lines.map((line) => {
      const moved = neutral.get(line.id) ?? 0;
      const variance = Number(line.varianceQuantity);
      const real = variance === 0 ? 0 : variance > 0 ? variance - moved : variance + moved;
      return {
        ...line,
        assignmentQuantity: moved.toFixed(MONEY_SCALE),
        realVarianceQuantity: real.toFixed(MONEY_SCALE),
        // A line nobody counted is not a match: its quantity was never
        // checked, so calling it a match would report a clean shelf the
        // counter never looked at.
        varianceKind: line.countedQuantity === null ? 'UNCOUNTED' : variance === 0 ? 'MATCH' : moved === 0 ? 'VARIANCE' : real === 0 ? 'ASSIGNMENT' : 'MIXED',
      };
    });
    const netVarianceValue = classified.reduce(
      (sum, line) => sum + Number(line.realVarianceQuantity) * Number(line.unitCost),
      0,
    );
    const variances = lines.filter((line) => Number(line.varianceQuantity) !== 0);
    return {
      ...this.toSummary(session),
      lines: classified,
      assignedQuantity: [...neutral.values()].reduce((a, b) => a + b, 0) / 2,
      realVarianceValue: netVarianceValue.toFixed(MONEY_SCALE),
      varianceCount: variances.length,
      varianceValue: variances
        .reduce((sum, line) => sum + Number(line.varianceValue), 0)
        .toFixed(MONEY_SCALE),
      countedLines: lines.filter((line) => line.countedQuantity !== null).length,
      totalLines: lines.length,
      // A partial count is allowed: the lines nobody counted keep the quantity
      // they had and post no difference. They are listed on their own so the
      // reviewer and the printed sheet can see what was left out.
      uncountedCount: classified.filter((line) => line.countedQuantity === null).length,
      // Built from the classified lines, so a blind count that withholds the
      // system quantity withholds it here too: the section names what was not
      // counted without telling the counter the answer.
      uncountedLines: classified
        .filter((line) => line.countedQuantity === null)
        .map((line) => ({
          lineId: line.id,
          itemId: line.itemId,
          itemCode: line.itemCode,
          itemNameEn: line.itemNameEn,
          itemNameAr: line.itemNameAr,
          unit: line.unit,
          ...(line.systemQuantity !== undefined ? { systemQuantity: line.systemQuantity } : {}),
        })),
    };
  }

  private createKey(raw: string): string {
    const key = String(raw).trim();
    if (!key || key.length > 120) throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_INVALID', message: 'The request key must be 1 to 120 characters.' });
    return key;
  }

  private async keyedSession(companyId: string, userId: string, key: string) {
    const rows = await this.prisma.$queryRaw<Array<{ id: string; createRequestHash: string | null }>>(Prisma.sql`
      SELECT id, "createRequestHash" FROM "stock_take_sessions"
       WHERE "companyId"=${companyId}::uuid AND "createdBy"=${userId}::uuid AND "createRequestKey"=${key} LIMIT 1`);
    return rows[0] ?? null;
  }

  /// Read-only: what is committed under one create key for THIS actor. COMPLETED
  /// means the session exists (its status is whatever it is now). ABSENT only
  /// means nothing is committed under the key yet: it never proves the request
  /// will not still commit. Replaying the same key and content is safe.
  /// Never exposes the fingerprint, costs or other users' counts.
  async createOutcome(companyId: string, userId: string, rawKey: string, scope: WarehouseScope = null) {
    const key = this.createKey(rawKey);
    const prior = await this.keyedSession(companyId, userId, key);
    if (!prior) return { key, state: 'ABSENT' as const, session: null };
    const row = await this.prisma.stockTakeSession.findFirst({
      where: { id: prior.id, companyId },
      select: { id: true, code: true, status: true, scope: true, warehouseId: true, branchId: true, createdAt: true },
    });
    if (!row) return { key, state: 'ABSENT' as const, session: null };
    if (scope !== null && !scope.includes(row.branchId)) return { key, state: 'ABSENT' as const, session: null };
    return { key, state: 'COMPLETED' as const, session: { id: row.id, code: row.code, status: row.status, scope: row.scope, warehouseId: row.warehouseId, createdAt: row.createdAt } };
  }

  /// Opens a session and freezes what the system believes, right now.
  ///
  /// The freeze is the whole point: a receipt posted while somebody is counting
  /// must not silently change the target, so the quantities compared against are
  /// the ones written here.
  async start(
    companyId: string,
    userId: string,
    dto: {
      branchId?: string | null;
      warehouseId: string;
      scope?: 'FULL' | 'PARTIAL';
      itemIds?: string[];
      notes?: string;
    },
    scope: WarehouseScope = null,
    rawKey?: string | null,
  ) {
    // Optional client key. Without one the legacy behaviour applies and the
    // outcome of a lost response cannot be reconciled by key.
    const key = rawKey === undefined || rawKey === null || rawKey === '' ? null : this.createKey(rawKey);
    const fingerprint = createHash('sha256').update(JSON.stringify({
      company: companyId, actor: userId, warehouseId: dto.warehouseId,
      scope: dto.scope ?? 'FULL', itemIds: [...new Set((dto.itemIds ?? []).filter(Boolean))].sort(),
      notes: dto.notes?.trim() || null,
    })).digest('hex');
    if (key) {
      const prior = await this.keyedSession(companyId, userId, key);
      if (prior) {
        if (prior.createRequestHash !== fingerprint) {
          throw new ConflictException({ code: 'STOCKTAKE_KEY_REUSED', message: 'This request key was already used for a different count. Nothing was created. Review the earlier count or start a new one with a new request.' });
        }
        return this.findOne(companyId, prior.id, scope);
      }
    }
    const warehouse = await this.prisma.warehouse.findFirst({
      where: { id: dto.warehouseId, companyId, deletedAt: null, isActive: true },
      select: { id: true, branchId: true },
    });
    if (!warehouse) throw new NotFoundException({ code: 'WAREHOUSE_NOT_FOUND', message: 'Warehouse not found' });
    if (scope !== null && !scope.includes(warehouse.branchId)) {
      throw new BadRequestException({ code: 'STOCKTAKE_BRANCH_FORBIDDEN', message: 'This warehouse belongs to a branch you cannot access.' });
    }

    const partial = (dto.scope ?? 'FULL') === 'PARTIAL';
    const itemIds = (dto.itemIds ?? []).filter(Boolean);
    if (partial && itemIds.length === 0) {
      throw new BadRequestException({ code: 'STOCKTAKE_PARTIAL_NEEDS_ITEMS', message: 'A partial count must name the items it covers.' });
    }
    if (partial) {
      const uniqueItemIds = [...new Set(itemIds)];
      const eligible = await this.prisma.item.findMany({
        where: {
          id: { in: uniqueItemIds },
          companyId,
          deletedAt: null,
          isStockTracked: true,
        },
        select: { id: true },
      });
      if (eligible.length !== uniqueItemIds.length) {
        throw new BadRequestException({ code: 'STOCKTAKE_PARTIAL_ITEMS_INVALID', message: 'A partial count can include only existing stock-tracked items.' });
      }
    }

    // One open count per stock: two sessions would freeze different snapshots
    // and both post their differences. A full count excludes every other open
    // count on the warehouse; two partial counts may run together only on
    // different items.
    // Early refusal without opening a transaction; the same check is repeated
    // under the warehouse lock below, which is the one that cannot be raced.
    const open = await this.prisma.stockTakeSession.findMany({
      where: { companyId, warehouseId: warehouse.id, status: { in: ['COUNTING', 'REVIEW', 'APPROVED'] } },
      select: { id: true, code: true, scope: true },
    });
    for (const other of open) {
      let clash = !partial || other.scope === 'FULL';
      if (!clash) {
        const shared = await this.prisma.stockTakeLine.count({
          where: { sessionId: other.id, itemId: { in: [...new Set(itemIds)] } },
        });
        clash = shared > 0;
      }
      if (clash) {
        throw new BadRequestException({
          code: 'STOCKTAKE_ALREADY_OPEN',
          message: `Count ${other.code} is still open on this warehouse. Post or cancel it before starting another count of the same stock.`,
          params: { code: other.code },
        });
      }
    }

    // The session is created inside the transaction and read back after it
    // commits. Reading it from inside - which this used to do - asks a
    // connection that cannot yet see the row, so the create answered "session
    // not found" and rolled itself back: no count could ever be opened.
    let sessionId: { id: string; code: string };
    try {
    sessionId = await this.prisma.$transaction(async (tx) => {
      // Serialise count openings per warehouse: without this lock two requests
      // can both see "nothing open" and each open a count of the same stock.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`stocktake-open:${warehouse.id}`}, 0))`;
      const open = await tx.stockTakeSession.findMany({
        where: { companyId, warehouseId: warehouse.id, status: { in: ['COUNTING', 'REVIEW', 'APPROVED'] } },
        select: { id: true, code: true, scope: true },
      });
      for (const other of open) {
        let clash = !partial || other.scope === 'FULL';
        if (!clash) {
          const shared = await tx.stockTakeLine.count({
            where: { sessionId: other.id, itemId: { in: [...new Set(itemIds)] } },
          });
          clash = shared > 0;
        }
        if (clash) {
          throw new BadRequestException({
            code: 'STOCKTAKE_ALREADY_OPEN',
            message: `Count ${other.code} is still open on this warehouse. Post or cancel it before starting another count of the same stock.`,
            params: { code: other.code },
          });
        }
      }

      const code = await this.numbers.next(tx, companyId, 'STOCK_TAKE', 'STK');
      const session = await tx.stockTakeSession.create({
        data: {
          companyId,
          branchId: warehouse.branchId,
          warehouseId: warehouse.id,
          code,
          scope: partial ? 'PARTIAL' : 'FULL',
          status: 'COUNTING',
          frozenAt: new Date(),
          notes: dto.notes?.trim() || null,
          createdBy: userId,
        },
      });

      // Lot-controlled goods freeze per lot; everything else freezes per item
      // from the warehouse's own book.
      const lots = await tx.itemBatch.findMany({
        where: {
          companyId,
          warehouseId: warehouse.id,
          deletedAt: null,
          remainingQuantity: { gt: 0 },
          ...(partial ? { itemId: { in: itemIds } } : {}),
        },
        select: {
          id: true,
          itemId: true,
          remainingQuantity: true,
          unitCost: true,
        },
      });
      const lotItems = new Set(lots.map((lot) => lot.itemId));

      // What each shelf holds, from the movement ledger: one count row per
      // item (and lot) and shelf, and the part no shelf holds as its own row
      // with no location, so a count can say where the rest really is.
      const shelfRows = await tx.$queryRaw<
        Array<{ itemId: string; batchId: string | null; storageLocationId: string; quantity: Prisma.Decimal }>
      >(Prisma.sql`
        SELECT m."itemId" AS "itemId", m."batchId" AS "batchId", m."storageLocationId" AS "storageLocationId",
               SUM(CASE WHEN m."direction" = 'IN' THEN m."quantity" ELSE -m."quantity" END) AS "quantity"
          FROM "stock_movements" m
         WHERE m."companyId" = ${companyId}::uuid
           AND m."warehouseId" = ${warehouse.id}::uuid
           AND m."storageLocationId" IS NOT NULL
           ${partial ? Prisma.sql`AND m."itemId" = ANY(${itemIds}::uuid[])` : Prisma.empty}
         GROUP BY m."itemId", m."batchId", m."storageLocationId"
        HAVING SUM(CASE WHEN m."direction" = 'IN' THEN m."quantity" ELSE -m."quantity" END) > 0
      `);
      const located = (itemId: string, batchId: string | null) =>
        shelfRows.filter((r) => r.itemId === itemId && (r.batchId ?? null) === batchId);
      const sum = (rows: Array<{ quantity: Prisma.Decimal }>) =>
        rows.reduce((t, r) => t.plus(new Prisma.Decimal(r.quantity)), new Prisma.Decimal(0));
      const makeLine = async (itemId: string, batchId: string | null, storageLocationId: string | null, systemQuantity: Prisma.Decimal, unitCost: Prisma.Decimal) => {
        await tx.stockTakeLine.create({
          data: {
            sessionId: session.id,
            itemId,
            ...(batchId ? { batchId } : {}),
            systemQuantity,
            unitCost,
            // new column: written through a cast so this compiles before and after prisma generate
            ...({ storageLocationId } as object),
          },
        });
      };

      for (const lot of lots) {
        const onShelves = located(lot.itemId, lot.id);
        for (const row of onShelves) {
          await makeLine(lot.itemId, lot.id, row.storageLocationId, new Prisma.Decimal(row.quantity), lot.unitCost);
        }
        const rest = lot.remainingQuantity.minus(sum(onShelves));
        if (rest.greaterThan(0) || onShelves.length === 0) {
          await makeLine(lot.itemId, lot.id, null, Prisma.Decimal.max(rest, new Prisma.Decimal(0)), lot.unitCost);
        }
      }

      const balances = await tx.warehouseStockBalance.findMany({
        where: {
          companyId,
          warehouseId: warehouse.id,
          ...(partial ? { itemId: { in: itemIds } } : {}),
        },
        select: { itemId: true, quantity: true, value: true },
      });
      // A count of an item the shelf does not hold yet has no average to price
      // from, and a surplus entered at zero would drag the item's average down
      // and book no cost of goods on the next issue. Such a line is priced from
      // the cost that was actually paid for the item last; with nothing paid yet,
      // from its catalogue purchase price; with neither, zero as before.
      const emptyShelfCost = new Map<string, Prisma.Decimal>();
      const costOfEmptyShelf = async (itemId: string) => {
        const known = emptyShelfCost.get(itemId);
        if (known) return known;
        const last = await tx.stockMovement.findFirst({
          where: { companyId, itemId, unitCost: { gt: 0 } },
          orderBy: { createdAt: 'desc' },
          select: { unitCost: true },
        });
        const item = last
          ? null
          : await tx.item.findFirst({ where: { id: itemId, companyId }, select: { purchasePrice: true } });
        const cost = last
          ? last.unitCost
          : item?.purchasePrice
            ? new Prisma.Decimal(item.purchasePrice)
            : new Prisma.Decimal(0);
        emptyShelfCost.set(itemId, cost);
        return cost;
      };

      // Stock the book holds with no lot. A lot-controlled item can carry
      // quantity its lots do not cover (an old receipt, an import); skipping
      // the whole item would drop that stock from the count silently, so it
      // gets its own lines with no lot named.
      const lotRemainder = new Map<string, Prisma.Decimal>();
      for (const lot of lots) {
        lotRemainder.set(lot.itemId, (lotRemainder.get(lot.itemId) ?? new Prisma.Decimal(0)).plus(lot.remainingQuantity));
      }
      for (const balance of balances) {
        if (lotItems.has(balance.itemId)) {
          const unitCost = balance.quantity.isZero()
            ? await costOfEmptyShelf(balance.itemId)
            : balance.value.div(balance.quantity).toDecimalPlaces(MONEY_SCALE);
          const onShelves = located(balance.itemId, null);
          const unbatched = balance.quantity.minus(lotRemainder.get(balance.itemId) ?? new Prisma.Decimal(0));
          if (onShelves.length === 0 && !unbatched.greaterThan(0)) continue;
          for (const row of onShelves) {
            await makeLine(balance.itemId, null, row.storageLocationId, new Prisma.Decimal(row.quantity), unitCost);
          }
          const rest = unbatched.minus(sum(onShelves));
          if (rest.greaterThan(0) || onShelves.length === 0) {
            await makeLine(balance.itemId, null, null, Prisma.Decimal.max(rest, new Prisma.Decimal(0)), unitCost);
          }
          continue;
        }
        const unitCost = balance.quantity.isZero()
          ? await costOfEmptyShelf(balance.itemId)
          : balance.value.div(balance.quantity).toDecimalPlaces(MONEY_SCALE);
        const onShelves = located(balance.itemId, null);
        for (const row of onShelves) {
          await makeLine(balance.itemId, null, row.storageLocationId, new Prisma.Decimal(row.quantity), unitCost);
        }
        const rest = balance.quantity.minus(sum(onShelves));
        if (rest.greaterThan(0) || onShelves.length === 0) {
          await makeLine(balance.itemId, null, null, Prisma.Decimal.max(rest, new Prisma.Decimal(0)), unitCost);
        }
      }

      // Every stock-tracked item belongs in a FULL count, including items
      // whose current shelf balance is zero. Otherwise a count cannot record
      // newly found goods for an item the system believes is out of stock.
      // PARTIAL counts use the explicitly selected catalogue entries instead.
      const seen = new Set<string>([
        ...lots.map((lot) => lot.itemId),
        ...balances.map((balance) => balance.itemId),
      ]);
      const missingItemIds = partial
        ? itemIds.filter((itemId) => !seen.has(itemId))
        : (
            await tx.item.findMany({
              where: { companyId, deletedAt: null, isStockTracked: true },
              select: { id: true },
            })
          ).map((item) => item.id).filter((itemId) => !seen.has(itemId));

      for (const itemId of missingItemIds) {
        const item = await tx.item.findFirst({
          where: {
            id: itemId,
            companyId,
            deletedAt: null,
            isStockTracked: true,
          },
          select: { id: true },
        });
        if (!item) throw new BadRequestException({ code: 'STOCKTAKE_ITEM_MISSING', message: 'A counted item does not exist' });
        await tx.stockTakeLine.create({
          data: { sessionId: session.id, itemId, systemQuantity: 0, unitCost: await costOfEmptyShelf(itemId) },
        });
      }

      // Key and fingerprint commit with the session. A concurrent twin loses on
      // the unique index, rolls back whole (its number too) and re-reads the winner.
      if (key) {
        await tx.$executeRaw(Prisma.sql`UPDATE "stock_take_sessions" SET "createRequestKey"=${key}, "createRequestHash"=${fingerprint} WHERE id=${session.id}::uuid`);
      }
      return { id: session.id, code };
    });
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      const code = (error as { code?: unknown }).code;
      if (key && (code === 'P2002' || code === '23505' || /unique|duplicate|create_request_key/i.test(text))) {
        const winner = await this.keyedSession(companyId, userId, key);
        if (winner) {
          if (winner.createRequestHash !== fingerprint) {
            throw new ConflictException({ code: 'STOCKTAKE_KEY_REUSED', message: 'This request key was already used for a different count. Nothing was created. Review the earlier count or start a new one with a new request.' });
          }
          return this.findOne(companyId, winner.id, scope);
        }
      }
      throw error;
    }

    await this.audit.record({
      companyId,
      userId,
      action: 'CREATE',
      entity: 'stock_take_sessions',
      entityId: sessionId.id,
      after: {
        code: sessionId.code,
        warehouseId: warehouse.id,
        scope: partial ? 'PARTIAL' : 'FULL',
      },
    });

    return this.findOne(companyId, sessionId.id, scope);
  }

  private async lockSession(tx: { $queryRaw: (...a: unknown[]) => Promise<unknown> }, id: string) {
    await tx.$queryRaw`SELECT id FROM stock_take_sessions WHERE id = ${id}::uuid FOR UPDATE`;
  }

  /// Adds a count row for a shelf the freeze did not list: goods found on a
  /// shelf the system thought empty. The expected quantity is zero, so whatever
  /// is counted there is a surplus on that shelf. When the same item (and lot)
  /// has an unlocated row, counting that row lower by the same amount makes the
  /// pair a neutral assignment (see findOne) instead of a real difference.
  async addLocation(
    companyId: string,
    userId: string,
    id: string,
    dto: { itemId: string; batchId?: string | null; storageLocationId: string },
    scope: WarehouseScope = null,
  ) {
    const session = await this.prisma.stockTakeSession.findFirst({
      where: { id, companyId, ...(scope !== null ? { branchId: { in: scope } } : {}) },
      select: { id: true, warehouseId: true },
    });
    if (!session) throw new NotFoundException({ code: 'STOCK_TAKE_SESSION_NOT_FOUND', message: 'Stock-take session not found' });
    if (!dto?.itemId || !dto?.storageLocationId) {
      throw new BadRequestException({ code: 'STOCK_TAKES_ADD_LOCATION_E148', message: 'اختر الصنف وموقع التخزين. / Choose the item and the storage location.' });
    }
    const batchId = dto.batchId ?? null;
    await this.prisma.$transaction(async (tx) => {
      await this.lockSession(tx as never, session.id);
      const fresh = await tx.stockTakeSession.findFirst({ where: { id: session.id, companyId }, select: { status: true } });
      if (!fresh || fresh.status !== 'COUNTING') {
        throw new BadRequestException({
          code: 'STOCK_TAKE_NOT_COUNTING',
          message: `لا يمكن إضافة موقع: الجرد ليس في مرحلة العد (الحالة: ${fresh?.status ?? '-'}). / A location can be added only while the count is open (status: ${fresh?.status ?? '-'}). ما تم إدخاله محفوظ / what was entered is kept.`,
        });
      }
      const siblings = await tx.stockTakeLine.findMany({
        where: { sessionId: session.id, itemId: dto.itemId },
        select: { id: true, batchId: true, storageLocationId: true, unitCost: true },
      } as never) as unknown as Array<{ id: string; batchId: string | null; storageLocationId: string | null; unitCost: Prisma.Decimal }>;
      if (siblings.length === 0) {
        throw new BadRequestException({
          code: 'STOCK_TAKE_ITEM_NOT_IN_SESSION',
          message: 'هذا الصنف ليس ضمن هذا الجرد. أضفه عند فتح جرد جديد أو اختر صنفًا من الجرد. / This item is not part of this count. Choose an item that is in the count, or include it when opening a new count.',
        });
      }
      const shelf = await tx.storageLocation.findFirst({
        where: { id: dto.storageLocationId, companyId, deletedAt: null },
        select: { id: true, code: true, isActive: true, warehouseId: true },
      });
      const fix = 'اختر موقعًا نشطًا من مخزن الجرد؛ ما تم عدّه محفوظ. / Choose an active location of the counted warehouse; what you counted is kept.';
      if (!shelf) throw new BadRequestException({ code: 'STOCK_TAKE_LOCATION_NOT_FOUND', message: `موقع التخزين غير موجود. ${fix}` });
      if (!shelf.isActive) {
        throw new BadRequestException({ code: 'STOCK_TAKE_LOCATION_INACTIVE', message: `الموقع ${shelf.code} غير مفعّل. فعّله أو ${fix}`, errors: { locationCode: shelf.code.slice(0, 64) } });
      }
      if (session.warehouseId && shelf.warehouseId !== session.warehouseId) {
        throw new BadRequestException({ code: 'STOCK_TAKE_LOCATION_WRONG_WAREHOUSE', message: `الموقع ${shelf.code} يتبع مخزنًا آخر غير مخزن الجرد. ${fix}`, errors: { locationCode: shelf.code.slice(0, 64) } });
      }
      const hasLots = siblings.some((l) => l.batchId !== null);
      if (hasLots && !batchId) {
        throw new BadRequestException({ code: 'STOCK_TAKE_LOT_REQUIRED', message: 'هذا الصنف له دفعات: حدّد الدفعة التي وجدتها على الموقع. / This item is lot-tracked: choose the lot you found on the shelf.' });
      }
      // The count sheet lists only lots the book says still hold stock, so a
      // lot recorded empty never gets a row - and goods found from exactly
      // such a lot would have nowhere to be counted. Accept any real lot of
      // this item in this warehouse and open its row on a frozen figure of
      // zero; only a lot that does not exist here is refused.
      const lot = batchId
        ? await tx.itemBatch.findFirst({
            where: {
              id: batchId,
              companyId,
              itemId: dto.itemId,
              deletedAt: null,
              ...(session.warehouseId ? { warehouseId: session.warehouseId } : {}),
            },
            select: { id: true, unitCost: true },
          })
        : null;
      if (batchId && !lot) {
        throw new BadRequestException({ code: 'STOCK_TAKE_LOT_NOT_IN_SESSION', message: 'هذه الدفعة ليست ضمن هذا الجرد لهذا الصنف. / This lot is not part of this count for the item.' });
      }
      const sameLot = siblings.filter((l) => (l.batchId ?? null) === batchId);
      if (sameLot.some((l) => l.storageLocationId === shelf.id)) {
        throw new ConflictException({
          code: 'STOCK_TAKE_LOCATION_ALREADY_COUNTED',
          message: `الموقع ${shelf.code} موجود بالفعل في هذا الجرد لنفس الصنف؛ سجّل الكمية على سطره. / Location ${shelf.code} is already a row of this count for the item; enter the quantity on that row.`,
          errors: { locationCode: shelf.code.slice(0, 64) },
        });
      }
      // Copy the cost of the unlocated row first (the bucket this surplus is
      // most likely taken from), then any positive sibling cost.
      const unitCost =
        sameLot.find((l) => l.storageLocationId === null)?.unitCost ??
        sameLot.map((l) => l.unitCost).find((c) => c.greaterThan(0)) ??
        lot?.unitCost ??
        new Prisma.Decimal(0);
      await tx.stockTakeLine.create({
        data: {
          sessionId: session.id,
          itemId: dto.itemId,
          batchId,
          systemQuantity: 0,
          unitCost,
          ...({ storageLocationId: shelf.id } as object),
        },
      });
      await this.auditInTx({
        companyId, userId, action: 'COUNT', entity: 'stock_take_sessions', entityId: session.id,
        after: { addedLocation: dto.storageLocationId, itemId: dto.itemId },
      }, tx);
    });
    return this.findOne(companyId, session.id, scope);
  }

  /// Records what was actually found. Only the counted figure is accepted; the
  /// variance is computed here, from the frozen system quantity, so a client
  /// cannot post its own idea of the difference.
  async record(
    companyId: string,
    userId: string,
    id: string,
    dto: {
      lines: Array<{
        lineId: string;
        countedQuantity: number;
        /// The unit the counted figure was entered in, when the counter counted
        /// cartons instead of pieces. Omitted means the figure already is in
        /// base units, which is what every client written before barcode
        /// counting sent.
        unitName?: string;
        notes?: string;
        confirmOverwrite?: boolean;
      }>;
      finish?: boolean;
      /// A partial count is allowed. Finishing while lines are uncounted is
      /// still refused unless the counter has seen how many and agreed, so a
      /// stray tap cannot send a half-counted sheet for review.
      confirmUncounted?: boolean;
    },
    scope: WarehouseScope = null,
  ) {
    const session = await this.prisma.stockTakeSession.findFirst({
      where: { id, companyId, ...(scope !== null ? { branchId: { in: scope } } : {}) },
      select: { id: true, status: true, warehouseId: true },
    });
    if (!session) throw new NotFoundException({ code: 'STOCK_TAKE_SESSION_NOT_FOUND', message: 'Stock-take session not found' });
    if (session.status !== 'COUNTING') {
      throw new BadRequestException({ code: 'STOCKTAKE_NOT_OPEN', message: `This session is no longer open for counting (status: ${session.status}).` });
    }
    if (!Array.isArray(dto.lines) || dto.lines.length === 0) {
      throw new BadRequestException({ code: 'STOCKTAKE_NOTHING_TO_RECORD', message: 'Nothing to record.' });
    }

    await this.prisma.$transaction(async (tx) => {
      await this.lockSession(tx as never, session.id);
      // The status was read before this lock. A finish, cancel or approve that
      // committed in between must stop this write, so read it again under the lock.
      const locked = await tx.stockTakeSession.findFirst({ where: { id: session.id, companyId }, select: { status: true } });
      if (!locked || locked.status !== 'COUNTING') {
        throw new BadRequestException({
          code: 'STOCKTAKE_NOT_COUNTING',
          message: `This count is no longer open for counting (status: ${locked?.status ?? '-'}). Your figures were not saved to it; enter them again once counting is reopened or in a new count.`,
        });
      }
      // What this save actually wrote. The audit row below records the lines
      // that changed (and each recount with its previous figure), not only the
      // number of lines the app submitted.
      let written = 0;
      const recounts: Array<{ line: string; was: string; now: string; previouslyCountedBy: string | null }> = [];
      for (const [lineIndex, entry] of dto.lines.entries()) {
        const lineKey = `lines.${lineIndex}.countedQuantity`;
        const line = await tx.stockTakeLine.findFirst({
          where: { id: entry.lineId, sessionId: session.id },
          select: {
            id: true,
            systemQuantity: true,
            unitCost: true,
            countedQuantity: true,
            countedBy: true,
            item: {
              select: {
                unit: true,
                units: {
                  select: {
                    id: true,
                    unit: true,
                    factor: true,
                    isActive: true,
                  },
                },
              },
            },
          },
        });
        if (!line) {
          throw new BadRequestException({ code: 'STOCKTAKE_LINE_NOT_IN_SESSION', message: `Line ${entry.lineId} does not belong to this session.` });
        }
        // The shelf count is compared with the frozen system figure, and that
        // figure is in base units. A counter who scanned a carton typed "1",
        // which is one carton and not one piece, so the conversion happens
        // here - once - exactly as an invoice line converts. Multiplying in
        // the screen as well would count 24 cartons of 24 pieces.
        const entered = new Prisma.Decimal(entry.countedQuantity);
        // A count of zero is a real answer - "the shelf is empty" - and it is
        // accepted, but the UNIT STILL HAS TO BE VALID. The old code short-
        // circuited the whole conversion when the figure was zero, which meant
        // a count of `0` on a misspelled or inactive unit was stored silently:
        // the counter believed they had counted a carton, and the session
        // recorded a zero it never checked. Resolving the unit first and then
        // keeping the zero keeps both properties: the answer is still zero, and
        // an unusable unit is still refused.
        //
        // The helper's zero guard exists for a document line that would post
        // nothing; a stock take has no such rule, so it is relaxed here - but
        // ONLY that rule. The unit is still resolved, so an unknown or inactive
        // unit is refused even when the counter typed zero.
        let resolved: ReturnType<typeof resolveUnitSelection>;
        try {
          resolved = resolveUnitSelection({
            lineLabel: `Line ${entry.lineId}`,
            requestedUnitName: entry.unitName ?? null,
            enteredQuantity: entered,
            baseUnitName: line.item?.unit ?? '',
            units: line.item?.units ?? [],
            allowZeroBaseQuantity: true,
          });
        } catch (error) {
          throw withLineErrors(lineKey, error);
        }
        // Nothing is rounded silently: a figure with more decimal places than
        // a stock column holds is refused, so what the counter typed is what
        // the count keeps.
        if (!resolved.baseQuantity.equals(resolved.baseQuantity.toDecimalPlaces(MONEY_SCALE))) {
          throw new BadRequestException({
            code: 'STOCKTAKE_QUANTITY_SCALE',
            message: 'A counted quantity can have at most four decimal places. / الكمية المعدودة لا تتجاوز أربع خانات عشرية. صحّح الرقم ثم أعد الحفظ.',
            errors: { [lineKey]: 'الكمية المعدودة لا تتجاوز أربع خانات عشرية؛ صحّح الرقم ثم أعد الحفظ' },
          });
        }
        const counted = resolved.baseQuantity.toDecimalPlaces(MONEY_SCALE);
        if (counted.isNegative()) {
          throw new BadRequestException({
            code: 'STOCK_TAKES_RECORD_E150',
            message: 'A counted quantity cannot be negative.',
            errors: { [lineKey]: 'الكمية المعدودة لا تكون سالبة' },
          });
        }
        // Another counter already recorded a different figure for this line: overwriting it silently
        // would erase their count. The second counter must confirm it is a recount.
        if (
          line.countedQuantity !== null && line.countedQuantity !== undefined &&
          line.countedBy && line.countedBy !== userId &&
          !new Prisma.Decimal(line.countedQuantity).equals(counted) &&
          entry.confirmOverwrite !== true
        ) {
          throw new ConflictException({
            code: 'STOCKTAKE_LINE_RECOUNT_NEEDED',
            message: 'Another counter already recorded a different figure for this line. Confirm the recount to replace it. / سجّل عدّاد آخر رقمًا مختلفًا لهذا البند، أكّد إعادة العدّ لاستبداله.',
            params: { previous: new Prisma.Decimal(line.countedQuantity).toFixed(MONEY_SCALE), line: line.id },
          });
        }
        // The app resends every counted line on each save. A line another counter already counted with
        // the same figure is left exactly as it is: rewriting it would make this user its counter, which
        // distorts who counted what (and the segregation check that reads it).
        if (
          line.countedQuantity !== null && line.countedQuantity !== undefined &&
          line.countedBy && line.countedBy !== userId &&
          new Prisma.Decimal(line.countedQuantity).equals(counted)
        ) {
          continue;
        }
        const variance = counted.minus(line.systemQuantity);
        const previous = line.countedQuantity === null || line.countedQuantity === undefined ? null : new Prisma.Decimal(line.countedQuantity);
        await tx.stockTakeLine.update({
          where: { id: line.id },
          data: {
            countedQuantity: counted,
            varianceQuantity: variance,
            varianceValue: variance.mul(line.unitCost).toDecimalPlaces(MONEY_SCALE),
            countedAt: new Date(),
            countedBy: userId,
            notes: entry.notes?.trim() || null,
          },
        });
        if (previous === null || !previous.equals(counted) || line.countedBy !== userId) {
          written += 1;
          // A recount replaces the figure that was there: keep the old number
          // and its counter in the trail, or the first count is simply gone.
          if (previous !== null && !previous.equals(counted)) {
            recounts.push({
              line: line.id,
              was: previous.toFixed(MONEY_SCALE),
              now: counted.toFixed(MONEY_SCALE),
              previouslyCountedBy: line.countedBy ?? null,
            });
          }
        }
      }
      if (dto.finish) {
        const uncounted = await tx.stockTakeLine.count({
          where: { sessionId: session.id, countedQuantity: null },
        });
        if (uncounted > 0 && dto.confirmUncounted !== true) {
          throw new BadRequestException({
            code: 'STOCKTAKE_UNCOUNTED_LINES',
            message: `Cannot finish this count: ${uncounted} line(s) have not been counted. / فيه ${uncounted} سطر ما اتعدّش. أكّد إنك عايز تكمّل للمراجعة والأصناف دي هتفضل زي ما هي.`,
            params: { uncounted },
          });
        }
        await tx.stockTakeSession.update({
          where: { id: session.id },
          data: { status: 'REVIEW' },
        });
      }
      await this.auditInTx({
        companyId,
        userId,
        action: 'COUNT',
        entity: 'stock_take_sessions',
        entityId: session.id,
        after: {
          lines: written,
          submitted: dto.lines.length,
          finished: Boolean(dto.finish),
          uncountedAtFinish: dto.finish ? await tx.stockTakeLine.count({ where: { sessionId: session.id, countedQuantity: null } }) : undefined,
          recounts: recounts.slice(0, 200),
          ...(recounts.length > 200 ? { recountsTotal: recounts.length } : {}),
        },
      }, tx);
    });
    if (dto.finish) await this.announce(companyId, session.id, 'SUBMIT', userId);

    return this.findOne(companyId, session.id, scope);
  }

  /// Keeps the notification centre in step with the count at once. Runs after
  /// the action has committed and never undoes it; the 30-minute scan is the
  /// backstop.
  private async announce(
    companyId: string,
    id: string,
    action: 'SUBMIT' | 'APPROVE' | 'CANCEL' | 'REJECT',
    userId: string,
    createdBy?: string | null,
  ) {
    if (!this.notifications) return;
    try {
      const session = await this.prisma.stockTakeSession.findFirst({
        where: { id, companyId },
        select: { branchId: true, code: true },
      });
      if (!session) return;
      if (action === 'SUBMIT') {
        await this.notifications.raiseSafely({
          companyId,
          type: STOCKTAKE_PENDING_APPROVAL,
          branchId: session.branchId,
          entityType: 'StockTakeSession',
          entityId: id,
          entityRef: session.code,
          actionPath: `/inventory/stock-takes?session=${id}`,
          titleEn: `Stock count ${session.code} is waiting for approval`,
          titleAr: `الجرد ${session.code} في انتظار اعتماد الفروق`,
          dedupe: dedupeKey({ type: STOCKTAKE_PENDING_APPROVAL, entityId: id }),
        });
        return;
      }
      await this.notifications.clearPending(companyId, 'StockTakeSession', id);
      if (action === 'APPROVE' || action === 'REJECT') {
        await this.notifications.tellRequester({
          companyId,
          branchId: session.branchId,
          requesterId: createdBy,
          decidedBy: userId,
          outcome: action === 'APPROVE' ? 'APPROVED' : 'REJECTED',
          entityType: 'StockTakeSession',
          entityId: id,
          entityRef: session.code,
          nameAr: 'الجرد',
          nameEn: 'Stock count',
          actionPath: `/inventory/stock-takes?session=${id}`,
        });
      }
    } catch {
      // The scan reconciles the centre on its next pass.
    }
  }

  /// Approves the difference, once.
  ///
  /// A conditional update is the whole concurrency story: two approvers, two
  /// clicks, one approval, and the second person is told the truth.
  async approve(companyId: string, userId: string, id: string, scope: WarehouseScope = null) {
    const session = await this.prisma.stockTakeSession.findFirst({
      where: { id, companyId, ...(scope !== null ? { branchId: { in: scope } } : {}) },
      select: { id: true, status: true, code: true, createdBy: true },
    });
    if (!session) throw new NotFoundException({ code: 'STOCK_TAKE_SESSION_NOT_FOUND', message: 'Stock-take session not found' });
    if (session.status === 'APPROVED' || session.status === 'POSTED') {
      throw new BadRequestException({
        code: 'STOCKTAKE_ALREADY_APPROVED',
        message: `This count was already approved (status: ${session.status}).`,
      });
    }
    if (session.status !== 'REVIEW') {
      throw new BadRequestException({ code: 'STOCKTAKE_APPROVE_STAGE', message: `A count can be approved only after every line is counted and submitted for review (status: ${session.status}).` });
    }
    // Segregation of duties is a company setting: a one-person company turns
    // it off, and then the opener or the counter may approve their own count.
    // With the setting on, the checks below refuse exactly that.
    if ((await this.settings.get(companyId)).segregationOfDuties) {
      if (session.createdBy && session.createdBy === userId) {
        throw new BadRequestException({ code: 'STOCKTAKE_OWN_APPROVE', message: 'The person who opened a count cannot approve its differences.' });
      }
      const ownCounts = await this.prisma.stockTakeLine.count({ where: { sessionId: session.id, countedBy: userId } });
      if (ownCounts > 0) {
        throw new BadRequestException({ code: 'STOCKTAKE_OWN_COUNT_APPROVE', message: 'The person who entered counts in this stock take cannot approve its differences.' });
      }
    }

    // The approval and its audit row commit together: no approved count without its trace.
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.stockTakeSession.updateMany({
        where: { id: session.id, companyId, status: 'REVIEW' },
        data: { status: 'APPROVED', approvedAt: new Date(), approvedBy: userId },
      });
      if (claimed.count !== 1) {
        throw new ConflictException({ code: 'STOCKTAKE_APPROVED_ELSEWHERE', message: 'This count was approved by someone else a moment ago.' });
      }
      await this.auditInTx({
        companyId,
        userId,
        action: 'APPROVE',
        entity: 'stock_take_sessions',
        entityId: session.id,
        after: { code: session.code, approvedBy: userId },
      }, tx);
    });
    await this.announce(companyId, session.id, 'APPROVE', userId, session.createdBy);

    return this.findOne(companyId, session.id, scope);
  }

  /// Turns the approved difference into one adjustment document and posts it.
  ///
  /// The claim happens first: a retry after a dropped connection finds the
  /// session already POSTED and is told so, instead of booking the difference
  /// twice.
  async post(companyId: string, userId: string, id: string, scope: WarehouseScope = null) {
    const session = await this.prisma.stockTakeSession.findFirst({
      where: { id, companyId, ...(scope !== null ? { branchId: { in: scope } } : {}) },
      include: { lines: true },
    });
    if (!session) throw new NotFoundException({ code: 'STOCK_TAKE_SESSION_NOT_FOUND', message: 'Stock-take session not found' });
    // An interrupted attempt can leave the session claimed (POSTED) without
    // its adjustment booked. That is not "posted" in any useful sense: the
    // posting below is idempotent on the session's own key, so the retry
    // resumes it instead of refusing forever. The claim's age decides which
    // one a second attempt is looking at: a fresh claim is a posting still
    // in flight and is told to wait, an old one belongs to a dead attempt.
    const CLAIM_LIVE_MS = 120_000;
    const idempotencyKey = `stock-take:${session.id}`;
    let resume = false;
    if (session.status === 'POSTED') {
      const claimedDocument = session.documentId
        ? await this.prisma.stockDocument.findFirst({
            where: { id: session.documentId, companyId, deletedAt: null },
            select: { id: true, status: true },
          })
        : await this.prisma.stockDocument.findFirst({
            where: { companyId, branchId: session.branchId, idempotencyKey, deletedAt: null },
            select: { id: true, status: true },
          });
      if (claimedDocument?.status === 'POSTED') {
        // The adjustment is booked; make sure the link back to this session
        // exists too, since a process that died between the two writes left
        // it missing.
        await this.prisma.stockDocument.updateMany({
          where: { id: claimedDocument.id, companyId, stockTakeSessionId: null },
          data: { stockTakeSessionId: session.id },
        });
        await this.prisma.stockTakeSession.updateMany({
          where: { id: session.id, companyId, documentId: null },
          data: { documentId: claimedDocument.id },
        });
        throw new BadRequestException(
          { code: 'STOCKTAKE_ALREADY_POSTED', message: 'This count has already been posted.' },
        );
      }
      const claimAge = session.postedAt ? Date.now() - session.postedAt.getTime() : Number.MAX_SAFE_INTEGER;
      if (claimAge < CLAIM_LIVE_MS) {
        // A posting is in flight right now. The second click waits rather
        // than racing it: resuming under a live attempt is what used to roll
        // a session back over its own adjustment.
        throw new ConflictException({
          code: 'STOCKTAKE_POST_IN_PROGRESS',
          message: 'This count is being posted right now. Wait a moment, then reload it. / يجري ترحيل هذا الجرد الآن. انتظر لحظة ثم أعد تحميله.',
        });
      }
      resume = true;
    }
    if (session.status !== 'APPROVED' && !resume) {
      throw new BadRequestException(
        { code: 'STOCKTAKE_POST_STAGE', message: `A count is posted only after it is approved (status: ${session.status}).` },
      );
    }

    const variances = session.lines.filter((line) => !line.varianceQuantity.isZero());
    if (variances.length === 0) {
      if (resume) {
        // A count with no differences books nothing; the interrupted claim is
        // already its final state. Refresh the claim so the next reader does
        // not mistake it for a live one.
        await this.prisma.stockTakeSession.updateMany({
          where: { id: session.id, companyId, status: 'POSTED' },
          data: { postedAt: new Date(), postedBy: userId },
        });
        return this.findOne(companyId, session.id, scope);
      }
      // Same claim as the adjustment path below: a conditional update is the
      // whole concurrency story, so a second click is told the truth instead
      // of silently re-posting a session someone else just posted.
      const claimedEmpty = await this.prisma.stockTakeSession.updateMany({
        where: { id: session.id, companyId, status: 'APPROVED' },
        data: { status: 'POSTED', postedAt: new Date(), postedBy: userId },
      });
      if (claimedEmpty.count !== 1) {
        throw new ConflictException({ code: 'STOCKTAKE_POSTED_ELSEWHERE', message: 'This count was posted by someone else a moment ago.' });
      }
      return this.findOne(companyId, session.id, scope);
    }

    let claimAt = 0;
    if (!resume) {
      claimAt = Date.now();
      const claimed = await this.prisma.stockTakeSession.updateMany({
        where: { id: session.id, companyId, status: 'APPROVED' },
        data: { status: 'POSTED', postedAt: new Date(claimAt), postedBy: userId },
      });
      if (claimed.count !== 1) {
        throw new ConflictException({ code: 'STOCKTAKE_POSTED_ELSEWHERE', message: 'This count was posted by someone else a moment ago.' });
      }
    } else {
      // Resuming takes over the dead claim and refreshes it, so a third
      // attempt reads it as the live one.
      await this.prisma.stockTakeSession.updateMany({
        where: { id: session.id, companyId, status: 'POSTED' },
        data: { postedAt: new Date(), postedBy: userId },
      });
    }

    try {
      const lines = variances.map((line) => ({
        itemId: line.itemId,
        quantity: Number(line.varianceQuantity),
        unitCost: Number(line.unitCost),
        batchId: line.batchId ?? undefined,
        storageLocationId: (line as { storageLocationId?: string | null }).storageLocationId ?? undefined,
        notes: line.notes ?? `Stock-take ${session.code}`,
      }));
      // Reuse the session's own document after an interrupted attempt. The
      // session UUID is a server-generated key; do not rebuild a new request
      // whose date (or other presentation fields) could change on a later day.
      const existing = await this.prisma.stockDocument.findFirst({
        where: { companyId, branchId: session.branchId, idempotencyKey, deletedAt: null },
        include: { lines: { orderBy: { lineNumber: 'asc' } } },
      });
      const snapshotDay = dayInZone(null, session.frozenAt ?? session.createdAt);
      let countDocumentDate = snapshotDay;
      const periods = (this.prisma as unknown as { fiscalPeriod?: { findFirst?: unknown } }).fiscalPeriod;
      if (!existing && typeof periods?.findFirst === 'function') {
        const closed = await this.prisma.fiscalPeriod.findFirst({
          where: { companyId, status: 'CLOSED', startDate: { lte: new Date(`${snapshotDay}T00:00:00.000Z`) }, endDate: { gte: new Date(`${snapshotDay}T00:00:00.000Z`) } },
          select: { id: true },
        });
        if (closed) countDocumentDate = companyTodayDate().toISOString().slice(0, 10);
      }
      let document: { id: string };
      if (existing) {
        const sameLines = existing.lines.length === lines.length && existing.lines.every((saved, index) => {
          const expected = lines[index];
          return saved.itemId === expected.itemId &&
            saved.quantity.equals(expected.quantity) &&
            saved.unitCost.equals(expected.unitCost) &&
            (saved.batchId ?? null) === (expected.batchId ?? null) &&
            ((saved as { storageLocationId?: string | null }).storageLocationId ?? null) === (expected.storageLocationId ?? null);
        });
        if (
          existing.kind !== StockDocumentKind.ADJUSTMENT ||
          existing.toWarehouseId !== (session.warehouseId ?? null) ||
          !['DRAFT', 'POSTED'].includes(existing.status) ||
          (existing.stockTakeSessionId !== null && existing.stockTakeSessionId !== session.id) ||
          !sameLines
        ) {
          throw new ConflictException({ code: 'STOCKTAKE_DOC_MISMATCH', message: 'The existing stock-take document does not match this approved count.' });
        }
        document = { id: existing.id };
      } else {
        document = await this.documents.create(
          companyId,
          session.branchId,
          userId,
          {
            kind: StockDocumentKind.ADJUSTMENT,
            branchId: session.branchId,
            toWarehouseId: session.warehouseId ?? undefined,
            // Freeze the date to the count's snapshot, not the retry's day. If that day now sits in a
            // CLOSED period the document could never post, so the adjustment is dated today (company
            // day) and the reason says which day the count was taken.
            documentDate: countDocumentDate,
            reason: countDocumentDate === snapshotDay ? `Stock-take ${session.code}` : `Stock-take ${session.code} (counted ${snapshotDay}, posted ${countDocumentDate} because that period is closed)`,
            notes: session.notes ?? undefined,
            lines,
          },
          { idempotencyKey } as never,
        );
      }
      // Link BEFORE the document posts: while the freeze guard treats a
      // claimed session as still frozen until its document is booked, the
      // adjustment itself is recognised by this link and let through. The
      // link is conditional on the claim this attempt holds; if a parallel
      // attempt already linked the same document, that attempt owns the
      // posting and this one steps aside.
      const linked = await this.prisma.stockTakeSession.updateMany({
        where: {
          id: session.id,
          companyId,
          status: 'POSTED',
          OR: [{ documentId: null }, { documentId: document.id }],
        },
        data: { documentId: document.id },
      });
      if (linked.count !== 1) {
        const current = await this.prisma.stockTakeSession.findFirst({
          where: { id: session.id, companyId },
          select: { status: true, documentId: true },
        });
        if (current?.status !== 'POSTED' || current.documentId !== document.id) {
          throw new ConflictException({ code: 'STOCKTAKE_POSTED_ELSEWHERE', message: 'This count was posted by someone else a moment ago.' });
        }
      }
      // The document carries the link both ways: a reader who opens the
      // adjustment can tell which count produced it.
      await this.prisma.stockDocument.updateMany({
        where: { id: document.id, companyId, stockTakeSessionId: null },
        data: { stockTakeSessionId: session.id },
      });

      const posted = existing?.status === 'POSTED'
        ? { journalEntryId: existing.journalEntryId }
        : await this.documents.post(companyId, userId, document.id);

      await this.prisma.stockTakeSession.updateMany({
        where: { id: session.id, companyId, status: 'POSTED', documentId: document.id },
        data: { journalEntryId: posted.journalEntryId ?? null },
      });

      await this.audit.record({
        companyId,
        userId,
        action: 'POST',
        entity: 'stock_take_sessions',
        entityId: session.id,
        after: {
          code: session.code,
          documentId: document.id,
          lines: variances.length,
        },
      });
    } catch (error) {
      // A parallel attempt may have booked the adjustment while this one
      // failed. Rolling the session back over a posted adjustment would let
      // the count be cancelled after its stock already moved, so a posted
      // document is linked, never rolled back over.
      const raced = await this.prisma.stockDocument.findFirst({
        where: { companyId, branchId: session.branchId, idempotencyKey, deletedAt: null },
        select: { id: true, status: true, journalEntryId: true },
      });
      if (raced?.status === 'POSTED') {
        await this.prisma.stockTakeSession.updateMany({
          where: { id: session.id, companyId, status: 'POSTED' },
          data: { documentId: raced.id, journalEntryId: raced.journalEntryId ?? null },
        });
        await this.prisma.stockDocument.updateMany({
          where: { id: raced.id, companyId, stockTakeSessionId: null },
          data: { stockTakeSessionId: session.id },
        });
        return this.findOne(companyId, session.id, scope);
      }
      // Only the attempt that made the claim may put it back, and only while
      // its claim is still fresh: a claim older than the liveness window can
      // already have been taken over by a resumed attempt, and rolling back
      // under that attempt is what let a posted count be cancelled. A failure
      // that means another attempt won a race never rolls anything back
      // either; it leaves the claim to the winner. A claim that cannot roll
      // back ages out, so a later retry resumes it.
      const failureCode = (error as { response?: { code?: string } })?.response?.code;
      const lostRace =
        failureCode === 'STOCK_DOCUMENTS_POST_E141' ||
        failureCode === 'STOCKTAKE_POSTED_ELSEWHERE' ||
        failureCode === 'STOCKTAKE_POST_IN_PROGRESS' ||
        (error as { code?: string })?.code === 'P2002';
      if (!resume && !lostRace && Date.now() - claimAt < CLAIM_LIVE_MS) {
        await this.prisma.stockTakeSession.updateMany({
          where: { id: session.id, companyId, status: 'POSTED', journalEntryId: null },
          data: { status: 'APPROVED', postedAt: null, postedBy: null, documentId: null },
        });
      }
      throw error;
    }

    return this.findOne(companyId, session.id, scope);
  }

  /// Sends a submitted count back to counting, once.
  ///
  /// Until this existed, a wrong figure that was already submitted could not
  /// be corrected by anyone: recording only accepts an open count, nothing
  /// moved a session back from review, and cancelling belongs to whoever may
  /// open counts. The reviewer - the person already allowed to approve the
  /// differences - is the one who sends it back, with the reason on record.
  async reject(companyId: string, userId: string, id: string, reason?: string, scope: WarehouseScope = null) {
    const session = await this.prisma.stockTakeSession.findFirst({
      where: { id, companyId, ...(scope !== null ? { branchId: { in: scope } } : {}) },
      select: { id: true, status: true, code: true, createdBy: true },
    });
    if (!session) throw new NotFoundException({ code: 'STOCK_TAKE_SESSION_NOT_FOUND', message: 'Stock-take session not found' });
    if (session.status !== 'REVIEW') {
      throw new BadRequestException({
        code: 'STOCKTAKE_REJECT_STAGE',
        message: `A count can be sent back to counting only while it waits for review (status: ${session.status}). / لا يمكن إرجاع الجرد إلى العدّ إلا وهو بانتظار المراجعة (الحالة: ${session.status}).`,
      });
    }
    // Same story as the approval: two reviewers, two clicks, one send-back.
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.stockTakeSession.updateMany({
        where: { id: session.id, companyId, status: 'REVIEW' },
        data: { status: 'COUNTING' },
      });
      if (claimed.count !== 1) {
        throw new ConflictException({ code: 'STOCKTAKE_REVIEW_CHANGED', message: 'This count was handled by someone else a moment ago. Reload it. / عولج هذا الجرد من شخص آخر قبل لحظة. أعد تحميله.' });
      }
      await this.auditInTx({
        companyId,
        userId,
        action: 'REJECT',
        entity: 'stock_take_sessions',
        entityId: session.id,
        after: { code: session.code, reason: reason?.trim() || null },
      }, tx);
    });
    await this.announce(companyId, session.id, 'REJECT', userId, session.createdBy);
    return this.findOne(companyId, session.id, scope);
  }

  async cancel(companyId: string, userId: string, id: string, reason?: string, scope: WarehouseScope = null) {
    const session = await this.prisma.stockTakeSession.findFirst({
      where: { id, companyId, ...(scope !== null ? { branchId: { in: scope } } : {}) },
      select: { id: true, status: true, code: true, branchId: true, documentId: true, postedAt: true },
    });
    if (!session) throw new NotFoundException({ code: 'STOCK_TAKE_SESSION_NOT_FOUND', message: 'Stock-take session not found' });
    // The adjustment document is what makes a count un-cancellable, not the
    // session label: a raced or interrupted posting can leave the label
    // behind the document in either direction. A booked adjustment must be
    // reversed; a claim whose adjustment never booked holds no stock, so the
    // count can still be cancelled.
    const bookedDocument = await this.prisma.stockDocument.findFirst({
      where: {
        companyId,
        branchId: session.branchId,
        status: 'POSTED',
        deletedAt: null,
        OR: [
          { idempotencyKey: `stock-take:${session.id}` },
          ...(session.documentId ? [{ id: session.documentId }] : []),
        ],
      },
      select: { id: true },
    });
    if (bookedDocument) {
      throw new BadRequestException({ code: 'STOCKTAKE_POSTED_NO_CANCEL', message: 'A posted count cannot be cancelled; reverse its document.' });
    }
    if (session.status === 'POSTED') {
      // No adjustment was booked, so this is a claim, not a posting. A fresh
      // claim is a live attempt and must not be cancelled from under it; an
      // old one belongs to a dead attempt and is safe to cancel.
      const claimAge = session.postedAt ? Date.now() - session.postedAt.getTime() : Number.MAX_SAFE_INTEGER;
      if (claimAge < 120_000) {
        throw new ConflictException({
          code: 'STOCKTAKE_POST_IN_PROGRESS',
          message: 'This count is being posted right now. Wait a moment, then reload it. / يجري ترحيل هذا الجرد الآن. انتظر لحظة ثم أعد تحميله.',
        });
      }
    }
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.stockTakeSession.updateMany({
        where: { id: session.id, companyId, status: { in: ['DRAFT', 'COUNTING', 'REVIEW', 'APPROVED', 'POSTED'] } },
        data: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancelledBy: userId,
          notes: reason?.trim() || undefined,
        },
      });
      if (claimed.count !== 1) {
        throw new ConflictException({ code: 'STOCKTAKE_NOT_OPEN', message: 'This count is no longer open.' });
      }
      await this.auditInTx({
        companyId,
        userId,
        action: 'CANCEL',
        entity: 'stock_take_sessions',
        entityId: session.id,
        after: { code: session.code, reason: reason ?? null },
      }, tx);
    });
    await this.announce(companyId, session.id, 'CANCEL', userId, null);
    return this.findOne(companyId, session.id, scope);
  }

  private toSummary(row: {
    id: string;
    code: string;
    branchId: string;
    warehouseId: string | null;
    scope: string;
    status: string;
    frozenAt: Date | null;
    createdBy?: string | null;
    approvedAt: Date | null;
    approvedBy: string | null;
    postedAt: Date | null;
    documentId: string | null;
    journalEntryId: string | null;
    createdAt: Date;
    notes: string | null;
    warehouse?: { code: string; nameEn: string; nameAr: string } | null;
    _count?: { lines: number };
  }) {
    return {
      id: row.id,
      code: row.code,
      branchId: row.branchId,
      warehouseId: row.warehouseId,
      warehouseCode: row.warehouse?.code ?? null,
      warehouseNameEn: row.warehouse?.nameEn ?? null,
      warehouseNameAr: row.warehouse?.nameAr ?? null,
      scope: row.scope,
      status: row.status,
      frozenAt: row.frozenAt,
      // Who opened the count. The approver must not be that person, so the
      // screen has to be able to say so before somebody clicks approve and is
      // told by an error message instead.
      createdBy: row.createdBy ?? null,
      approvedAt: row.approvedAt,
      approvedBy: row.approvedBy,
      postedAt: row.postedAt,
      documentId: row.documentId,
      journalEntryId: row.journalEntryId,
      lineCount: row._count?.lines ?? null,
      notes: row.notes,
      createdAt: row.createdAt,
    };
  }
}
