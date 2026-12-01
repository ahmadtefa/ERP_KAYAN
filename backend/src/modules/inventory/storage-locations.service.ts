import { companyTodayDate } from '../../common/time/company-today';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma, StockDirection } from '@prisma/client';

import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { WarehouseScope } from '../../common/warehouse/warehouse.service';
import { refreshLotPrimaryLocation } from './lot-primary-location';

const MONEY_SCALE = 4;
const LOCATION_KINDS = ['ZONE', 'AISLE', 'RACK', 'SHELF', 'BIN'] as const;
export type LocationKind = (typeof LOCATION_KINDS)[number];

/// The order a location may sit at inside another.
///
/// A bin belongs in a shelf or a rack, a rack in an aisle or a zone, an aisle
/// in a zone. A zone may not sit inside a bin, because that is not a place,
/// it is a drawing on a wall - and the label printer would print nonsense.
const PARENT_OF: Record<LocationKind, LocationKind[]> = {
  ZONE: [],
  AISLE: ['ZONE'],
  RACK: ['ZONE', 'AISLE'],
  SHELF: ['AISLE', 'RACK'],
  BIN: ['RACK', 'SHELF'],
};

export interface LocationInput {
  warehouseId: string;
  parentId?: string | null;
  kind?: string;
  code?: string;
  nameEn: string;
  nameAr: string;
  isActive?: boolean;
}

