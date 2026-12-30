import { branchReadScope } from '../auth/branch-read-scope';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { assertWarehouseAccess, grantsOf, WarehouseAccessUser, WarehouseAction } from './warehouse-access';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { companyToday, dayInZone } from '../time/company-today';
import { composeQuantity, trimZeros } from '../units/unit-math';

const MONEY_SCALE = 4;

/// Which branches this caller may see warehouses in.
/// `null` means the account is company-wide: no restriction at all.
export type WarehouseScope = string[] | null;

/**
 * Turns the caller's branch assignment into a scope.
 *
 * A person assigned to branches sees only those branches' shelves; a
 * company-wide account (no assignment at all) sees the company. The rule is
 * in one place so the list, the detail, the balances and the write paths
 * cannot drift apart.
 */
export function warehouseScopeOf(user: {
  isSuperAdmin?: boolean;
  roles?: string[] | null;
  branchId?: string | null;
  branchIds?: string[] | null;
}): WarehouseScope {
  // One rule for every branch limit: assigned branches, company-wide for super
  // administrators and deliberately company-wide roles, nothing for ordinary
  // staff without an assignment (see branch-read-scope.ts).
  return branchReadScope(user);
}

/**
 * The places inside a branch where goods sit.
 *
 * Two jobs live here, and they are deliberately in one place:
 *
 *   1. the master data a person edits (create, rename, deactivate, choose the
 *      branch default);
 *   2. `resolve()`, which every posting path calls to answer "which warehouse
 *      did this actually happen in?". It never invents an answer: it either
 *      uses the warehouse named on the document, or the branch's default, and
 *      it refuses a warehouse that belongs to another company or another
 *      branch, because a movement between the wrong two piles is worse than a
 *      refused posting.
 */
@Injectable()
export class WarehouseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async findAll(
    companyId: string,
    query: { branchId?: string; includeInactive?: boolean } = {},
    scope: WarehouseScope = null,
    warehouseIds?: string[],
  ) {
    const where: Prisma.WarehouseWhereInput = { companyId, deletedAt: null, isTransit: false };
    if (!query.includeInactive) where.isActive = true;
    if (query.branchId) where.branchId = query.branchId;
    // Outside a person's branches there is nothing to show, and saying so by
    // returning an empty list is honest: the shelf exists, they do not work
    // there.
    if (scope !== null) where.branchId = { in: scope };
    if (warehouseIds !== undefined) where.id = { in: warehouseIds };

    const items = await this.prisma.warehouse.findMany({
      where,
      orderBy: [{ isDefault: 'desc' }, { code: 'asc' }],
      include: { branch: { select: { code: true, nameEn: true, nameAr: true } } },
    });

    return { items: items.map((row) => this.toResponse(row)), total: items.length };
  }

  async findOne(companyId: string, id: string, scope: WarehouseScope = null) {
    const where: Prisma.WarehouseWhereInput = { id, companyId, deletedAt: null, isTransit: false };
    if (scope !== null) where.branchId = { in: scope };
    const row = await this.prisma.warehouse.findFirst({
      where,
      include: { branch: { select: { code: true, nameEn: true, nameAr: true } } },
    });
    // A warehouse outside the caller's branches is reported as missing rather
    // than forbidden: it is not theirs to know about.
    if (!row) throw new NotFoundException({ code: 'WAREHOUSE_NOT_FOUND', message: 'Warehouse not found' });
    return this.toResponse(row);
  }

  /// Refuses a branch the caller is not assigned to before writing anything.
  private assertInScope(scope: WarehouseScope, branchId: string) {
    if (scope === null) return;
    if (!scope.includes(branchId)) {
      throw new ForbiddenException({ code: 'LOT_WAREHOUSE_OTHER_BRANCH', message: 'هذا المخزن يخص فرعًا غير مسند إليك. / This warehouse belongs to a branch you are not assigned to.' });
    }
  }

  /// The store's purpose as the API spells it, refused by name when it is not
  /// one of the three the program knows.
  private purpose(value: unknown): 'RAW' | 'FINISHED' | 'GENERAL' {
    const text = String(value ?? '').trim().toUpperCase();
    if (!text) return 'GENERAL';
    if (text !== 'RAW' && text !== 'FINISHED' && text !== 'GENERAL') {
      throw new BadRequestException({
        code: 'WAREHOUSE_PURPOSE_INVALID',
        message: 'purpose must be RAW, FINISHED or GENERAL',
      });
    }
    return text;
  }

  async create(
    companyId: string,
    userId: string,
    dto: Record<string, unknown>,
    scope: WarehouseScope = null,
  ) {
    const code = this.text(dto.code, 'code');
    if (code.length > 20 || /\s/.test(code)) {
      throw new BadRequestException({ code: 'WAREHOUSE_CODE_FORMAT', message: 'The warehouse code must be at most 20 characters with no spaces' });
    }
    const enteredEn = String(dto.nameEn ?? '').trim();
    const enteredAr = String(dto.nameAr ?? '').trim();
    if (!enteredEn && !enteredAr) throw new BadRequestException({ code: 'WAREHOUSE_NAME_REQUIRED', message: 'Provide an Arabic or English warehouse name' });
    const nameEn = enteredEn || enteredAr;
    const nameAr = enteredAr || enteredEn;
    const branchId = await this.branch(companyId, this.text(dto.branchId, 'branchId'));
    this.assertInScope(scope, branchId);

    const existing = await this.prisma.warehouse.findFirst({
      where: { companyId, code },
      select: { id: true, deletedAt: true },
    });
    if (existing && existing.deletedAt) {
      throw new ConflictException({ code: 'WAREHOUSE_CODE_RETIRED', message: `Warehouse code ${code} belonged to a deleted warehouse`, params: { code: code } });
    }
    if (existing && !existing.deletedAt) {
      throw new ConflictException({ code: 'WAREHOUSE_CODE_TAKEN', message: `Warehouse code ${code} is already used`, params: { code: code } });
    }

    // The first warehouse of a branch is its default without being asked:
    // a branch with none would leave documents with nowhere to post.
    const count = await this.prisma.warehouse.count({
      where: { companyId, branchId, deletedAt: null, isTransit: false },
    });
    const isDefault = dto.isDefault === true || count === 0;
    if (isDefault && dto.isActive === false) {
      throw new BadRequestException({ code: 'WAREHOUSE_DEFAULT_INACTIVE', message: `Warehouse ${code} would be the default of its branch and cannot be created disabled`, params: { code: code } });
    }

    // What the store is for. A company that does not say gets GENERAL, which is
    // every list - the behaviour it had before the column existed.
    const purpose = this.purpose(dto.purpose);

    const created = await this.prisma.$transaction(async (tx) => {
      if (isDefault) {
        await tx.warehouse.updateMany({
          where: { companyId, branchId, isDefault: true, deletedAt: null },
          data: { isDefault: false },
        });
      }
      return tx.warehouse.create({
        data: {
          companyId,
          branchId,
          code,
          nameEn,
          nameAr,
          address: (dto.address as string) ?? null,
          isDefault,
          isActive: dto.isActive === false ? false : true,
          purpose,
          createdBy: userId,
        },
      });
    });

    await this.audit.record({
      companyId,
      userId,
      action: 'CREATE',
      entity: 'warehouses',
      entityId: created.id,
      after: { code, nameEn, nameAr, branchId, isDefault },
    });

    return this.findOne(companyId, created.id);
  }

  async update(
    companyId: string,
    userId: string,
    id: string,
    dto: Record<string, unknown>,
    scope: WarehouseScope = null,
  ) {
    const before = await this.prisma.warehouse.findFirst({
      where: { id, companyId, deletedAt: null, isTransit: false },
    });
    if (!before) throw new NotFoundException({ code: 'WAREHOUSE_NOT_FOUND', message: 'Warehouse not found' });
    this.assertInScope(scope, before.branchId);
    if (dto.branchId !== undefined) {
      this.assertInScope(
        scope,
        await this.branch(companyId, this.text(dto.branchId, 'branchId')),
      );
    }

    if (dto.branchId !== undefined && String(dto.branchId).trim() !== before.branchId) {
      // Moving a warehouse would re-attribute its history to another branch and
      // could leave the old branch without its default warehouse.
      if (before.isDefault) {
        throw new BadRequestException({ code: 'WAREHOUSE_BRANCH_CHANGE_DEFAULT', message: 'The default warehouse of a branch cannot be moved to another branch; make another warehouse the default first', params: { code: before.code } });
      }
      const held = await this.prisma.warehouseStockBalance.count({ where: { companyId, warehouseId: id } });
      const moved = held > 0 ? 1 : await this.prisma.stockMovement.count({ where: { companyId, warehouseId: id } });
      if (held > 0 || moved > 0) {
        throw new BadRequestException({ code: 'WAREHOUSE_BRANCH_CHANGE_HAS_HISTORY', message: 'A warehouse with stock or stock movements cannot be moved to another branch; create a new warehouse in that branch instead', params: { code: before.code } });
      }
    }

    const data: Prisma.WarehouseUpdateInput = {};
    if (dto.nameEn !== undefined || dto.nameAr !== undefined) {
      const enteredEn = String(dto.nameEn ?? '').trim() || before.nameEn.trim();
      const enteredAr = String(dto.nameAr ?? '').trim() || before.nameAr.trim();
      if (!enteredEn && !enteredAr) throw new BadRequestException({ code: 'WAREHOUSE_NAME_REQUIRED', message: 'Provide an Arabic or English warehouse name' });
      data.nameEn = enteredEn || enteredAr;
      data.nameAr = enteredAr || enteredEn;
    }
    if (dto.address !== undefined) data.address = (dto.address as string) ?? null;
    if (dto.purpose !== undefined) data.purpose = this.purpose(dto.purpose);
    if (dto.isActive !== undefined) data.isActive = dto.isActive === true;
    if (dto.branchId !== undefined) {
      data.branch = {
        connect: { id: await this.branch(companyId, this.text(dto.branchId, 'branchId')) },
      };
    }

    const makeDefault = dto.isDefault === true;
    // Documents post into the default warehouse of a branch. Pointing that at a
    // switched-off shelf leaves the branch with nowhere to post, so the two
    // states are refused together.
    const staysActive = dto.isActive === undefined ? before.isActive : dto.isActive === true;
    if (makeDefault && !staysActive) {
      throw new BadRequestException({ code: 'WAREHOUSE_DEFAULT_INACTIVE', message: `Warehouse ${before.code} is disabled and cannot be the default of its branch`, params: { code: before.code } });
    }
    if (before.isDefault && dto.isDefault === false) {
      throw new BadRequestException({ code: 'WAREHOUSE_DEFAULT_KEEP', message: 'A branch must keep a default warehouse; name another one instead' });
    }
    if (dto.isActive === false && before.isDefault) {
      throw new BadRequestException({ code: 'WAREHOUSE_DEFAULT_KEEP', message: 'The default warehouse of a branch cannot be deactivated; make another one the default first' });
    }

    if (dto.isActive === false && before.isActive) await this.assertEmptyBeforeDeactivation(companyId, id, before.code);
    const updated = await this.prisma.$transaction(async (tx) => {
      if (makeDefault) {
        await tx.warehouse.updateMany({
          where: {
            companyId,
            branchId: before.branchId,
            isDefault: true,
            deletedAt: null,
            NOT: { id },
          },
          data: { isDefault: false },
        });
        data.isDefault = true;
      }
      return tx.warehouse.update({ where: { id }, data });
    });

    await this.audit.record({
      companyId,
      userId,
      action: 'UPDATE',
      entity: 'warehouses',
      entityId: id,
      before: { nameEn: before.nameEn, isActive: before.isActive, isDefault: before.isDefault },
      after: { nameEn: updated.nameEn, isActive: updated.isActive, isDefault: updated.isDefault },
    });

    return this.findOne(companyId, id);
  }

  /// A warehouse that still holds goods cannot be switched off: its stock would stay on the
  /// books where no document can reach it. Empty it with a transfer or an issue first.
  private async assertEmptyBeforeDeactivation(companyId: string, id: string, code: string) {
    const held = await this.prisma.warehouseStockBalance.count({
      where: { companyId, warehouseId: id, quantity: { not: 0 } },
    });
    if (held > 0) {
      throw new BadRequestException({ code: 'WAREHOUSE_HAS_STOCK', message: 'The warehouse still holds stock; move it out before deactivating', params: { code, count: held } });
    }
    // Unposted documents and open counts name this warehouse: switching it off would strand them
    // (the approver could no longer post them). Post or cancel them first.
    const db = this.prisma as unknown as { stockDocument?: { count?: unknown }; stockTakeSession?: { count?: unknown }; stockTransfer?: { count?: unknown } };
    const drafts = typeof db.stockDocument?.count === 'function'
      ? await this.prisma.stockDocument.count({
          where: { companyId, deletedAt: null, status: 'DRAFT', OR: [{ fromWarehouseId: id }, { toWarehouseId: id }] },
        })
      : 0;
    const counts = typeof db.stockTakeSession?.count === 'function'
      ? await this.prisma.stockTakeSession.count({
          where: { companyId, warehouseId: id, status: { in: ['COUNTING', 'REVIEW', 'APPROVED'] } },
        })
      : 0;
    // A transfer that has not finished still needs this warehouse to dispatch from or receive into.
    const transfers = typeof db.stockTransfer?.count === 'function'
      ? await this.prisma.stockTransfer.count({
          where: {
            companyId,
            status: { notIn: ['RECEIVED', 'SETTLED', 'REJECTED', 'CANCELLED', 'CANCEL', 'CLOSED'] },
            OR: [{ sourceWarehouseId: id }, { destinationWarehouseId: id }],
          },
        })
      : 0;
    if (transfers > 0) {
      throw new BadRequestException({ code: 'WAREHOUSE_HAS_OPEN_TRANSFERS', message: 'The warehouse has unfinished stock transfers; receive, close or cancel them before deactivating. / للمخزن تحويلات لم تكتمل، استلمها أو أغلقها أو ألغها قبل الإيقاف.', params: { code, count: transfers } });
    }
    if (drafts + counts > 0) {
      throw new BadRequestException({ code: 'WAREHOUSE_HAS_OPEN_DOCUMENTS', message: 'The warehouse has unposted stock documents or an open stock count; post or cancel them before deactivating. / للمخزن مستندات غير مرحّلة أو جرد مفتوح، رحّلها أو ألغها قبل الإيقاف.', params: { code, count: drafts + counts } });
    }
  }

  async deactivate(
    companyId: string,
    userId: string,
    id: string,
    scope: WarehouseScope = null,
  ) {
    const before = await this.prisma.warehouse.findFirst({
      where: { id, companyId, deletedAt: null, isTransit: false },
    });
    if (!before) throw new NotFoundException({ code: 'WAREHOUSE_NOT_FOUND', message: 'Warehouse not found' });
    this.assertInScope(scope, before.branchId);
    if (before.isDefault) {
      throw new BadRequestException({ code: 'WAREHOUSE_DEFAULT_KEEP', message: 'The default warehouse of a branch cannot be deactivated; make another one the default first' });
    }

    await this.assertEmptyBeforeDeactivation(companyId, id, before.code);
    await this.prisma.warehouse.update({ where: { id }, data: { isActive: false } });
    await this.audit.record({
      companyId,
      userId,
      action: 'DEACTIVATE',
      entity: 'warehouses',
      entityId: id,
      before: { isActive: true },
      after: { isActive: false },
    });

    return this.findOne(companyId, id);
  }

  /// Puts a warehouse back into service. Reactivating never changes which
  /// warehouse of the branch is the default: that is a separate, explicit
  /// decision, and silently moving it would change where tomorrow's postings
  /// land.
  async reactivate(
    companyId: string,
    userId: string,
    id: string,
    scope: WarehouseScope = null,
  ) {
    const before = await this.prisma.warehouse.findFirst({
      where: { id, companyId, deletedAt: null, isTransit: false },
    });
    if (!before) throw new NotFoundException({ code: 'WAREHOUSE_NOT_FOUND', message: 'Warehouse not found' });
    this.assertInScope(scope, before.branchId);

    await this.prisma.warehouse.update({ where: { id }, data: { isActive: true } });
    await this.audit.record({
      companyId,
      userId,
      action: 'REACTIVATE',
      entity: 'warehouses',
      entityId: id,
      before: { isActive: before.isActive },
      after: { isActive: true },
    });

    return this.findOne(companyId, id, scope);
  }

  /**
   * What every warehouse holds, item by item, with the packing breakdown.
   *
   * The per-warehouse figure comes from `stock_movements`, the same IN-minus-
   * OUT formula the branch balance uses, so the branch total is the sum of
   * its warehouses by construction rather than by a second, disagreeing
   * query. `stock_balances` has no warehouse dimension and is deliberately not
   * used here.
   *
   * The quantity is the stored base-unit number (correct, and unreadable);
   * `breakdown` beside it is the same number rendered in the item's own units
   * (5 كراتين + 4 عبوات) without changing what is stored.
   */
  async balanceReport(
    companyId: string,
    query: {
      branchId?: string;
      warehouseId?: string;
      itemId?: string;
      q?: string;
      includeZero?: boolean;
      asOf?: string;
    } = {},
    scope: WarehouseScope = null,
    warehouseIds?: string[],
    mayReadCost = true,
  ) {
    const asOf = await this.asOfDate(companyId, query.asOf);
    const search = (query.q ?? '').trim();

    // The as-of-today report is a current-state read: `warehouse_stock_balances`
    // is maintained inside each posting transaction, so the same numbers come
    // from a small table instead of re-aggregating every movement the company
    // ever recorded. Only a historical as-of walks the ledger.
    const todayEnd = new Date(`${await this.companyDay(companyId)}T23:59:59.999Z`);
    if (asOf.getTime() >= todayEnd.getTime()) {
      const rows = await this.prisma.$queryRaw<
        Array<{
          warehouseId: string;
          warehouseCode: string;
          warehouseNameEn: string;
          warehouseNameAr: string;
          branchId: string;
          branchCode: string;
          branchNameEn: string;
          branchNameAr: string;
          itemId: string;
          itemCode: string;
          itemNameEn: string;
          itemNameAr: string;
          unit: string;
          quantity: Prisma.Decimal;
          value: Prisma.Decimal;
        }>
      >(Prisma.sql`
        SELECT w.id AS "warehouseId", w.code AS "warehouseCode",
               w."nameEn" AS "warehouseNameEn", w."nameAr" AS "warehouseNameAr",
               b.id AS "branchId", b.code AS "branchCode",
               b."nameEn" AS "branchNameEn", b."nameAr" AS "branchNameAr",
               i.id AS "itemId", i.code AS "itemCode",
               i."nameEn" AS "itemNameEn", i."nameAr" AS "itemNameAr",
               i.unit,
               sb."quantity" AS quantity, sb."value" AS value
          FROM "warehouse_stock_balances" sb
          JOIN items i ON i.id = sb."itemId"
          JOIN warehouses w ON w.id = sb."warehouseId"
          JOIN branches b ON b.id = w."branchId"
         WHERE sb."companyId" = ${companyId}::uuid
           AND w."deletedAt" IS NULL
           AND w."isTransit" = false
           ${query.warehouseId ? Prisma.sql`AND w.id = ${query.warehouseId}::uuid` : Prisma.empty}
           ${warehouseIds !== undefined ? Prisma.sql`AND w.id = ANY(${warehouseIds}::uuid[])` : Prisma.empty}
           ${query.branchId ? Prisma.sql`AND w."branchId" = ${query.branchId}::uuid` : Prisma.empty}
           ${scope !== null ? Prisma.sql`AND w."branchId" = ANY(${scope}::uuid[])` : Prisma.empty}
           ${query.itemId ? Prisma.sql`AND sb."itemId" = ${query.itemId}::uuid` : Prisma.empty}
           ${search ? Prisma.sql`AND (i.code ILIKE ${'%' + search + '%'} OR i."nameAr" ILIKE ${'%' + search + '%'} OR i."nameEn" ILIKE ${'%' + search + '%'})` : Prisma.empty}
           ${query.includeZero ? Prisma.empty : Prisma.sql`AND (sb."quantity" <> 0 OR sb."value" <> 0)`}
         ORDER BY b.code, w.code, i.code
      `);
      return this.balanceReportRows(companyId, rows, asOf, mayReadCost);
    }

    const rows = await this.prisma.$queryRaw<
      Array<{
        warehouseId: string;
        warehouseCode: string;
        warehouseNameEn: string;
        warehouseNameAr: string;
        branchId: string;
        branchCode: string;
        branchNameEn: string;
        branchNameAr: string;
        itemId: string;
        itemCode: string;
        itemNameEn: string;
        itemNameAr: string;
        unit: string;
        quantity: Prisma.Decimal;
        value: Prisma.Decimal;
      }>
    >(Prisma.sql`
      SELECT w.id AS "warehouseId", w.code AS "warehouseCode",
             w."nameEn" AS "warehouseNameEn", w."nameAr" AS "warehouseNameAr",
             b.id AS "branchId", b.code AS "branchCode",
             b."nameEn" AS "branchNameEn", b."nameAr" AS "branchNameAr",
             i.id AS "itemId", i.code AS "itemCode",
             i."nameEn" AS "itemNameEn", i."nameAr" AS "itemNameAr",
             i.unit,
             COALESCE(SUM(CASE WHEN m.direction = 'IN' THEN m.quantity ELSE -m.quantity END), 0) AS quantity,
             COALESCE(SUM(CASE WHEN m.direction = 'IN' THEN m."totalCost" ELSE -m."totalCost" END), 0) AS value
        FROM stock_movements m
        JOIN items i ON i.id = m."itemId"
        JOIN warehouses w ON w.id = m."warehouseId"
        JOIN branches b ON b.id = w."branchId"
       WHERE m."companyId" = ${companyId}::uuid
         AND w."deletedAt" IS NULL
         AND w."isTransit" = false
         AND m."movementDate" <= ${asOf}::date
         ${query.warehouseId ? Prisma.sql`AND w.id = ${query.warehouseId}::uuid` : Prisma.empty}
         ${warehouseIds !== undefined ? Prisma.sql`AND w.id = ANY(${warehouseIds}::uuid[])` : Prisma.empty}
         ${query.branchId ? Prisma.sql`AND w."branchId" = ${query.branchId}::uuid` : Prisma.empty}
         ${scope !== null ? Prisma.sql`AND w."branchId" = ANY(${scope}::uuid[])` : Prisma.empty}
         ${query.itemId ? Prisma.sql`AND m."itemId" = ${query.itemId}::uuid` : Prisma.empty}
         ${search ? Prisma.sql`AND (i.code ILIKE ${'%' + search + '%'} OR i."nameAr" ILIKE ${'%' + search + '%'} OR i."nameEn" ILIKE ${'%' + search + '%'})` : Prisma.empty}
       GROUP BY w.id, w.code, w."nameEn", w."nameAr", b.id, b.code, b."nameEn", b."nameAr",
                i.id, i.code, i."nameEn", i."nameAr", i.unit
      HAVING ${query.includeZero ? Prisma.sql`TRUE` : Prisma.sql`
        COALESCE(SUM(CASE WHEN m.direction = 'IN' THEN m.quantity ELSE -m.quantity END), 0) <> 0
        OR COALESCE(SUM(CASE WHEN m.direction = 'IN' THEN m."totalCost" ELSE -m."totalCost" END), 0) <> 0`}
       ORDER BY b.code, w.code, i.code
    `);

    return this.balanceReportRows(companyId, rows, asOf, mayReadCost);
  }

  /// The rows both balance-report paths share: unit breakdowns, per-item and
  /// per-warehouse roll-ups, and the row cap. Totals are computed over the
  /// whole matching set BEFORE the cap, so a cut page still adds up right and
  /// says it is cut.
  private async balanceReportRows(
    companyId: string,
    rows: Array<{
      warehouseId: string;
      warehouseCode: string;
      warehouseNameEn: string;
      warehouseNameAr: string;
      branchId: string;
      branchCode: string;
      branchNameEn: string;
      branchNameAr: string;
      itemId: string;
      itemCode: string;
      itemNameEn: string;
      itemNameAr: string;
      unit: string;
      quantity: Prisma.Decimal;
      value: Prisma.Decimal;
    }>,
    asOf: Date,
    mayReadCost: boolean,
  ) {
    // The units of every item in the page, in one read, so the breakdown in
    // the report is the catalogue the item screen shows - not a guess.
    const itemIds = [...new Set(rows.map((row) => row.itemId))];
    const units = itemIds.length
      ? await this.prisma.itemUnit.findMany({
          where: { itemId: { in: itemIds }, isActive: true },
          select: { id: true, itemId: true, unit: true, factor: true },
        })
      : [];
    const unitsByItem = new Map<
      string,
      Array<{ id: string; unit: string; factor: Prisma.Decimal; isActive: boolean }>
    >();
    for (const row of units) {
      const list = unitsByItem.get(row.itemId) ?? [];
      list.push({
        id: row.id,
        unit: row.unit,
        factor: new Prisma.Decimal(row.factor),
        isActive: true,
      });
      unitsByItem.set(row.itemId, list);
    }

    const items = rows.map((row) => {
      const quantity = new Prisma.Decimal(row.quantity);
      const value = new Prisma.Decimal(row.value);
      const breakdown = composeQuantity(
        quantity,
        unitsByItem.get(row.itemId) ?? [],
        row.unit,
      );
      return {
        warehouseId: row.warehouseId,
        warehouseCode: row.warehouseCode,
        warehouseNameEn: row.warehouseNameEn,
        warehouseNameAr: row.warehouseNameAr,
        branchId: row.branchId,
        branchCode: row.branchCode,
        branchNameEn: row.branchNameEn,
        branchNameAr: row.branchNameAr,
        itemId: row.itemId,
        itemCode: row.itemCode,
        itemNameEn: row.itemNameEn,
        itemNameAr: row.itemNameAr,
        unit: row.unit,
        quantity: quantity.toFixed(MONEY_SCALE),
        quantityText: trimZeros(quantity),
        breakdown,
        // A cost is a cost: absent, not zero, when the caller may not see it.
        value: mayReadCost ? value.toFixed(MONEY_SCALE) : null,
        averageCost: mayReadCost
          ? quantity.isZero()
            ? null
            : value.div(quantity).toFixed(MONEY_SCALE)
          : null,
      };
    });

    // The item's total across the warehouses in this page: the number a
    // branch manager expects to equal the branch balance.
    const byItem = new Map<
      string,
      { itemId: string; quantity: Prisma.Decimal; value: Prisma.Decimal; warehouses: number }
    >();
    for (const row of items) {
      const entry = byItem.get(row.itemId) ?? {
        itemId: row.itemId,
        quantity: new Prisma.Decimal(0),
        value: new Prisma.Decimal(0),
        warehouses: 0,
      };
      entry.quantity = entry.quantity.plus(row.quantity);
      entry.value = entry.value.plus(row.value ?? 0);
      entry.warehouses += 1;
      byItem.set(row.itemId, entry);
    }

    const byWarehouse = new Map<
      string,
      { warehouseId: string; warehouseCode: string; value: Prisma.Decimal; items: number }
    >();
    for (const row of items) {
      const entry = byWarehouse.get(row.warehouseId) ?? {
        warehouseId: row.warehouseId,
        warehouseCode: row.warehouseCode,
        value: new Prisma.Decimal(0),
        items: 0,
      };
      entry.value = entry.value.plus(row.value ?? 0);
      entry.items += 1;
      byWarehouse.set(row.warehouseId, entry);
    }

    const REPORT_ROW_CAP = 5000;
    const truncated = items.length > REPORT_ROW_CAP;
    const shown = truncated ? items.slice(0, REPORT_ROW_CAP) : items;

    return {
      asOf: asOf.toISOString().slice(0, 10),
      rows: shown,
      rowCount: items.length,
      truncated,
      // Over the whole matching set, not the shown page: a cut report still
      // adds up, and this is the shape the report screen already reads.
      totals: {
        value: mayReadCost
          ? items.reduce((sum, row) => sum.plus(row.value ?? 0), new Prisma.Decimal(0)).toFixed(MONEY_SCALE)
          : null,
        rows: items.length,
      },
      ...(truncated
        ? {
            truncatedNote:
              'العرض مقتطع لكن الإجماليات كاملة. ضيّق البحث أو اختر مخزنًا أو فرعًا لترى كل البنود. / The list is cut but the totals are complete. Narrow the search or pick a warehouse or branch to see every row.',
          }
        : {}),
      itemTotals: [...byItem.values()].map((entry) => ({
        itemId: entry.itemId,
        quantity: entry.quantity.toFixed(MONEY_SCALE),
        quantityText: trimZeros(entry.quantity),
        value: mayReadCost ? entry.value.toFixed(MONEY_SCALE) : null,
        warehouses: entry.warehouses,
      })),
      warehouseTotals: [...byWarehouse.values()].map((entry) => ({
        warehouseId: entry.warehouseId,
        warehouseCode: entry.warehouseCode,
        value: mayReadCost ? entry.value.toFixed(MONEY_SCALE) : null,
        items: entry.items,
      })),
    };
  }


  /**
   * The warehouse a document happened in.
   *
   * Called inside the posting transaction, so a movement and the claim on the
   * warehouse are written or rolled back together. When the document names
   * none, the branch's default is used - and created on the spot if the branch
   * somehow has none, because refusing to post a sale over a missing master
   * record would be the wrong answer.
   */
  /// Sales and purchase documents move stock too, so a person restricted to
  /// some warehouses may not post them against another one. The stock screens
  /// already refuse; this closes the same door for invoices and returns.
  /// A document naming no warehouse uses the branch default, so that is the
  /// shelf checked. Service-only documents (no item lines) are not stock.
  async assertDocumentAccess(
    user: WarehouseAccessUser | null | undefined,
    side: 'sales' | 'purchases',
    companyId: string,
    id: string,
    phase: 'post' | 'reverse',
  ): Promise<void> {
    if (!grantsOf(user)) return;
    const select = { branchId: true, warehouseId: true, documentType: true, lines: { select: { itemId: true } } } as const;
    const doc =
      side === 'sales'
        ? await this.prisma.salesInvoice.findFirst({ where: { id, companyId, deletedAt: null }, select })
        : await this.prisma.purchaseInvoice.findFirst({ where: { id, companyId, deletedAt: null }, select });
    if (!doc) return; // the service answers "not found" with its own message
    const action = documentStockAction(side, String(doc.documentType), phase);
    await this.assertAccessForNewDocument(user, companyId, doc.branchId, doc.warehouseId, action, doc.lines.some((l) => !!l.itemId));
  }

  /// For a document being created or edited: the warehouse it names (or the
  /// branch default) must allow the stock movement the document will make.
  async assertAccessForNewDocument(
    user: WarehouseAccessUser | null | undefined,
    companyId: string,
    branchId: string | null | undefined,
    warehouseId: string | null | undefined,
    action: WarehouseAction,
    hasItemLines = true,
  ): Promise<void> {
    if (!grantsOf(user) || !hasItemLines) return;
    let target = warehouseId ?? null;
    if (!target && !branchId) return;
    if (!target) {
      const fallback = await this.prisma.warehouse.findFirst({
        where: { companyId, branchId: branchId!, deletedAt: null },
        orderBy: [{ isDefault: 'desc' }, { code: 'asc' }],
        select: { id: true },
      });
      target = fallback?.id ?? null;
    }
    assertWarehouseAccess(user, target, action);
  }

  async resolve(
    tx: Prisma.TransactionClient,
    companyId: string,
    branchId: string,
    warehouseId?: string | null,
  ): Promise<string | null> {
    if (warehouseId) {
      const named = await tx.warehouse.findFirst({
        where: { id: warehouseId, companyId, deletedAt: null },
        select: { id: true, branchId: true, isActive: true, code: true },
      });
      if (!named) throw new BadRequestException({ code: 'WAREHOUSE_MISSING', message: 'The warehouse does not exist in this company' });
      if (named.branchId !== branchId) {
        throw new BadRequestException({ code: 'WAREHOUSE_OTHER_BRANCH', message: `Warehouse ${named.code} belongs to another branch; a document cannot move goods across branches`, params: { code: named.code } });
      }
      if (!named.isActive) {
        throw new BadRequestException({ code: 'WAREHOUSE_DOC_INACTIVE', message: `Warehouse ${named.code} is inactive`, params: { code: named.code } });
      }
      return named.id;
    }

    const fallback = await tx.warehouse.findFirst({
      where: { companyId, branchId, deletedAt: null, isActive: true },
      orderBy: [{ isDefault: 'desc' }, { code: 'asc' }],
      select: { id: true },
    });
    if (fallback) return fallback.id;
    // Warehouses exist but every one is switched off: do not drop goods into one of them.
    const inactive = await tx.warehouse.findFirst({
      where: { companyId, branchId, deletedAt: null },
      orderBy: [{ isDefault: 'desc' }, { code: 'asc' }],
      select: { code: true },
    });
    if (inactive) {
      throw new BadRequestException({ code: 'WAREHOUSE_DOC_INACTIVE', message: `Warehouse ${inactive.code} is inactive`, params: { code: inactive.code } });
    }

    // A branch with nowhere to put goods cannot be allowed to stop a posting.
    // The customer's delivery has already happened; refusing the invoice over
    // a missing master record would be the wrong answer, so the warehouse is
    // created here, once, and named after the branch.
    const branch = await tx.branch.findFirst({
      where: { id: branchId, companyId, deletedAt: null },
      select: { code: true, nameEn: true, nameAr: true },
    });
    if (!branch) return null;

    const created = await tx.warehouse.create({
      data: {
        companyId,
        branchId,
        code: `${branch.code}-MAIN`,
        nameEn: `${branch.nameEn} main store`,
        nameAr: `${branch.nameAr} - المخزن الرئيسي`,
        isDefault: true,
      },
      select: { id: true },
    });
    return created.id;
  }

  /**
   * Resolves the historical location for an accounting reversal. A warehouse
   * that was used by a posted document may since have been deactivated; that
   * must not make the original movement impossible to reverse. New postings
   * still use `resolve()`, which rejects inactive warehouses.
   */
  async resolveForReversal(
    tx: Prisma.TransactionClient,
    companyId: string,
    branchId: string,
    warehouseId?: string | null,
  ): Promise<string | null> {
    if (!warehouseId) return this.resolve(tx, companyId, branchId);
    const historical = await tx.warehouse.findFirst({
      where: { id: warehouseId, companyId, branchId, deletedAt: null },
      select: { id: true },
    });
    if (!historical) {
      throw new BadRequestException({ code: 'WAREHOUSE_ORIGINAL_UNAVAILABLE', message: 'The warehouse recorded on the original document is no longer available in this company and branch.' });
    }
    return historical.id;
  }

  /**
   * Takes a row lock on the warehouse so two postings draining the same
   * warehouse cannot both read the same available quantity. The second
   * transaction blocks here until the first commits, then re-reads the
   * movements and sees the reduced availability.
   */
  async lockForPosting(
    tx: Prisma.TransactionClient,
    companyId: string,
    warehouseId: string,
  ): Promise<void> {
    await tx.$queryRaw(Prisma.sql`
      SELECT id
        FROM warehouses
       WHERE id = ${warehouseId}::uuid
         AND "companyId" = ${companyId}::uuid
         AND "deletedAt" IS NULL
       FOR UPDATE
    `);
  }

  /**
   * Base-unit quantity one warehouse currently holds for an item, read from
   * `warehouse_stock_balances`. The table is written inside the same posting
   * transaction as the movement itself, so the figure is the same IN-minus-OUT
   * total the ledger would give - without re-aggregating the item's whole
   * history on every line of every posting.
   */
  async availableQuantity(
    tx: Prisma.TransactionClient,
    companyId: string,
    warehouseId: string,
    itemId: string,
  ): Promise<Prisma.Decimal> {
    const rows = await tx.$queryRaw<Array<{ quantity: Prisma.Decimal }>>(Prisma.sql`
      SELECT "quantity"
        FROM "warehouse_stock_balances"
       WHERE "companyId" = ${companyId}::uuid
         AND "warehouseId" = ${warehouseId}::uuid
         AND "itemId" = ${itemId}::uuid
    `);
    return new Prisma.Decimal(rows[0]?.quantity ?? 0);
  }

  /**
   * Business rule enforced at the domain layer (never only in a controller or
   * the Flutter client): when negative stock is disallowed, no OUT operation
   * may push a specific warehouse below zero, even when the branch total or
   * another aggregation level would cover the quantity.
   *
   * Deliberately a no-op when the posting resolves to no warehouse at all
   * (the branch-level guard and the stock_balances nonnegative CHECK remain
   * the backstop), or when the company explicitly permits negative stock.
   */
  async assertWarehouseAvailable(input: {
    tx: Prisma.TransactionClient;
    companyId: string;
    warehouseId: string | null | undefined;
    itemId: string;
    quantity: Prisma.Decimal;
    allowNegative: boolean;
    reference: string;
  }): Promise<void> {
    const { tx, companyId, warehouseId, itemId, quantity, allowNegative, reference } = input;
    if (allowNegative || !warehouseId) return;
    await this.lockForPosting(tx, companyId, warehouseId);
    const available = await this.availableQuantity(tx, companyId, warehouseId, itemId);
    if (available.lessThan(quantity)) {
      throw new BadRequestException({ code: 'STOCK_SHORT_IN_WAREHOUSE', message: `الكمية لا تكفي في المخزن المحدد: المتاح ${available.toFixed(MONEY_SCALE)} والمطلوب ${quantity.toFixed(MONEY_SCALE)} في ${reference}. راجع الكمية أو حركات هذا المخزن، ثم أعد المحاولة؛ لم يُرحَّل شيء. / ` +
          `Not enough stock in the selected warehouse: ${available.toFixed(MONEY_SCALE)} available, ` +
          `${quantity.toFixed(MONEY_SCALE)} requested in ${reference}. Review the quantity or this warehouse's movements, then try again; nothing was posted.` });
    }
  }

  /** What one warehouse holds, read from the movements that put it there. */
  async stock(
    companyId: string,
    warehouseId: string,
    query: { asOf?: string; itemId?: string } = {},
    scope: WarehouseScope = null,
  ) {
    const warehouse = await this.prisma.warehouse.findFirst({
      where: {
        id: warehouseId,
        companyId,
        deletedAt: null,
        isTransit: false,
        ...(scope !== null ? { branchId: { in: scope } } : {}),
      },
      include: { branch: { select: { code: true, nameEn: true, nameAr: true } } },
    });
    if (!warehouse) throw new NotFoundException({ code: 'WAREHOUSE_NOT_FOUND', message: 'Warehouse not found' });

    const asOf = await this.asOfDate(companyId, query.asOf);
    const rows = await this.prisma.$queryRaw<
      Array<{
        itemId: string;
        code: string;
        nameEn: string;
        nameAr: string;
        unit: string;
        quantity: Prisma.Decimal;
        value: Prisma.Decimal;
      }>
    >(Prisma.sql`
      SELECT i.id AS "itemId", i.code, i."nameEn", i."nameAr", i.unit,
             COALESCE(SUM(CASE WHEN m.direction = 'IN' THEN m.quantity ELSE -m.quantity END), 0) AS quantity,
             COALESCE(SUM(CASE WHEN m.direction = 'IN' THEN m."totalCost" ELSE -m."totalCost" END), 0) AS value
        FROM stock_movements m
        JOIN items i ON i.id = m."itemId"
       WHERE m."companyId" = ${companyId}::uuid
         AND m."warehouseId" = ${warehouseId}::uuid
         AND m."movementDate" <= ${asOf}::date
         ${query.itemId ? Prisma.sql`AND m."itemId" = ${query.itemId}::uuid` : Prisma.empty}
       GROUP BY i.id, i.code, i."nameEn", i."nameAr", i.unit
      HAVING COALESCE(SUM(CASE WHEN m.direction = 'IN' THEN m.quantity ELSE -m.quantity END), 0) <> 0
          OR COALESCE(SUM(CASE WHEN m.direction = 'IN' THEN m."totalCost" ELSE -m."totalCost" END), 0) <> 0
       ORDER BY i.code
    `);

    return {
      warehouse: this.toResponse(warehouse),
      asOf: asOf.toISOString().slice(0, 10),
      rows: rows.map((row) => ({
        itemId: row.itemId,
        code: row.code,
        nameEn: row.nameEn,
        nameAr: row.nameAr,
        unit: row.unit,
        quantity: new Prisma.Decimal(row.quantity).toFixed(MONEY_SCALE),
        value: new Prisma.Decimal(row.value).toFixed(MONEY_SCALE),
      })),
      totals: {
        value: rows
          .reduce((sum, row) => sum.plus(new Prisma.Decimal(row.value)), new Prisma.Decimal(0))
          .toFixed(MONEY_SCALE),
      },
    };
  }

  private async branch(companyId: string, branchId: string) {
    const branch = await this.prisma.branch.findFirst({
      where: { id: branchId, companyId, deletedAt: null },
      select: { id: true },
    });
    if (!branch) throw new BadRequestException({ code: 'BRANCH_MISSING', message: 'The branch does not exist in this company' });
    return branch.id;
  }

  /// The company's own day, read from its row; the Cairo day in the code stays
  /// only as a fallback for when the row cannot be read.
  private async companyDay(companyId: string): Promise<string> {
    return companyToday(this.prisma as never, companyId).catch(() => dayInZone(null));
  }

  private async asOfDate(companyId: string, value?: string): Promise<Date> {
    // No date given: today as the company's own row says it is, not the UTC day
    // and not the Cairo day written into the code.
    if (!value) return new Date(`${await this.companyDay(companyId)}T23:59:59.999Z`);
    const date = new Date(`${value.slice(0, 10)}T23:59:59.999Z`);
    if (!/^\d{4}-\d{2}-\d{2}/.test(value) || Number.isNaN(date.getTime())) {
      throw new BadRequestException({ code: 'WAREHOUSE_ASOF_INVALID', message: 'The report date is not a valid date (use YYYY-MM-DD)' });
    }
    return date;
  }

  private text(value: unknown, field: string): string {
    const text = String(value ?? '').trim();
    if (!text) throw new BadRequestException({ code: 'WAREHOUSE_FIELD_REQUIRED', message: `${field} is required` });
    return text;
  }

  private toResponse(row: {
    id: string;
    code: string;
    nameEn: string;
    nameAr: string;
    address?: string | null;
    isDefault: boolean;
    isActive: boolean;
    purpose?: 'RAW' | 'FINISHED' | 'GENERAL' | null;
    branchId: string;
    branch?: { code: string; nameEn: string; nameAr: string } | null;
  }) {
    return {
      id: row.id,
      code: row.code,
      nameEn: row.nameEn,
      nameAr: row.nameAr,
      address: row.address ?? null,
      isDefault: row.isDefault,
      isActive: row.isActive,
      // What the store is for. A list that hides it leaves the person who set
      // it with no way to see that every store is still "general", which is the
      // one state where the add-ons cannot tell a raw store from a finished one.
      purpose: row.purpose ?? 'GENERAL',
      branchId: row.branchId,
      branchCode: row.branch?.code ?? null,
      branchNameEn: row.branch?.nameEn ?? null,
      branchNameAr: row.branch?.nameAr ?? null,
    };
  }
}