/// Zones, aisles, racks, shelves and bins inside one warehouse.
///
/// The tree is what makes "it is in the store" a usable answer: a quantity can
/// be moved from one bin to another without leaving the building, and the
/// shelf label printed on the wall was generated from this table rather than
/// typed twice.
@Injectable()
export class StorageLocationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(
    companyId: string,
    query: { warehouseId?: string; parentId?: string | null } = {},
    scope: WarehouseScope = null,
    warehouseIds?: string[],
  ) {
    const where: Prisma.StorageLocationWhereInput = { companyId, deletedAt: null };
    if (warehouseIds !== undefined || query.warehouseId) {
      where.warehouseId = {
        in: warehouseIds === undefined
          ? [query.warehouseId!]
          : query.warehouseId
            ? warehouseIds.filter((id) => id === query.warehouseId)
            : warehouseIds,
      };
    }
    if (query.parentId === null) where.parentId = null;
    else if (query.parentId) where.parentId = query.parentId;
    if (scope !== null) where.branchId = { in: scope };

    const rows = await this.prisma.storageLocation.findMany({
      where,
      orderBy: [{ kind: 'asc' }, { code: 'asc' }],
      include: { warehouse: { select: { code: true, nameEn: true, nameAr: true } } },
    });

    const counts = await this.stockByLocation(
      companyId,
      rows.map((row) => row.id),
    );
    return {
      items: rows.map((row) => ({
        ...row,
        stock: counts.get(row.id) ?? { items: 0, quantity: '0.0000' },
      })),
      kinds: LOCATION_KINDS,
    };
  }

  /// The whole tree for one warehouse, ready for a picker or a label sheet.
  async tree(
    companyId: string,
    warehouseId: string,
    scope: WarehouseScope = null,
    warehouseIds?: string[],
  ) {
    if (warehouseIds !== undefined && !warehouseIds.includes(warehouseId)) {
      throw new ForbiddenException({ code: 'LOCATION_VIEW_FORBIDDEN', message: 'You cannot view locations in this warehouse' });
    }
    const rows = await this.prisma.storageLocation.findMany({
      where: { companyId, warehouseId, deletedAt: null },
      orderBy: [{ kind: 'asc' }, { code: 'asc' }],
    });
    if (scope !== null && rows.some((row) => !scope.includes(row.branchId))) {
      throw new ForbiddenException({ code: 'LOCATION_OTHER_BRANCH', message: 'This warehouse belongs to another branch' });
    }
    const counts = await this.stockByLocation(
      companyId,
      rows.map((row) => row.id),
    );
    const byParent = new Map<string | null, typeof rows>();
    for (const row of rows) {
      const key = row.parentId ?? null;
      byParent.set(key, [...(byParent.get(key) ?? []), row]);
    }
    const build = (parentId: string | null): unknown[] =>
      (byParent.get(parentId) ?? []).map((row) => ({
        ...row,
        stock: counts.get(row.id) ?? { items: 0, quantity: '0.0000' },
        children: build(row.id),
      }));
    return { warehouseId, items: build(null) };
  }

  async create(
    companyId: string,
    userId: string,
    input: LocationInput,
    scope: WarehouseScope,
    warehouseIds?: string[],
  ) {
    const warehouse = await this.requireWarehouse(companyId, input.warehouseId, scope);
    if (warehouseIds !== undefined && !warehouseIds.includes(warehouse.id)) {
      throw new ForbiddenException({ code: 'LOCATION_MANAGE_FORBIDDEN', message: 'You cannot manage locations in this warehouse' });
    }
    const kind = (input.kind ?? 'BIN').toUpperCase() as LocationKind;
    if (!LOCATION_KINDS.includes(kind)) {
      throw new BadRequestException({ code: 'LOCATION_KIND_UNKNOWN', message: `Unknown location kind ${input.kind}. Use one of ${LOCATION_KINDS.join(', ')}.` });
    }

    let parent: { id: string; kind: string } | null = null;
    if (input.parentId) {
      parent = await this.prisma.storageLocation.findFirst({
        where: { id: input.parentId, companyId, warehouseId: warehouse.id, deletedAt: null },
        select: { id: true, kind: true },
      });
      if (!parent) {
        throw new BadRequestException({ code: 'LOCATION_PARENT_NOT_HERE', message: 'الأب غير موجود في هذا المخزن. / The parent location is not in this warehouse.' });
      }
      if (!PARENT_OF[kind].includes(parent.kind as LocationKind)) {
        throw new BadRequestException({ code: 'LOCATION_KIND_NOT_INSIDE', message: `الموقع من نوع ${kind} لا يمكن أن يوضع داخل ${parent.kind}. / ` +
            `A ${kind} cannot be placed inside a ${parent.kind}.` });
      }
    } else if (PARENT_OF[kind].length > 0) {
      throw new BadRequestException({ code: 'LOCATION_KIND_NEEDS_PARENT', message: `الموقع من نوع ${kind} يجب أن يكون داخل ${PARENT_OF[kind].join(' أو ')}. / ` +
          `A ${kind} must sit inside a ${PARENT_OF[kind].join(' or ')}.` });
    }

    const code = input.code?.trim() || `LOC-${randomUUID()}`;
    const duplicate = await this.prisma.storageLocation.findFirst({
      where: { companyId, warehouseId: warehouse.id, code, deletedAt: null },
      select: { id: true },
    });
    if (duplicate) {
      throw new ConflictException({ code: 'LOCATION_CODE_TAKEN', message: `الكود ${input.code} مستخدم في هذا المخزن. / Code ${input.code} already exists here.`, params: { code: input.code } });
    }

    const created = await this.prisma.storageLocation.create({
      data: {
        companyId,
        branchId: warehouse.branchId,
        warehouseId: warehouse.id,
        parentId: parent?.id ?? null,
        kind,
        // Human-maintained codes are optional. The opaque suffix is generated
        // server-side so users do not need to memorize identifiers.
        code,
        nameEn: input.nameEn.trim(),
        nameAr: input.nameAr.trim(),
        isActive: input.isActive ?? true,
        createdBy: userId,
      },
    });
    await this.audit.record({
      companyId,
      userId,
      action: 'CREATE',
      entity: 'storage_locations',
      entityId: created.id,
      after: { code: created.code, kind: created.kind, warehouseId: warehouse.id },
    });
    return created;
  }

  async update(
    companyId: string,
    userId: string,
    id: string,
    input: Partial<LocationInput>,
    scope: WarehouseScope,
    warehouseIds?: string[],
  ) {
    const existing = await this.prisma.storageLocation.findFirst({
      where: { id, companyId, deletedAt: null },
    });
    if (!existing) throw new NotFoundException({ code: 'STORAGE_LOCATION_NOT_FOUND', message: 'Storage location not found' });
    if (warehouseIds !== undefined && !warehouseIds.includes(existing.warehouseId)) {
      throw new ForbiddenException({ code: 'LOCATION_MANAGE_FORBIDDEN', message: 'You cannot manage locations in this warehouse' });
    }
    if (scope !== null && !scope.includes(existing.branchId)) {
      throw new ForbiddenException({ code: 'LOCATION_OTHER_BRANCH', message: 'This location belongs to another branch' });
    }
    // The type decides where a location may sit and what may be put on it, so
    // it is fixed at creation. It used to be dropped silently: the screen showed
    // the field, the save said "saved", and the location kept its old type - and
    // a type changed together with a parent was validated against the OLD type.
    if (input.kind !== undefined && input.kind !== null && String(input.kind).toUpperCase() !== existing.kind) {
      throw new BadRequestException({
        code: 'LOCATION_KIND_LOCKED',
        message:
          `لا يمكن تغيير نوع الموقع بعد إنشائه (النوع الحالي ${existing.kind}). أنشئ موقعًا جديدًا بالنوع الصحيح وانقل إليه ما تشاء، أو اترك النوع كما هو؛ لم يتغير شيء. / ` +
          `A location's type cannot be changed after it is created (its type is ${existing.kind}). Create a new location with the right type and move the goods there, or keep the current type; nothing changed.`,
      });
    }
    if (input.code && input.code.trim() !== existing.code) {
      const duplicate = await this.prisma.storageLocation.findFirst({
        where: {
          companyId,
          warehouseId: existing.warehouseId,
          code: input.code.trim(),
          deletedAt: null,
          id: { not: id },
        },
        select: { id: true },
      });
      if (duplicate) {
        throw new ConflictException({ code: 'LOCATION_CODE_TAKEN', message: `الكود ${input.code} مستخدم في هذا المخزن. / Code ${input.code} already exists here.`, params: { code: input.code } });
      }
    }
    if (input.parentId !== undefined && input.parentId !== existing.parentId) {
      if (input.parentId === id) {
        throw new BadRequestException({ code: 'LOCATION_OWN_PARENT', message: 'A location cannot contain itself' });
      }
      if (input.parentId) {
        const parent = await this.prisma.storageLocation.findFirst({
          where: {
            id: input.parentId,
            companyId,
            warehouseId: existing.warehouseId,
            deletedAt: null,
          },
          select: { kind: true },
        });
        if (!parent) throw new BadRequestException({ code: 'LOCATION_PARENT_MISSING', message: 'The parent location does not exist here' });
        if (!PARENT_OF[existing.kind as LocationKind].includes(parent.kind as LocationKind)) {
          throw new BadRequestException({ code: 'LOCATION_KIND_NESTING', message: `A ${existing.kind} cannot be placed inside a ${parent.kind}` });
        }
        // A move that made a shelf its own grandparent would orphan the tree.
        let cursor: string | null = input.parentId;
        const seen = new Set<string>([id]);
        while (cursor) {
          if (seen.has(cursor)) {
            throw new BadRequestException({ code: 'LOCATION_MOVE_INTO_SELF', message: 'هذا النقل يجعل الموقع داخل نفسه. / That move would place a location inside itself.' });
          }
          seen.add(cursor);
          const next: { parentId: string | null } | null =
            await this.prisma.storageLocation.findFirst({
              where: { id: cursor, companyId },
              select: { parentId: true },
            });
          cursor = next?.parentId ?? null;
        }
      }
    }

    if (input.isActive === false && existing.isActive) {
      // Switching a shelf off is what removing it is, minus the delete: goods
      // left on it could no longer be put away or moved with the shelf tools,
      // and shelves under it would stay open for new stock beneath a closed one.
      const activeChildren = await this.prisma.storageLocation.count({
        where: { parentId: id, deletedAt: null, isActive: true },
      });
      if (activeChildren > 0) {
        throw new ConflictException({ code: 'LOCATION_DEACTIVATE_HAS_CHILDREN', message: `لا يمكن إيقاف موقع تحته ${activeChildren} موقعًا فرعيًا مفعّلًا؛ أوقفها أولًا. / ` +
            `This location has ${activeChildren} active sub-location(s); deactivate them first.`, params: { count: String(activeChildren) } });
      }
      const heldRows = await this.prisma.$queryRaw<Array<{ quantity: Prisma.Decimal | null }>>(
        Prisma.sql`
          SELECT SUM(CASE WHEN "direction" = 'IN' THEN "quantity" ELSE -"quantity" END) AS "quantity"
            FROM "stock_movements"
           WHERE "companyId" = ${companyId}::uuid
             AND "storageLocationId" = ${id}::uuid
        `,
      );
      const held = heldRows[0]?.quantity ?? null;
      if (held && !new Prisma.Decimal(held).isZero()) {
        throw new ConflictException({ code: 'LOCATION_DEACTIVATE_HAS_STOCK', message: `لا يمكن إيقاف موقع به ${Number(held).toFixed(4)} رصيد؛ انقل الرصيد أولًا. / ` +
            `This location still holds ${Number(held).toFixed(4)}; move the stock first.`, params: { count: String(Number(held).toFixed(4)) } });
      }
    }

    const updated = await this.prisma.storageLocation.update({
      where: { id },
      data: {
        parentId: input.parentId === undefined ? undefined : input.parentId,
        code: input.code?.trim() || undefined,
        nameEn: input.nameEn?.trim(),
        nameAr: input.nameAr?.trim(),
        isActive: input.isActive,
      },
    });
    await this.audit.record({
      companyId,
      userId,
      action: 'UPDATE',
      entity: 'storage_locations',
      entityId: id,
      before: { code: existing.code, parentId: existing.parentId },
      after: { code: updated.code, parentId: updated.parentId },
    });
    return updated;
  }

  /// Removes a location only when nothing is in it and nothing hangs off it.
  ///
  /// Deleting a bin that still holds goods would lose the answer to "where is
  /// it?", so the caller is told what is in the way rather than the row being
  /// hidden and the stock becoming unfindable.
  async remove(
    companyId: string,
    userId: string,
    id: string,
    scope: WarehouseScope,
    warehouseIds?: string[],
  ) {
    const existing = await this.prisma.storageLocation.findFirst({
      where: { id, companyId, deletedAt: null },
    });
    if (!existing) throw new NotFoundException({ code: 'STORAGE_LOCATION_NOT_FOUND', message: 'Storage location not found' });
    if (warehouseIds !== undefined && !warehouseIds.includes(existing.warehouseId)) {
      throw new ForbiddenException({ code: 'LOCATION_MANAGE_FORBIDDEN', message: 'You cannot manage locations in this warehouse' });
    }
    if (scope !== null && !scope.includes(existing.branchId)) {
      throw new ForbiddenException({ code: 'LOCATION_OTHER_BRANCH', message: 'This location belongs to another branch' });
    }
    const children = await this.prisma.storageLocation.count({
      where: { parentId: id, deletedAt: null },
    });
    if (children > 0) {
      throw new ConflictException({ code: 'LOCATION_HAS_CHILDREN', message: `لا يمكن حذف موقع يحتوي على ${children} موقعًا فرعيًا. / ` +
          `This location holds ${children} sub-location(s); move them first.` });
    }
    const inRows = await this.prisma.$queryRaw<Array<{ quantity: Prisma.Decimal | null }>>(
      Prisma.sql`
        SELECT SUM(CASE WHEN "direction" = 'IN' THEN "quantity" ELSE -"quantity" END) AS "quantity"
          FROM "stock_movements"
         WHERE "companyId" = ${companyId}::uuid
           AND "storageLocationId" = ${id}::uuid
      `,
    );
    const balance = inRows[0]?.quantity ?? null;
    // Any balance at all, even a negative one: deleting a shelf that carries a
    // leftover would hide it from every list with no way back to correct it.
    if (balance && !new Prisma.Decimal(balance).isZero()) {
      throw new ConflictException({ code: 'LOCATION_HAS_STOCK', message: `لا يمكن حذف موقع به ${Number(balance).toFixed(4)} رصيد. / ` +
          `This location still holds ${Number(balance).toFixed(4)}; move the stock first.` });
    }
    await this.prisma.storageLocation.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false },
    });
    await this.audit.record({
      companyId,
      userId,
      action: 'DELETE',
      entity: 'storage_locations',
      entityId: id,
      before: { code: existing.code },
    });
    return { id, deleted: true };
  }

  /// Moves stock between two shelves of the same warehouse.
  ///
  /// Nothing is bought or sold, so the branch's quantity and value do not
  /// change; only the answer to "which shelf?" does. The pair of movements
  /// keeps the stock card honest and makes the move visible in the lot's
  /// history, which is the whole point of recording a shelf at all.
  /// A shelf move is a stock movement, and a warehouse under an open count is
  /// frozen for the counted item: moving its goods between shelves now would
  /// land the posted difference on top of a shelf book that changed under the
  /// counter's feet. The warehouse total would stay right and the shelf
  /// distribution would be quietly wrong.
  private async assertNotFrozenByCount(
    tx: Prisma.TransactionClient,
    companyId: string,
    warehouseId: string,
    branchId: string,
    itemId: string,
  ) {
    const sessions = (tx as unknown as { stockTakeSession?: Prisma.TransactionClient['stockTakeSession'] }).stockTakeSession;
    if (!sessions) return;
    // Share the count-opening lock, as the ledger does: a count that opened
    // while this move queued is seen here, not missed between snapshot and commit.
    await (tx as { $executeRaw: Prisma.TransactionClient['$executeRaw'] }).$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${`stocktake-open:${warehouseId}`}, 0))`;
    const counting = (await sessions.findFirst({
      where: {
        companyId,
        status: { in: ['COUNTING', 'REVIEW', 'APPROVED'] },
        OR: [{ warehouseId }, { warehouseId: null, branchId }],
        AND: [{ OR: [{ scope: 'FULL' }, { lines: { some: { itemId } } }] }],
      },
      select: { code: true },
    } as never)) as { code: string } | null;
    if (counting) {
      throw new BadRequestException({
        code: 'STOCK_FROZEN_BY_COUNT',
        message: `الصنف قيد الجرد ${counting.code}، فلا يمكن نقله بين المواقع الآن وإلا تُرحَّل فروق الجرد فوق أرصدة تغيّرت. رحِّل الجرد أو ألغه ثم أعد النقل. لم يتغير شيء. / ` +
          `This item is being counted in stock count ${counting.code}, so it cannot move between locations now, or the count's differences would post on top of changed shelf balances. Post or cancel the count, then move it again. Nothing changed.`,
        params: { code: counting.code },
      });
    }
  }

  async move(
    companyId: string,
    userId: string,
    input: {
      fromLocationId: string;
      toLocationId: string;
      itemId: string;
      batchId?: string | null;
      quantity: string | number;
      reason?: string | null;
    },
    scope: WarehouseScope,
    warehouseIds?: string[],
    transferWarehouseIds?: string[],
  ) {
    if (input.fromLocationId === input.toLocationId) {
      throw new BadRequestException({ code: 'LOCATION_SAME_SOURCE_DEST', message: 'الموقعان متطابقان. / The source and destination locations are the same.' });
    }
    const quantity = new Prisma.Decimal(input.quantity);
    if (quantity.lessThanOrEqualTo(0)) {
      throw new BadRequestException({ code: 'QUANTITY_NOT_POSITIVE', message: 'Quantity must be positive' });
    }

    const [from, to] = await Promise.all([
      this.prisma.storageLocation.findFirst({
        where: { id: input.fromLocationId, companyId, deletedAt: null },
      }),
      this.prisma.storageLocation.findFirst({
        where: { id: input.toLocationId, companyId, deletedAt: null },
      }),
    ]);
    if (!from || !to) throw new NotFoundException({ code: 'STORAGE_LOCATION_NOT_FOUND', message: 'Storage location not found' });
    if (from.warehouseId !== to.warehouseId) {
      throw new BadRequestException({ code: 'LOCATION_DIFFERENT_WAREHOUSES', message: 'الموقعان في مخزنين مختلفين؛ استخدم تحويل الدفعات. / ' +
          'The two locations are in different warehouses; use a lot transfer.' });
    }
    if (!from.isActive || !to.isActive) {
      throw new BadRequestException({ code: 'LOCATION_BOTH_ACTIVE', message: 'Both locations must be active' });
    }
    {
      const below = await this.prisma.storageLocation.count({ where: { companyId, parentId: to.id, deletedAt: null } });
      if (below > 0) {
        throw new BadRequestException({ code: 'STOCK_DOC_LOCATION_NOT_LEAF', message: 'الموقع المختار يحتوي مواقع أصغر منه، ولا تُوضع البضاعة إلا في الموقع الأدنى. اختر أحد المواقع التي بداخله وبياناتك محفوظة. / The chosen location has smaller locations inside it, and goods can only be put on the lowest level. Choose one of the locations inside it. Your data is kept.' });
      }
    }
    if (scope !== null && !scope.includes(from.branchId)) {
      throw new ForbiddenException({ code: 'LOCATION_OTHER_BRANCH', message: 'This location belongs to another branch' });
    }
    if (warehouseIds !== undefined && !warehouseIds.includes(from.warehouseId)) {
      throw new ForbiddenException({ code: 'LOCATION_MOVE_FORBIDDEN', message: 'You cannot move stock in this warehouse' });
    }
    if (transferWarehouseIds !== undefined && !transferWarehouseIds.includes(from.warehouseId)) {
      throw new ForbiddenException({ code: 'LOCATION_TRANSFER_GRANT', message: 'You do not have the transfer grant for this warehouse' });
    }

    const item = await this.prisma.item.findFirst({
      where: { id: input.itemId, companyId, deletedAt: null },
      select: { id: true, code: true, unit: true },
    });
    if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND', message: 'Item not found' });

    const result = await this.prisma.$transaction(async (tx) => {
      // The availability check runs under the same per-item lock as issues,
      // write-offs and assignments, so two moves cannot both pass it.
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${from.warehouseId}:${item.id}`}, 0))`,
      );
      await this.assertNotFrozenByCount(tx, companyId, from.warehouseId, from.branchId, item.id);
      // Without a lot named, only the shelf's lot-less balance can move: the
      // movements written carry no lot, so counting lot stock here would push
      // the lot-less bucket negative while the lot still shows on the shelf.
      const availableRows = await tx.$queryRaw<Array<{ quantity: Prisma.Decimal | null; shelfTotal: Prisma.Decimal | null }>>(
        Prisma.sql`
          SELECT SUM(CASE WHEN "direction" = 'IN' THEN "quantity" ELSE -"quantity" END)
                   FILTER (WHERE ${input.batchId ? Prisma.sql`"batchId" = ${input.batchId}::uuid` : Prisma.sql`"batchId" IS NULL`}) AS "quantity",
                 SUM(CASE WHEN "direction" = 'IN' THEN "quantity" ELSE -"quantity" END) AS "shelfTotal"
            FROM "stock_movements"
           WHERE "companyId" = ${companyId}::uuid
             AND "storageLocationId" = ${input.fromLocationId}::uuid
             AND "itemId" = ${input.itemId}::uuid
        `,
      );
      const available = new Prisma.Decimal(availableRows[0]?.quantity ?? 0);
      if (!input.batchId && available.lessThan(quantity) && new Prisma.Decimal(availableRows[0]?.shelfTotal ?? 0).greaterThanOrEqualTo(quantity)) {
        throw new BadRequestException({ code: 'LOCATION_MOVE_LOT_REQUIRED', message: `الكمية على هذا الموقع مسجّلة على دفعات؛ اختر الدفعة المراد نقلها. / ` +
            `The stock on this location sits in lots; choose the lot to move.`, params: { code: from.code } });
      }
      if (available.lessThan(quantity)) {
        throw new BadRequestException({ code: 'LOCATION_SHORT', message: `الموقع يحوي ${available.toFixed(MONEY_SCALE)} فقط. / ` +
            `That location holds ${available.toFixed(MONEY_SCALE)}, not ${quantity.toFixed(MONEY_SCALE)}.` });
      }
      // The value travels with the goods at the shelf's average, so a move
      // never invents profit and never loses cost.
      const balance = await tx.$queryRaw<Array<{ quantity: Prisma.Decimal; value: Prisma.Decimal }>>(
        Prisma.sql`
          SELECT "quantity", "value" FROM "stock_balances"
           WHERE "companyId" = ${companyId}::uuid
             AND "branchId" = ${from.branchId}::uuid
             AND "itemId" = ${input.itemId}::uuid
           FOR UPDATE
        `,
      );
      const onHand = balance[0]?.quantity ?? new Prisma.Decimal(0);
      const onHandValue = balance[0]?.value ?? new Prisma.Decimal(0);
      const unitCost = onHand.isZero()
        ? new Prisma.Decimal(0)
        : onHandValue.div(onHand).toDecimalPlaces(MONEY_SCALE);
      const totalCost = unitCost.mul(quantity).toDecimalPlaces(MONEY_SCALE);
      const value = totalCost;
      const today = companyTodayDate();

      for (const [location, direction] of [
        [from, StockDirection.OUT],
        [to, StockDirection.IN],
      ] as const) {
        await tx.stockMovement.create({
          data: {
            companyId,
            branchId: from.branchId,
            warehouseId: from.warehouseId,
            itemId: item.id,
            batchId: input.batchId ?? null,
            storageLocationId: location.id,
            movementDate: today,
            direction,
            quantity,
            unitCost,
            totalCost,
            referenceType: direction === StockDirection.OUT ? 'LOCATION_MOVE_OUT' : 'LOCATION_MOVE_IN',
            referenceId: location.id,
            referenceNumber: null,
            notes: input.reason ?? null,
            createdBy: userId,
          },
        });
      }

      // The lot keeps its quantity. Its row names the shelf holding most of
      // it; a partial move must not relabel the whole lot.
      if (input.batchId) await refreshLotPrimaryLocation(tx, companyId, input.batchId, userId);

      await this.audit.record({
        companyId,
        userId,
        action: 'MOVE_LOCATION',
        entity: 'storage_locations',
        entityId: from.id,
        after: {
          to: to.id,
          item: item.code,
          batchId: input.batchId ?? null,
          quantity: quantity.toFixed(MONEY_SCALE),
          value: value.toFixed(MONEY_SCALE),
          reason: input.reason ?? null,
        },
      });
      return { quantity: quantity.toFixed(MONEY_SCALE), value: value.toFixed(MONEY_SCALE) };
    });

    return { ...result, from: from.id, to: to.id, totalCost: result.value };
  }

  /// Where one item sits, warehouse by warehouse, and how much is in each place.
  ///
  /// Read straight from the movement ledger, so it agrees with what
  /// `stockByLocation` and the stock card show. Quantity only: no cost leaves
  /// this method. Movements that name no location are reported as `unlocated`,
  /// not hidden and not assigned to a guessed default.
  async itemLocations(
    companyId: string,
    itemId: string,
    query: { warehouseId?: string } = {},
    scope: WarehouseScope = null,
    warehouseIds?: string[],
    /// Whether this user may assign or move stock in a warehouse: the same
    /// answer the assign and move endpoints give (permission plus the
    /// per-warehouse view and transfer grants). Advice for the screen only;
    /// the endpoints still enforce it.
    canAllocate: (warehouseId: string) => boolean = () => true,
  ) {
    const item = await this.prisma.item.findFirst({
      where: { id: itemId, companyId, deletedAt: null },
      select: { id: true, code: true, unit: true },
    });
    if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND', message: 'Item not found' });

    const rows = await this.prisma.$queryRaw<
      Array<{
        warehouseId: string;
        storageLocationId: string | null;
        batchId: string | null;
        quantity: Prisma.Decimal;
      }>
    >(Prisma.sql`
      SELECT "warehouseId", "storageLocationId", "batchId",
             SUM(CASE WHEN "direction" = 'IN' THEN "quantity" ELSE -"quantity" END) AS "quantity"
        FROM "stock_movements"
       WHERE "companyId" = ${companyId}::uuid
         AND "itemId" = ${itemId}::uuid
         AND "warehouseId" IS NOT NULL
         ${query.warehouseId ? Prisma.sql`AND "warehouseId" = ${query.warehouseId}::uuid` : Prisma.empty}
       GROUP BY "warehouseId", "storageLocationId", "batchId"
      HAVING SUM(CASE WHEN "direction" = 'IN' THEN "quantity" ELSE -"quantity" END) <> 0
    `);

    const warehouseWhere: Prisma.WarehouseWhereInput = {
      companyId,
      deletedAt: null,
      id: { in: [...new Set(rows.map((r) => r.warehouseId))] },
    };
    if (scope !== null) warehouseWhere.branchId = { in: scope };
    const warehouses = await this.prisma.warehouse.findMany({
      where: warehouseWhere,
      select: { id: true, code: true, nameEn: true, nameAr: true },
    });
    const visible = new Map(
      warehouses
        .filter((w) => warehouseIds === undefined || warehouseIds.includes(w.id))
        .map((w) => [w.id, w]),
    );

    const locIds = [...new Set(rows.map((r) => r.storageLocationId).filter((x): x is string => !!x))];
    const batchIds = [...new Set(rows.map((r) => r.batchId).filter((x): x is string => !!x))];
    const [locs, batches] = await Promise.all([
      locIds.length
        ? this.prisma.storageLocation.findMany({
            where: { id: { in: locIds }, companyId },
            select: { id: true, code: true, kind: true, nameEn: true, nameAr: true, parentId: true },
          })
        : [],
      batchIds.length
        ? this.prisma.itemBatch.findMany({
            where: { id: { in: batchIds }, companyId },
            select: { id: true, batchNumber: true, expiryDate: true },
          })
        : [],
    ]);
    const locById = new Map(locs.map((l) => [l.id, l]));
    const batchById = new Map(batches.map((b) => [b.id, b]));

    const out = [...visible.values()].map((warehouse) => {
      const mine = rows.filter((r) => r.warehouseId === warehouse.id);
      const perLocation = new Map<string, Array<(typeof mine)[number]>>();
      let unlocated = new Prisma.Decimal(0);
      const unlocatedLots: Array<{ batchId: string | null; batchNumber: string | null; quantity: string }> = [];
      for (const row of mine) {
        const q = new Prisma.Decimal(row.quantity);
        if (!row.storageLocationId) {
          unlocated = unlocated.plus(q);
          unlocatedLots.push({
            batchId: row.batchId,
            batchNumber: row.batchId ? (batchById.get(row.batchId)?.batchNumber ?? null) : null,
            quantity: q.toFixed(MONEY_SCALE),
          });
        } else {
          perLocation.set(row.storageLocationId, [...(perLocation.get(row.storageLocationId) ?? []), row]);
        }
      }
      const locations = [...perLocation.entries()].map(([id, group]) => {
        const loc = locById.get(id);
        const total = group.reduce((acc, r) => acc.plus(r.quantity), new Prisma.Decimal(0));
        return {
          locationId: id,
          code: loc?.code ?? null,
          kind: loc?.kind ?? null,
          nameEn: loc?.nameEn ?? null,
          nameAr: loc?.nameAr ?? null,
          quantity: total.toFixed(MONEY_SCALE),
          lots: group.map((r) => ({
            batchId: r.batchId,
            batchNumber: r.batchId ? (batchById.get(r.batchId)?.batchNumber ?? null) : null,
            quantity: new Prisma.Decimal(r.quantity).toFixed(MONEY_SCALE),
          })),
        };
      });
      const located = locations.reduce((acc, l) => acc.plus(l.quantity), new Prisma.Decimal(0));
      return {
        warehouseId: warehouse.id,
        warehouseCode: warehouse.code,
        warehouseNameEn: warehouse.nameEn,
        warehouseNameAr: warehouse.nameAr,
        canAllocate: canAllocate(warehouse.id),
        total: located.plus(unlocated).toFixed(MONEY_SCALE),
        locations,
        unlocated: { quantity: unlocated.toFixed(MONEY_SCALE), lots: unlocatedLots },
      };
    });
    return { itemId: item.id, itemCode: item.code, unit: item.unit, warehouses: out };
  }

  /// Gives goods that already sit in a warehouse, with no shelf recorded, a shelf.
  ///
  /// This is a relabel, not a receipt. It writes one OUT with no location and
  /// one IN at the shelf, same quantity and same cost, so the item's quantity
  /// and value do not move by a single unit and no balance, receipt, journal
  /// entry or document number is created.
  async assignUnlocated(
    companyId: string,
    userId: string,
    input: {
      warehouseId: string;
      toLocationId: string;
      itemId: string;
      batchId?: string | null;
      quantity: string | number;
      reason?: string | null;
    },
    scope: WarehouseScope,
    warehouseIds?: string[],
    transferWarehouseIds?: string[],
  ) {
    const quantity = new Prisma.Decimal(input.quantity);
    if (quantity.lessThanOrEqualTo(0)) throw new BadRequestException({ code: 'QUANTITY_NOT_POSITIVE', message: 'Quantity must be positive' });
    const to = await this.prisma.storageLocation.findFirst({
      where: { id: input.toLocationId, companyId, deletedAt: null },
    });
    if (!to) throw new NotFoundException({ code: 'STORAGE_LOCATION_NOT_FOUND', message: 'Storage location not found' });
    if (to.warehouseId !== input.warehouseId) {
      throw new BadRequestException({ code: 'LOCATION_NOT_IN_WAREHOUSE', message: 'الموقع ليس في هذا المخزن. / The location is not in that warehouse.' });
    }
    if (!to.isActive) throw new BadRequestException({ code: 'LOCATION_MUST_BE_ACTIVE', message: 'The location must be active' });
    {
      const below = await this.prisma.storageLocation.count({ where: { companyId, parentId: to.id, deletedAt: null } });
      if (below > 0) {
        throw new BadRequestException({ code: 'STOCK_DOC_LOCATION_NOT_LEAF', message: 'الموقع المختار يحتوي مواقع أصغر منه، ولا تُوضع البضاعة إلا في الموقع الأدنى. اختر أحد المواقع التي بداخله وبياناتك محفوظة. / The chosen location has smaller locations inside it, and goods can only be put on the lowest level. Choose one of the locations inside it. Your data is kept.' });
      }
    }
    if (scope !== null && !scope.includes(to.branchId)) {
      throw new ForbiddenException({ code: 'LOCATION_OTHER_BRANCH', message: 'This location belongs to another branch' });
    }
    if (warehouseIds !== undefined && !warehouseIds.includes(to.warehouseId)) {
      throw new ForbiddenException({ code: 'LOCATION_MOVE_FORBIDDEN', message: 'You cannot move stock in this warehouse' });
    }
    if (transferWarehouseIds !== undefined && !transferWarehouseIds.includes(to.warehouseId)) {
      throw new ForbiddenException({ code: 'LOCATION_TRANSFER_GRANT', message: 'You do not have the transfer grant for this warehouse' });
    }
    const item = await this.prisma.item.findFirst({
      where: { id: input.itemId, companyId, deletedAt: null },
      select: { id: true, code: true },
    });
    if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND', message: 'Item not found' });
    const batchId = input.batchId ?? null;
    if (batchId) {
      const batch = await this.prisma.itemBatch.findFirst({
        where: { id: batchId, companyId, itemId: item.id, warehouseId: to.warehouseId },
        select: { id: true },
      });
      if (!batch) throw new BadRequestException({ code: 'LOCATION_LOT_NOT_HERE', message: 'That lot is not in this warehouse for this item' });
    }

    return this.prisma.$transaction(async (tx) => {
      // Two assignments of the same goods queue here instead of both reading
      // the same unlocated quantity.
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${to.warehouseId}:${item.id}`}, 0))`,
      );
      await this.assertNotFrozenByCount(tx, companyId, to.warehouseId, to.branchId, item.id);
      const rows = await tx.$queryRaw<Array<{ quantity: Prisma.Decimal | null }>>(Prisma.sql`
        SELECT SUM(CASE WHEN "direction" = 'IN' THEN "quantity" ELSE -"quantity" END) AS "quantity"
          FROM "stock_movements"
         WHERE "companyId" = ${companyId}::uuid
           AND "warehouseId" = ${to.warehouseId}::uuid
           AND "itemId" = ${item.id}::uuid
           AND "storageLocationId" IS NULL
           ${batchId ? Prisma.sql`AND "batchId" = ${batchId}::uuid` : Prisma.sql`AND "batchId" IS NULL`}
      `);
      const unlocated = new Prisma.Decimal(rows[0]?.quantity ?? 0);
      if (unlocated.lessThan(quantity)) {
        throw new BadRequestException({ code: 'LOCATION_UNLOCATED_SHORT', message: `الكمية بدون موقع ${unlocated.toFixed(MONEY_SCALE)} فقط. / ` +
            `Only ${unlocated.toFixed(MONEY_SCALE)} has no location, not ${quantity.toFixed(MONEY_SCALE)}.` });
      }
      const bal = await tx.$queryRaw<Array<{ quantity: Prisma.Decimal; value: Prisma.Decimal }>>(
        Prisma.sql`
          SELECT "quantity", "value" FROM "warehouse_stock_balances"
           WHERE "companyId" = ${companyId}::uuid
             AND "warehouseId" = ${to.warehouseId}::uuid
             AND "itemId" = ${item.id}::uuid
           FOR UPDATE
        `,
      );
      const onHand = bal[0]?.quantity ?? new Prisma.Decimal(0);
      const unitCost = onHand.isZero()
        ? new Prisma.Decimal(0)
        : new Prisma.Decimal(bal[0]!.value).div(onHand).toDecimalPlaces(MONEY_SCALE);
      const totalCost = unitCost.mul(quantity).toDecimalPlaces(MONEY_SCALE);
      const today = companyTodayDate();
      for (const direction of [StockDirection.OUT, StockDirection.IN]) {
        await tx.stockMovement.create({
          data: {
            companyId,
            branchId: to.branchId,
            warehouseId: to.warehouseId,
            itemId: item.id,
            batchId,
            storageLocationId: direction === StockDirection.OUT ? null : to.id,
            movementDate: today,
            direction,
            quantity,
            unitCost,
            totalCost,
            referenceType: direction === StockDirection.OUT ? 'LOCATION_ASSIGN_OUT' : 'LOCATION_ASSIGN_IN',
            referenceId: to.id,
            referenceNumber: null,
            notes: input.reason ?? null,
            createdBy: userId,
          },
        });
      }
      if (batchId) await refreshLotPrimaryLocation(tx, companyId, batchId, userId);
      await this.audit.record({
        companyId,
        userId,
        action: 'ASSIGN_LOCATION',
        entity: 'storage_locations',
        entityId: to.id,
        after: {
          item: item.code,
          batchId,
          quantity: quantity.toFixed(MONEY_SCALE),
          reason: input.reason ?? null,
        },
      });
      return {
        itemId: item.id,
        warehouseId: to.warehouseId,
        locationId: to.id,
        batchId,
        quantity: quantity.toFixed(MONEY_SCALE),
        remainingUnlocated: unlocated.minus(quantity).toFixed(MONEY_SCALE),
      };
    });
  }

  /// Repairs a legacy pair: a shelf that still shows goods that already left
  /// (older sales wrote the OUT with no location) and an "unlocated" figure
  /// that went negative by the same amount.
  ///
  /// Direction matters: the unlocated bucket goes UP (an IN with no location)
  /// and the overstated shelf goes DOWN (an OUT at that shelf). Quantity and
  /// value in the warehouse and branch books do not change, no journal entry
  /// or document is created. A person must name the shelf and the reason; the
  /// server only checks the books really are in that state.
  /// Lots against the warehouse balance, per lot-tracked item. Lots holding MORE than the warehouse
  /// balance mean a writer moved a lot without the ledger (error); the warehouse holding more than its
  /// lots is stock not assigned to any lot (reported separately, normal for goods received without a lot).
  async lotsVersusBalance(companyId: string, scope: WarehouseScope, warehouseIds?: string[], warehouseId?: string) {
    const rows = await this.prisma.$queryRaw<Array<{ warehouseId: string; itemId: string; code: string; lots: Prisma.Decimal; balance: Prisma.Decimal }>>(Prisma.sql`
      SELECT b."warehouseId", b."itemId", i."code",
             SUM(b."remainingQuantity") AS lots,
             COALESCE((SELECT w."quantity" FROM "warehouse_stock_balances" w
                        WHERE w."companyId" = b."companyId" AND w."warehouseId" = b."warehouseId" AND w."itemId" = b."itemId"), 0) AS balance
        FROM "item_batches" b
        JOIN "items" i ON i."id" = b."itemId"
       WHERE b."companyId" = ${companyId}::uuid
         ${warehouseId ? Prisma.sql`AND b."warehouseId" = ${warehouseId}::uuid` : Prisma.empty}
       GROUP BY b."warehouseId", b."itemId", i."code", b."companyId"
    `);
    const visible = rows.filter((row) => warehouseIds === undefined || warehouseIds.includes(row.warehouseId));
    void scope;
    const items = visible.map((row) => {
      const lots = new Prisma.Decimal(row.lots);
      const balance = new Prisma.Decimal(row.balance);
      const difference = balance.minus(lots);
      return {
        warehouseId: row.warehouseId,
        itemId: row.itemId,
        itemCode: row.code,
        lotsQuantity: lots.toFixed(4),
        warehouseQuantity: balance.toFixed(4),
        difference: difference.toFixed(4),
        status: difference.isZero() ? 'OK' : difference.isNegative() ? 'LOTS_EXCEED_BALANCE' : 'UNLOTTED_STOCK',
      };
    });
    return { items: items.filter((row) => row.status !== 'OK'), checked: items.length };
  }

  async reconcileUnlocated(
    companyId: string,
    userId: string,
    input: {
      warehouseId: string;
      fromLocationId: string;
      itemId: string;
      batchId?: string | null;
      quantity: string | number;
      reason: string;
    },
    scope: WarehouseScope,
    warehouseIds?: string[],
    transferWarehouseIds?: string[],
  ) {
    const quantity = new Prisma.Decimal(input.quantity);
    if (quantity.lessThanOrEqualTo(0)) throw new BadRequestException({ code: 'QUANTITY_NOT_POSITIVE', message: 'Quantity must be positive' });
    if ((input.reason ?? '').trim().length < 3) {
      throw new BadRequestException({ code: 'LOCATION_CORRECTION_REASON', message: 'اكتب سبب التصحيح (3 أحرف على الأقل). / Write the reason for this correction (at least 3 characters).' });
    }
    const from = await this.prisma.storageLocation.findFirst({
      where: { id: input.fromLocationId, companyId, deletedAt: null },
    });
    if (!from || from.warehouseId !== input.warehouseId) {
      throw new BadRequestException({ code: 'LOCATION_NOT_IN_WAREHOUSE', message: 'The shelf is not in that warehouse. / الموقع ليس في هذا المخزن.' });
    }
    if (scope !== null && !scope.includes(from.branchId)) {
      throw new ForbiddenException({ code: 'LOCATION_OTHER_BRANCH', message: 'This location belongs to another branch' });
    }
    if (warehouseIds !== undefined && !warehouseIds.includes(from.warehouseId)) {
      throw new ForbiddenException({ code: 'LOCATION_MOVE_FORBIDDEN', message: 'You cannot move stock in this warehouse' });
    }
    if (transferWarehouseIds !== undefined && !transferWarehouseIds.includes(from.warehouseId)) {
      throw new ForbiddenException({ code: 'LOCATION_TRANSFER_GRANT', message: 'You do not have the transfer grant for this warehouse' });
    }
    const item = await this.prisma.item.findFirst({
      where: { id: input.itemId, companyId, deletedAt: null },
      select: { id: true, code: true },
    });
    if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND', message: 'Item not found' });
    const batchId = input.batchId ?? null;

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${from.warehouseId}:${item.id}`}, 0))`,
      );
      await this.assertNotFrozenByCount(tx, companyId, from.warehouseId, from.branchId, item.id);
      const sum = async (located: boolean) => {
        const rows = await tx.$queryRaw<Array<{ quantity: Prisma.Decimal | null }>>(Prisma.sql`
          SELECT SUM(CASE WHEN "direction" = 'IN' THEN "quantity" ELSE -"quantity" END) AS "quantity"
            FROM "stock_movements"
           WHERE "companyId" = ${companyId}::uuid AND "warehouseId" = ${from.warehouseId}::uuid
             AND "itemId" = ${item.id}::uuid
             AND ${located ? Prisma.sql`"storageLocationId" = ${from.id}::uuid` : Prisma.sql`"storageLocationId" IS NULL`}
             ${batchId ? Prisma.sql`AND "batchId" = ${batchId}::uuid` : Prisma.sql`AND "batchId" IS NULL`}
        `);
        return new Prisma.Decimal(rows[0]?.quantity ?? 0);
      };
      const shelf = await sum(true);
      const bucket = await sum(false);
      const deficit = bucket.isNegative() ? bucket.negated() : new Prisma.Decimal(0);
      if (deficit.isZero()) {
        throw new BadRequestException({ code: 'LOCATION_NO_DEFICIT', message: 'لا يوجد عجز في الكمية بدون موقع لهذا الصنف، فلا حاجة للتصحيح. / ' +
            'The unlocated quantity is not negative for this item, so there is nothing to correct.' });
      }
      if (quantity.greaterThan(deficit) || quantity.greaterThan(shelf)) {
        throw new BadRequestException({ code: 'LOCATION_CORRECTION_MAX', message: `أقصى كمية للتصحيح ${Prisma.Decimal.min(deficit, shelf).toFixed(MONEY_SCALE)} ` +
            `(العجز ${deficit.toFixed(MONEY_SCALE)}، رصيد الموقع ${shelf.toFixed(MONEY_SCALE)}). / ` +
            `At most ${Prisma.Decimal.min(deficit, shelf).toFixed(MONEY_SCALE)} can be corrected ` +
            `(unlocated deficit ${deficit.toFixed(MONEY_SCALE)}, shelf holds ${shelf.toFixed(MONEY_SCALE)}). Lower the quantity or pick the shelf the goods really left.` });
      }
      const bal = await tx.$queryRaw<Array<{ quantity: Prisma.Decimal; value: Prisma.Decimal }>>(Prisma.sql`
        SELECT "quantity", "value" FROM "warehouse_stock_balances"
         WHERE "companyId" = ${companyId}::uuid AND "warehouseId" = ${from.warehouseId}::uuid
           AND "itemId" = ${item.id}::uuid FOR UPDATE
      `);
      const onHand = bal[0]?.quantity ?? new Prisma.Decimal(0);
      const unitCost = onHand.isZero()
        ? new Prisma.Decimal(0)
        : new Prisma.Decimal(bal[0]!.value).div(onHand).toDecimalPlaces(MONEY_SCALE);
      const totalCost = unitCost.mul(quantity).toDecimalPlaces(MONEY_SCALE);
      for (const direction of [StockDirection.IN, StockDirection.OUT]) {
        await tx.stockMovement.create({
          data: {
            companyId, branchId: from.branchId, warehouseId: from.warehouseId, itemId: item.id, batchId,
            storageLocationId: direction === StockDirection.IN ? null : from.id,
            movementDate: companyTodayDate(), direction, quantity, unitCost, totalCost,
            referenceType: direction === StockDirection.IN ? 'LOCATION_RECONCILE_IN' : 'LOCATION_RECONCILE_OUT',
            referenceId: from.id, referenceNumber: null, notes: input.reason.trim(), createdBy: userId,
          },
        });
      }
      if (batchId) await refreshLotPrimaryLocation(tx, companyId, batchId, userId);
      await this.audit.record({
        companyId, userId, action: 'RECONCILE_LOCATION', entity: 'storage_locations', entityId: from.id,
        after: { item: item.code, batchId, quantity: quantity.toFixed(MONEY_SCALE), reason: input.reason.trim() },
      });
      return {
        itemId: item.id, warehouseId: from.warehouseId, locationId: from.id, batchId,
        quantity: quantity.toFixed(MONEY_SCALE),
        remainingUnlocatedDeficit: deficit.minus(quantity).toFixed(MONEY_SCALE),
        shelfAfter: shelf.minus(quantity).toFixed(MONEY_SCALE),
      };
    });
  }

  /// How much of what sits in each of these locations today.
  private async stockByLocation(companyId: string, ids: string[]) {
    const result = new Map<string, { items: number; quantity: string }>();
    if (ids.length === 0) return result;
    const rows = await this.prisma.$queryRaw<
      Array<{ storageLocationId: string; items: bigint; quantity: Prisma.Decimal }>
    >(Prisma.sql`
      SELECT "storageLocationId",
             COUNT(DISTINCT "itemId") AS "items",
             SUM(CASE WHEN "direction" = 'IN' THEN "quantity" ELSE -"quantity" END) AS "quantity"
        FROM "stock_movements"
       WHERE "companyId" = ${companyId}::uuid
         AND "storageLocationId" = ANY(${ids}::uuid[])
       GROUP BY "storageLocationId"
    `);
    for (const row of rows) {
      result.set(row.storageLocationId, {
        items: Number(row.items),
        quantity: new Prisma.Decimal(row.quantity ?? 0).toFixed(MONEY_SCALE),
      });
    }
    return result;
  }

  private async requireWarehouse(companyId: string, warehouseId: string, scope: WarehouseScope) {
    const warehouse = await this.prisma.warehouse.findFirst({
      where: { id: warehouseId, companyId, deletedAt: null },
      select: { id: true, branchId: true, code: true },
    });
    if (!warehouse) throw new NotFoundException({ code: 'WAREHOUSE_NOT_FOUND', message: 'Warehouse not found' });
    if (scope !== null && !scope.includes(warehouse.branchId)) {
      throw new ForbiddenException({ code: 'LOCATION_OTHER_BRANCH', message: 'This warehouse belongs to another branch' });
    }
    return warehouse;
  }
}