/**
 * Narrows a requested branch id to the branches the caller is assigned to.
 *
 * The inventory read routes take a `branchId` filter. Passing it to the query
 * unchanged lets an account assigned to one branch read another branch of the
 * same company by typing its id, which is not an access rule a customer would
 * recognise. Reports already narrow this way; the list, ledger and document
 * routes must do it too, and they must do it in one place so a new route
 * cannot quietly forget.
 *
 * `undefined` means "every branch I am allowed to see":
 *   - a company-wide account has no scope, so the filter stays as asked;
 *   - an account with exactly one assigned branch is pinned to it;
 *   - an account with several opens on its home branch when that is one of
 *     them, and is asked to choose otherwise, rather than being given a
 *     merged total that belongs to no single branch.
 */
export function scopedBranchId(
  user: { isSuperAdmin?: boolean; roles?: string[] | null; branchId?: string | null; branchIds?: string[] | null },
  requested?: string | null,
): string | undefined {
  const scope = warehouseScopeOf(user);
  if (scope === null) return requested ?? undefined;
  if (requested) {
    if (!scope.includes(requested)) {
      throw new ForbiddenException({ code: 'BRANCH_OUTSIDE_ASSIGNMENT', message: 'This branch is outside your assignment. / هذا الفرع خارج نطاق صلاحيتك.' });
    }
    return requested;
  }
  if (scope.length === 1) return scope[0];
  if (scope.length === 0) {
    throw new ForbiddenException({ code: 'NO_BRANCH_ASSIGNED', message: 'No branch is assigned to this account. / لا يوجد فرع مسند لهذا الحساب.' });
  }
  // Several assigned branches and none chosen: open on the account's own home
  // branch, exactly as the inventory reports do, instead of failing a screen
  // that has no branch picker. A different branch is still one explicit
  // `branchId` away, and that id is still checked against the assignment.
  if (user.branchId && scope.includes(user.branchId)) return user.branchId;
  throw new BadRequestException({ code: 'BRANCH_SELECT_ASSIGNED', message: 'Select one of your assigned branches. / اختر أحد الفروع المسندة إليك.' });
}

/** Which warehouses the caller may read; `undefined` means all of them. */
export function visibleWarehouseIds(user: {
  isSuperAdmin?: boolean;
  warehouseAccess?: Array<{ warehouseId: string; canView: boolean }> | null;
}): string[] | undefined {
  // `grantsOf` only reads warehouseId/isSuperAdmin for this purpose; the full
  // grant shape is asserted by the entity that loads it.
  const grants = grantsOf(user as Parameters<typeof grantsOf>[0]);
  if (grants === null) return undefined;
  return grants.filter((grant) => grant.canView).map((grant) => grant.warehouseId);
}

/// Which shelf permission a posting or reversal needs: goods leave on a sale
/// and on a purchase return, and arrive on a purchase and a sales return.
export function documentStockAction(side: 'sales' | 'purchases', documentType: string, phase: 'post' | 'reverse'): WarehouseAction {
  const credit = documentType === 'CREDIT_NOTE' || documentType === 'DEBIT_NOTE';
  const goodsLeave = side === 'sales' ? !credit : credit;
  const leavesNow = phase === 'post' ? goodsLeave : !goodsLeave;
  return leavesNow ? 'issue' : 'receive';
}
