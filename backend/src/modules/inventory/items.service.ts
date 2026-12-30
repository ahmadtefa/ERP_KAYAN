import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InvoiceStatus, Prisma, StockDirection } from '@prisma/client';
import { CATALOGUE_ACTIVITIES, CatalogueActivity, ITEM_CATALOGUES } from './item-catalogues';
import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { movementUnitSnapshot } from '../../common/units/unit-math';
import { parseUnitRows, planUnitChanges, ParsedUnitRow } from './unit-input';
import { StockLedgerService } from '../../common/warehouse/stock-ledger.service';
import { WarehouseService } from '../../common/warehouse/warehouse.service';
import { grantsOf, may, WarehouseAccessUser } from '../../common/warehouse/warehouse-access';
import { AccountMapService } from '../accounting/account-map.service';
import { PostingService } from '../accounting/posting.service';
import { toLatinDigits } from '../import/tabular';
import { isValidEan13, randomInternalBarcode } from './barcode';
import {
  assertBaseUnitMayChange as assertBaseUnitHistoryMayChange,
  assertStockTrackingMayChange,
} from './base-unit-history';
import { companyToday } from '../../common/time/company-today';

const MONEY_SCALE = 4;
const RATE_SCALE = 4;

/// The exact code first, then the same digits with leading zeros added or removed.
export function barcodeCandidates(code: string): string[] {
  const list = [code];
  if (/^\d+$/.test(code)) {
    const stripped = code.replace(/^0+/, '') || '0';
    for (const value of [stripped, ...[8, 12, 13, 14].map((n) => stripped.padStart(n, '0'))]) {
      if (value !== code && !list.includes(value)) list.push(value);
    }
  }
  return list;
}

@Injectable()
export class ItemsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly accounts: AccountMapService,
    private readonly posting: PostingService,
    private readonly warehouses: WarehouseService,
    private readonly ledger: StockLedgerService,
  ) {}

  async findAll(
    companyId: string,
    query: { q?: string; includeInactive?: boolean; page?: number; pageSize?: number; sort?: string; dir?: string },
    /// False for a caller without `inventory.cost.read`: the cost column is
    /// left out of the answer rather than blanked out on screen, so a
    /// hand-written request cannot read what a list was not allowed to show.
    mayReadCost = true,
  ) {
    const page = Math.max(query.page ?? 1, 1);
    const pageSize = Math.min(Math.max(query.pageSize ?? 50, 1), 200);

    const where: Prisma.ItemWhereInput = { companyId, deletedAt: null };
    if (!query.includeInactive) where.isActive = true;
    if (query.q?.trim()) {
      const q = query.q.trim();
      where.OR = [
        { code: { contains: q, mode: 'insensitive' } },
        { nameEn: { contains: q, mode: 'insensitive' } },
        { nameAr: { contains: q } },
        { barcode: { contains: q } },
        { units: { some: { barcode: { contains: q } } } },
      ];
    }

    // Sorting by the on-hand total cannot be expressed with Prisma's orderBy
    // (it is a sum over a relation), so that one order asks the database for
    // the page's ids in the order the shop asked for and reads them back here.
    const byBalance = query.sort === 'balance';
    const order: Prisma.SortOrder = query.dir === 'desc' ? 'desc' : 'asc';
    let items: Array<{ id: string } & Record<string, unknown>>;
    let total: number;
    if (byBalance) {
      const ids = await this.pageIdsByBalance(companyId, query, order, page, pageSize);
      const found = await this.prisma.item.findMany({
        where: { ...where, id: { in: ids } },
        include: { units: { orderBy: [{ factor: 'asc' }, { createdAt: 'asc' }] } },
      });
      const byId = new Map(found.map((row) => [row.id, row]));
      items = ids.map((id) => byId.get(id)).filter((row): row is NonNullable<typeof row> => !!row);
      total = await this.prisma.item.count({ where });
    } else {
      const [rows, count] = await this.prisma.$transaction([
        this.prisma.item.findMany({
          where,
          orderBy: { code: 'asc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
          include: { units: { orderBy: [{ factor: 'asc' }, { createdAt: 'asc' }] } },
        }),
        this.prisma.item.count({ where }),
      ]);
      items = rows;
      total = count;
    }

    // The balance column: one grouped read for the page, never a query per
    // item. It is the same figure the stock-balance report shows for an item -
    // the sum of its quantities over every warehouse of the company - and an
    // item with no balance rows is 0, not blank.
    const pageIds = items.map((row) => row.id);
    const sums = pageIds.length === 0 ? [] : await this.prisma.$queryRaw<Array<{ itemId: string; qty: Prisma.Decimal | string }>>(Prisma.sql`
      SELECT "itemId", SUM(quantity) AS qty
        FROM "stock_balances"
       WHERE "companyId" = ${companyId}::uuid
         AND "itemId" = ANY(${pageIds}::uuid[])
       GROUP BY "itemId"`);
    const balanceOf = new Map(sums.map((row) => [row.itemId, new Prisma.Decimal(row.qty ?? 0)]));

    return {
      items: items.map((row) => ({
        ...this.toResponse(row as never, mayReadCost),
        stockBalance: (balanceOf.get(row.id) ?? new Prisma.Decimal(0)).toFixed(4),
      })),
      total, page, pageSize,
    };
  }

  /// The page of item ids ordered by their on-hand total over every warehouse
  /// of the company. One statement, so a catalogue of thousands costs the same
  /// as a page of fifty. The filters mirror `findAll`'s `where` exactly, so a
  /// sorted list holds the same rows as an unsorted one.
  private async pageIdsByBalance(
    companyId: string,
    query: { q?: string; includeInactive?: boolean; page?: number; pageSize?: number },
    order: Prisma.SortOrder,
    page: number,
    pageSize: number,
  ): Promise<string[]> {
    const term = (query.q ?? '').trim();
    const like = `%${term}%`;
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT i.id
        FROM "items" i
        LEFT JOIN (
          SELECT b."itemId" AS "itemId", SUM(b.quantity) AS qty
            FROM "stock_balances" b
           WHERE b."companyId" = ${companyId}::uuid
           GROUP BY b."itemId"
        ) s ON s."itemId" = i.id
       WHERE i."companyId" = ${companyId}::uuid
         AND i."deletedAt" IS NULL
         AND (${query.includeInactive === true}::boolean OR i."isActive" = TRUE)
         AND (
           ${term}::text = ''
           OR i.code ILIKE ${like}::text
           OR i."nameEn" ILIKE ${like}::text
           OR i."nameAr" LIKE ${like}::text
           OR i.barcode LIKE ${like}::text
           OR EXISTS (
             SELECT 1 FROM "item_units" u
              WHERE u."itemId" = i.id AND u.barcode LIKE ${like}::text
           )
         )
       ORDER BY COALESCE(s.qty, 0) ${order === 'desc' ? Prisma.sql`DESC` : Prisma.sql`ASC`}, i.code ASC
       LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`);
    return rows.map((row) => row.id);
  }

  async findOne(companyId: string, id: string, mayReadCost = true) {
    const item = await this.prisma.item.findFirst({
      where: { id, companyId, deletedAt: null },
      include: { units: { orderBy: [{ factor: 'asc' }, { createdAt: 'asc' }] } },
    });
    if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND', message: 'Item not found' });
    return this.toResponse(item, mayReadCost);
  }

  private findItemByBarcode(companyId: string, barcode: string) {
    return this.prisma.item.findFirst({
      where: { companyId, barcode, deletedAt: null },
      include: { units: { orderBy: { factor: 'asc' } } },
    });
  }

  private findUnitByBarcode(companyId: string, barcode: string) {
    return this.prisma.itemUnit.findFirst({
      where: { barcode, item: { companyId, deletedAt: null } },
      include: { item: { include: { units: { orderBy: { factor: 'asc' } } } } },
    });
  }

  /// Old or imported data can carry one code on two items (or an item and a unit).
  /// A scan must never pick one of them silently: stop and say which code to fix.
  /// Every live row whose barcode a scanner cannot tell from [scanned].
  ///
  /// A label that differs only in leading zeros reads as the same code ("123"
  /// and "0123" are one label to the candidate list), so an exact-match count
  /// misses the pair the scan actually cannot separate. Matching on the
  /// zero-stripped core is what catches an item at "123" and a carton unit at
  /// "0123" BEFORE one of them is picked silently and counted at the wrong
  /// factor.
  private async barcodeCollisionRows(companyId: string, scanned: string) {
    const core = scanned.replace(/^0+/, '') || '0';
    const items = await this.prisma.$queryRaw<Array<{ id: string; code: string }>>`
      SELECT id, code FROM items
      WHERE "companyId" = ${companyId}::uuid AND "deletedAt" IS NULL AND barcode IS NOT NULL
        AND COALESCE(NULLIF(regexp_replace(barcode, '^0+', ''), ''), '0') = ${core}`;
    const units = await this.prisma.$queryRaw<Array<{ id: string; unit: string; code: string }>>`
      SELECT u.id, u.unit, i.code FROM item_units u JOIN items i ON i.id = u."itemId"
      WHERE i."companyId" = ${companyId}::uuid AND i."deletedAt" IS NULL AND u.barcode IS NOT NULL
        AND COALESCE(NULLIF(regexp_replace(u.barcode, '^0+', ''), ''), '0') = ${core}`;
    return { items, units };
  }

  /// A scan may resolve to [matched] only when nothing else carries a code
  /// that reads the same. Two rows on one label must stop the scan with the
  /// reviewed refusal, never a silent pick: the wrong row counts at the wrong
  /// unit factor, which is a wrong quantity with no trace.
  private async assertScanUnambiguous(
    companyId: string,
    scanned: string,
    matched: { itemId?: string; unitId?: string },
  ) {
    const { items, units } = await this.barcodeCollisionRows(companyId, scanned);
    const others =
      items.filter((row) => row.id !== matched.itemId).length +
      units.filter((row) => row.id !== matched.unitId).length;
    if (others > 0) {
      throw new ConflictException({
        code: 'BARCODE_DUPLICATE_ON_SCAN',
        message: `The barcode ${scanned} is on more than one item or unit. Open the items and give each a different barcode.`,
        params: { barcode: scanned },
      });
    }
  }

  /// What a scanned code means.
  ///
  /// A barcode can belong to the item itself or to one of its units, and the
  /// difference decides what the scanner means: scanning a carton code must
  /// bring in one carton, not one piece. The answer therefore says which unit
  /// matched, its factor, and how many base units one scan stands for, so the
  /// screen never has to guess.
  async findByBarcode(companyId: string, code: string, mayReadCost = true) {
    // A scanner or keyboard set to Arabic sends Hindi digits; the stored code is Latin.
    const barcode = toLatinDigits(String(code ?? '').trim());
    if (!barcode) throw new BadRequestException({ code: 'FIELD_REQUIRED', message: 'barcode is required', field: 'barcode' });

    // A printed label can lose or gain leading zeros on the way (a 12-digit UPC
    // is the same product as the 13-digit EAN that starts with 0). The exact text
    // is always tried first; the zero variants only run when it finds nothing.
    let item = null as Awaited<ReturnType<typeof this.findItemByBarcode>>;
    for (const candidate of barcodeCandidates(barcode)) {
      item = await this.findItemByBarcode(companyId, candidate);
      if (item) break;
    }
    if (item) await this.assertScanUnambiguous(companyId, barcode, { itemId: item.id });
    if (item) {
      return {
        matched: 'item' as const,
        unit: item.unit,
        factor: '1.000000',
        quantityPerScan: '1.000000',
        quantityPerScanFitsLedgerScale: true,
        salePrice: item.salePrice.toFixed(MONEY_SCALE),
        purchasePrice: mayReadCost ? item.purchasePrice?.toFixed(MONEY_SCALE) ?? null : null,
        item: this.toResponse(item, mayReadCost),
        units: item.units.map((unit) =>
          this.unitResponse(unit, item.unit, mayReadCost),
        ),
      };
    }

    let unit = null as Awaited<ReturnType<typeof this.findUnitByBarcode>>;
    for (const candidate of barcodeCandidates(barcode)) {
      unit = await this.findUnitByBarcode(companyId, candidate);
      if (unit) break;
    }
    if (unit) await this.assertScanUnambiguous(companyId, barcode, { unitId: unit.id });
    if (!unit) {
      throw new NotFoundException({ code: 'ITEMS_FIND_BY_BARCODE_E124', message: `No item or unit carries the barcode ${barcode}` });
    }

    const owner = unit.item;
    return {
      matched: 'unit' as const,
      unit: unit.unit,
      factor: unit.factor.toFixed(6),
      // Preserve the exact conversion factor for the scanner. Do not round a
      // single scan to ledger scale here: the caller must know when one scan
      // cannot be posted exactly, and document creation will reject rounding.
      quantityPerScan: unit.factor.toFixed(6),
      quantityPerScanFitsLedgerScale: unit.factor.equals(
        unit.factor.toDecimalPlaces(MONEY_SCALE),
      ),
      salePrice:
        unit.salePrice?.toFixed(MONEY_SCALE) ?? owner.salePrice.toFixed(MONEY_SCALE),
      purchasePrice: mayReadCost
        ? unit.purchasePrice?.toFixed(MONEY_SCALE) ?? owner.purchasePrice?.toFixed(MONEY_SCALE) ?? null
        : null,
      item: this.toResponse(owner, mayReadCost),
      units: owner.units.map((row) =>
        this.unitResponse(row, owner.unit, mayReadCost),
      ),
    };
  }

  /// Gives an item a code that no other item or unit in this company uses.
  ///
  /// The generated code is an EAN-13 with the reserved internal prefix and a
  /// real check digit, so it can be printed and read. Collisions are checked
  /// against the database rather than assumed away, and a manual code is
  /// accepted only when it is free as well.
  async assignBarcode(
    companyId: string,
    userId: string,
    itemId: string,
    requested: string | null | undefined,
    mayReadCost = true,
  ) {
    const item = await this.prisma.item.findFirst({
      where: { id: itemId, companyId, deletedAt: null },
      select: { id: true, code: true, barcode: true },
    });
    if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND', message: 'Item not found' });

    let barcode = String(requested ?? '').trim();
    if (barcode) {
      if (barcode.length > 60) {
        throw new BadRequestException({ code: 'BARCODE_TOO_LONG', message: 'barcode cannot be longer than 60 characters' });
      }
      await this.assertBarcodeFree(companyId, barcode, itemId);
    } else {
      for (let attempt = 0; attempt < 20 && !barcode; attempt += 1) {
        const candidate = randomInternalBarcode();
        if (!isValidEan13(candidate)) continue;
        const taken = await this.barcodeTaken(companyId, candidate, itemId);
        if (!taken) barcode = candidate;
      }
      if (!barcode) {
        throw new ConflictException({ code: 'BARCODE_GENERATE_FAILED', message: 'Could not generate a free internal barcode; try again or enter one by hand' });
      }
    }

    const updated = await this.prisma.item.update({
      where: { id: itemId },
      data: { barcode, updatedBy: userId },
    });
    await this.audit.record({
      companyId,
      userId,
      action: 'UPDATE',
      entity: 'items',
      entityId: itemId,
      before: { barcode: item.barcode },
      after: { barcode },
    });
    return this.toResponse(updated, mayReadCost);
  }

  private async barcodeTaken(companyId: string, barcode: string, ignoreItemId: string | null) {
    const [item, unit] = await Promise.all([
      this.prisma.item.findFirst({
        where: {
          companyId,
          barcode,
          deletedAt: null,
          ...(ignoreItemId ? { id: { not: ignoreItemId } } : {}),
        },
        select: { id: true },
      }),
      this.prisma.itemUnit.findFirst({
        where: {
          barcode,
          item: { companyId, deletedAt: null, ...(ignoreItemId ? { id: { not: ignoreItemId } } : {}) },
        },
        select: { id: true },
      }),
    ]);
    return Boolean(item || unit);
  }

  private async assertBarcodeFree(companyId: string, barcode: string, ignoreItemId: string | null) {
    const [item, unit] = await Promise.all([
      this.prisma.item.findFirst({
        where: {
          companyId,
          barcode,
          deletedAt: null,
          ...(ignoreItemId ? { id: { not: ignoreItemId } } : {}),
        },
        select: { code: true },
      }),
      // The unit check names no ignored item on purpose: the database trigger
      // refuses an item barcode already carried by one of the item's OWN
      // units, because scanning that code could not tell the piece from the
      // carton. The service must refuse the same write with the coded refusal
      // instead of letting the trigger answer with an uncoded failure.
      this.prisma.itemUnit.findFirst({
        where: {
          barcode,
          item: { companyId, deletedAt: null },
        },
        include: { item: { select: { code: true } } },
      }),
    ]);
    if (item) {
      throw new ConflictException({ code: 'BARCODE_TAKEN_ITEM', message: `Barcode ${barcode} is already assigned to item ${item.code}`, params: { barcode: barcode, code: item.code } });
    }
    if (unit) {
      throw new ConflictException({ code: 'BARCODE_TAKEN_UNIT', message: `Barcode ${barcode} is already assigned to unit ${unit.unit} of item ${unit.item.code}`, params: { barcode: barcode, unit: unit.unit, code: unit.item.code } });
    }
  }

  private unitResponse(
    unit: {
      id: string;
      unit: string;
      factor: Prisma.Decimal;
      barcode: string | null;
      salePrice: Prisma.Decimal | null;
      purchasePrice: Prisma.Decimal | null;
      isDefaultSale?: boolean;
      isDefaultPurchase?: boolean;
    },
    baseUnit: string,
    mayReadCost = true,
  ) {
    return {
      id: unit.id,
      unit: unit.unit,
      factor: unit.factor.toFixed(6),
      barcode: unit.barcode,
      salePrice: unit.salePrice?.toFixed(MONEY_SCALE) ?? null,
      // Purchase-list prices are independent of valuation-cost visibility.
      purchasePrice: mayReadCost
        ? unit.purchasePrice?.toFixed(MONEY_SCALE) ?? null
        : null,
      // Which unit a new sales or purchase line should start on. Without these
      // two flags the invoice screen's default-unit rule can never fire: it
      // reads `isDefaultSale`/`isDefaultPurchase` off this very payload, so an
      // item whose carton is the selling unit still defaulted to the base unit
      // and a scan had to be corrected by hand on every line.
      isDefaultSale: unit.isDefaultSale === true,
      isDefaultPurchase: unit.isDefaultPurchase === true,
      isBase: unit.unit === baseUnit,
    };
  }

  /// Where an item's opening stock would be written for this caller, or why it
  /// cannot be. The first ACTIVE warehouse of the caller's branch that the caller
  /// may receive into (default first, then lowest code). Used by the form to name
  /// the target and by `create` to write it. Returns only the permitted target's
  /// own names, never other warehouses.
  async resolveOpeningTarget(
    client: Prisma.TransactionClient | PrismaService,
    companyId: string,
    branchId: string,
    access: WarehouseAccessUser | null,
  ): Promise<
    | {
        state: 'ready';
        warehouse: { id: string; code: string; nameEn: string; nameAr: string };
        /// Every active branch warehouse the caller may receive into, default first.
        warehouses: Array<{ id: string; code: string; nameEn: string; nameAr: string }>;
      }
    | { state: 'create' | 'inactive' | 'forbidden' }
  > {
    const c = client as Prisma.TransactionClient;
    const active = await c.warehouse.findMany({
      where: { companyId, branchId, deletedAt: null, isActive: true },
      orderBy: [{ isDefault: 'desc' }, { code: 'asc' }],
      select: { id: true, code: true, nameEn: true, nameAr: true },
    });
    const permittedAll = active.filter((w) => may(access, w.id, 'receive'));
    const permitted = permittedAll[0];
    if (permitted) return { state: 'ready', warehouse: permitted, warehouses: permittedAll };
    if (active.length > 0) return { state: 'forbidden' };
    const anyWarehouse = await c.warehouse.findFirst({
      where: { companyId, branchId, deletedAt: null },
      select: { id: true },
    });
    if (anyWarehouse) return { state: 'inactive' };
    // No warehouse at all: the first save creates the branch main warehouse,
    // which a warehouse-restricted user may not do.
    return grantsOf(access) !== null ? { state: 'forbidden' } : { state: 'create' };
  }

  async openingTarget(companyId: string, branchId: string | null, access: WarehouseAccessUser | null) {
    if (!branchId) return { state: 'no_branch' as const };
    const target = await this.resolveOpeningTarget(this.prisma as never, companyId, branchId, access);
    const branch = await this.prisma.branch.findFirst({
      where: { id: branchId, companyId, deletedAt: null },
      select: { nameEn: true, nameAr: true },
    });
    return {
      ...target,
      branch: branch ? { nameEn: branch.nameEn, nameAr: branch.nameAr } : null,
    };
  }

  /**
   * Loads a ready catalogue of items for one activity.
   *
   * A shop starts with a shelf, not with an empty screen. The codes are what
   * makes the load safe to repeat: an item already in the company is left
   * alone, so a second press adds nothing and a shop that edited a price keeps
   * its price. Every loaded item is an ordinary item afterwards - editable,
   * deletable, and priced by the shop.
   */
  async loadCatalogue(companyId: string, userId: string, activity: string) {
    const catalogue = ITEM_CATALOGUES[activity as CatalogueActivity];
    if (!catalogue) {
      throw new BadRequestException({
        code: 'ITEM_CATALOGUE_UNKNOWN',
        message: `Unknown activity "${activity}". Choose one of: ${CATALOGUE_ACTIVITIES.join(', ')}.`,
        params: { activities: CATALOGUE_ACTIVITIES },
      });
    }
    const codes = catalogue.items.map((entry) => entry.code);
    const existing = await this.prisma.item.findMany({
      where: { companyId, code: { in: codes } },
      select: { code: true },
    });
    const taken = new Set(existing.map((row) => row.code));
    const fresh = catalogue.items.filter((entry) => !taken.has(entry.code));
    if (fresh.length > 0) {
      await this.prisma.$transaction(async (tx) => {
        for (const entry of fresh) {
          const item = await tx.item.create({
            data: {
              companyId,
              code: entry.code,
              nameEn: entry.nameEn,
              nameAr: entry.nameAr,
              unit: entry.unit,
              salePrice: new Prisma.Decimal(entry.salePrice),
              purchasePrice: new Prisma.Decimal(entry.cost),
              isStockTracked: true,
              createdBy: userId,
              updatedBy: userId,
            },
          });
          // Every item carries exactly one factor-1 row for its base unit, the
          // same row the item form writes, so a catalogue item behaves like a
          // typed one from its first day.
          await tx.itemUnit.create({
            data: {
              itemId: item.id,
              unit: entry.unit,
              factor: new Prisma.Decimal(1),
              isDefaultSale: true,
              isDefaultPurchase: true,
            },
          });
        }
      });
    }
    return {
      activity,
      nameAr: catalogue.nameAr,
      nameEn: catalogue.nameEn,
      created: fresh.length,
      skipped: taken.size,
      items: fresh.map((entry) => entry.code),
    };
  }

  async create(
    companyId: string,
    userId: string,
    body: object,
    branchId: string | null = null,
    mayReadCost = true,
    mayManageBarcodes = true,
    access: WarehouseAccessUser | null = null,
  ) {
    const dto = body as Record<string, any>;
    const code = String(dto.code ?? '').trim();
    if (!code) throw new BadRequestException({ code: 'FIELD_REQUIRED', message: 'code is required', field: 'code' });
    // A single language is sufficient. Keep both stored names populated for
    // existing consumers that still expect non-null strings.
    const nameEn = String(dto.nameEn ?? '').trim();
    const nameAr = String(dto.nameAr ?? '').trim();
    if (!nameEn && !nameAr) {
      throw new BadRequestException({ code: 'ITEMS_CREATE_E125', message: 'Provide an Arabic or English item name' });
    }

    // The form sends the base unit and every packing unit together. They are
    // validated before anything is written, so a bad factor cannot leave an
    // item behind with half a catalogue.
    //
    // When the caller names no base unit but the units list carries exactly
    // one factor-1 row, that row *is* the base unit: the person said "عبوة = 1"
    // and meant it, and inventing a second base called "unit" would be wrong.
    let baseUnit = String(dto.unit ?? '').trim();
    if (baseUnit === '' && Array.isArray(dto.units)) {
      const factorOne = dto.units.filter(
        (row: Record<string, unknown>) => String(row?.factor ?? '').trim() === '1',
      );
      if (factorOne.length === 1) {
        baseUnit = String((factorOne[0] as Record<string, unknown>).unit ?? '').trim();
      }
    }
    if (baseUnit === '') baseUnit = 'unit';
    const unitRows = parseUnitRows(dto.units, baseUnit);

    // The code is compared without case: "IT-1" and "it-1" read the same on a
    // shelf label, and letting both exist makes a search or a spoken order
    // ambiguous. A code that belonged to a deleted item stays reserved, because
    // old documents and movements still print it; saying so beats letting the
    // database answer with a bare conflict.
    const sameCode = { id: true, code: true, deletedAt: true } as const;
    let existing = await this.prisma.item.findFirst({ where: { companyId, code }, select: sameCode });
    if (!existing) {
      const similar = await this.prisma.item.findFirst({
        where: { companyId, code: { equals: code, mode: 'insensitive' } },
        select: sameCode,
      });
      // Only a row that differs by letter case alone counts.
      if (similar && similar.code.toLowerCase() === code.toLowerCase()) existing = similar;
    }
    if (existing && existing.deletedAt) {
      throw new ConflictException({ code: 'ITEM_CODE_RETIRED', message: `Item code ${existing.code} belonged to a deleted item and stays reserved for its records`, params: { code: existing.code } });
    }
    if (existing) {
      throw new ConflictException({ code: 'ITEM_CODE_TAKEN', message: `Item code ${existing.code} is already used`, params: { code: existing.code } });
    }

    const barcode = String(dto.barcode ?? '').trim() || null;
    if (barcode) {
      const [itemBarcode, unitBarcode] = await Promise.all([
        this.prisma.item.findFirst({
          where: { companyId, barcode, deletedAt: null },
          select: { id: true, code: true },
        }),
        this.prisma.itemUnit.findFirst({
          where: { barcode, item: { companyId, deletedAt: null } },
          include: { item: { select: { code: true } } },
        }),
      ]);
      if (itemBarcode) throw new ConflictException({ code: 'BARCODE_TAKEN_ITEM', message: `Barcode ${barcode} is already assigned to item ${itemBarcode.code}`, params: { barcode: barcode, code: itemBarcode.code } });
      if (unitBarcode) throw new ConflictException({ code: 'BARCODE_TAKEN_UNIT', message: `Barcode ${barcode} is already assigned to unit ${unitBarcode.unit} of item ${unitBarcode.item.code}`, params: { barcode: barcode, unit: unitBarcode.unit, code: unitBarcode.item.code } });
    }

    const isStockTracked = (dto.isStockTracked as boolean) ?? true;
    // Off unless it is asked for, so every caller that does not know about lots
    // creates the item it created before this field existed.
    const requiresBatch = (dto.requiresBatch as boolean) ?? false;
    if (requiresBatch && !isStockTracked) {
      throw new BadRequestException({
        code: 'ITEM_BATCH_NEEDS_STOCK',
        message: 'تتبع اللوط/الدفعات يحتاج صنفًا متتبعًا في المخزون. الإصلاح: علّم «تتبع المخزون» الأول، وبعدها علّم تتبع اللوط.',
      });
    }
    if (dto.categoryId) await this.assertCategoryInCompany(companyId, String(dto.categoryId));
    const openingQuantity = this.optionalMoney(dto.openingQuantity, 'openingQuantity');
    const openingUnitCost = this.optionalMoney(dto.openingUnitCost, 'openingUnitCost');
    const wantsOpeningStock =
      openingQuantity !== null || openingUnitCost !== null;
    if (wantsOpeningStock) {
      if (!isStockTracked) {
        throw new BadRequestException({ code: 'ITEMS_CREATE_E126', message: 'Opening stock cannot be set on an item that is not stock-tracked' });
      }
      if (openingQuantity === null || openingUnitCost === null) {
        throw new BadRequestException({ code: 'ITEMS_CREATE_E127', message: 'openingQuantity and openingUnitCost must be given together' });
      }
      if (!openingQuantity.greaterThan(0)) {
        throw new BadRequestException({ code: 'FIELD_POSITIVE', message: 'openingQuantity must be greater than zero', field: 'openingQuantity' });
      }
      if (!branchId) {
        throw new BadRequestException({ code: 'ITEMS_CREATE_E128', message: 'Select a branch before adding opening stock' });
      }
    }

    const created = await this.prisma.$transaction(async (tx) => {
      if (wantsOpeningStock) {
        // An opening-balance document already owns this branch's starting
        // figures; adding a second opening entry for one item would count the
        // same stock twice. Refuse rather than guess.
        const existingOpening = await tx.openingBalance.findFirst({
          where: {
            companyId,
            branchId: branchId!,
            deletedAt: null,
            status: { in: [InvoiceStatus.DRAFT, InvoiceStatus.POSTED] },
          },
          select: { documentNumber: true },
        });
        if (existingOpening) {
          throw new BadRequestException({ code: 'ITEMS_CREATE_E129', message: `This branch already has an opening balance (${existingOpening.documentNumber}). ` +
              'Add the item there instead of giving it opening stock here.', params: { documentNumber: existingOpening.documentNumber } });
        }
      }

      const item = await tx.item.create({
        data: {
          companyId,
          code,
          nameEn: nameEn || nameAr,
          nameAr: nameAr || nameEn,
          unit: baseUnit,
          barcode,
          salePrice: this.money(dto.salePrice, 'salePrice'),
          purchasePrice: this.optionalMoney(dto.purchasePrice, 'purchasePrice'),
          reorderLevel: this.money(dto.reorderLevel, 'reorderLevel'),
          leadTimeDays: this.leadDays(dto.leadTimeDays),
          taxRate: this.rate(dto.taxRate, 'taxRate'),
          isStockTracked,
          requiresBatch,
          categoryId: (dto.categoryId as string) ?? null,
          countryOfOrigin: (dto.countryOfOrigin as string | undefined)?.trim() || null,
          notes: (dto.notes as string) ?? null,
          createdBy: userId,
          updatedBy: userId,
        },
      });

      // Every item has exactly one factor-1 row anchoring its base unit, so
      // document resolution always has a base to convert against. Created
      // inside the same transaction as the item itself.
      //
      // When the form carried the packing table, the planner owns the whole
      // catalogue instead - it knows the base row must exist *once*, and two
      // paths writing it is how an item ends up with two base units.
      if (unitRows === null) {
        await tx.itemUnit.create({
          data: {
            itemId: item.id,
            unit: item.unit,
            factor: new Prisma.Decimal(1),
            isActive: true,
          },
        });
      } else {
        await this.applyUnitRows(tx, {
          companyId,
          itemId: item.id,
          baseUnit: item.unit,
          rows: unitRows,
          mayManageBarcodes,
        });
      }

      if (wantsOpeningStock) {
        const total = openingQuantity!
          .mul(openingUnitCost!)
          .toDecimalPlaces(MONEY_SCALE);
        const accounts = await this.accounts.resolve(tx, companyId, [
          'inventory',
          'openingBalanceEquity',
        ]);
        // One resolver serves the form (GET opening-target) and this save, so the
        // warehouse the form names is the warehouse that is written, within the
        // caller's warehouse grants.
        const target = await this.resolveOpeningTarget(tx, companyId, branchId!, access);
        if (target.state === 'forbidden') {
          throw new ForbiddenException({
            code: 'ITEM_OPENING_WAREHOUSE_FORBIDDEN',
            message:
              'You may not receive stock into any active warehouse of your branch, so opening stock cannot be saved.',
          });
        }
        if (target.state === 'inactive') {
          throw new BadRequestException({
            code: 'ITEM_OPENING_WAREHOUSE_INACTIVE',
            message:
              'All warehouses of this branch are inactive, so opening stock cannot be saved. Activate a branch warehouse or save the item without opening stock.',
          });
        }
        const shownWarehouseId =
          typeof dto.openingWarehouseId === 'string' && dto.openingWarehouseId ? dto.openingWarehouseId : null;
        // The user may pick any active branch warehouse they may receive into.
        // A choice outside that list (deactivated, not permitted, another
        // branch) writes nothing and asks the user to reopen the form.
        let chosenId: string | null = null;
        if (shownWarehouseId !== null) {
          const offered = target.state === 'ready' ? target.warehouses : [];
          if (!offered.some((w) => w.id === shownWarehouseId)) {
            throw new ConflictException({
              code: 'ITEM_OPENING_TARGET_CHANGED',
              message:
                'The opening stock warehouse changed since the form was opened. Reopen the form to see the current warehouse.',
            });
          }
          chosenId = shownWarehouseId;
        }
        const warehouseId: string | null =
          chosenId ??
          (target.state === 'ready'
            ? target.warehouse.id
            : await this.warehouses.resolve(tx, companyId, branchId!));
        // Opening stock is dated on the company's own day, not the UTC day:
        // a receipt entered shortly after midnight Cairo time belongs to the
        // day the user is still working in.
        const asOf = new Date(`${await companyToday(tx, companyId)}T00:00:00.000Z`);
        const openingShelfId =
          typeof dto.openingStorageLocationId === 'string' && dto.openingStorageLocationId
            ? dto.openingStorageLocationId
            : null;
        if (openingShelfId) {
          const shelf = await tx.storageLocation.findFirst({
            where: { id: openingShelfId, companyId, deletedAt: null },
            select: { id: true, code: true, isActive: true, warehouseId: true },
          });
          const fix =
            'اختر موقعًا نشطًا من مخزن الفرع أو اترك الموقع فارغًا؛ بيانات الصنف المُدخلة محفوظة. / Choose an active location of the branch warehouse or leave it empty; the item data you entered is kept.';
          if (!shelf) {
            throw new BadRequestException({
              code: 'ITEM_OPENING_LOCATION_NOT_FOUND',
              message: `موقع التخزين للرصيد الافتتاحي غير موجود. ${fix}`,
            });
          }
          if (!shelf.isActive) {
            throw new BadRequestException({
              code: 'ITEM_OPENING_LOCATION_INACTIVE',
              message: `الموقع ${shelf.code} غير مفعّل ولا يستقبل رصيدًا افتتاحيًا. ${fix}`,
              errors: { locationCode: shelf.code.slice(0, 64) },
            });
          }
          if (shelf.warehouseId !== warehouseId) {
            throw new BadRequestException({
              code: 'ITEM_OPENING_LOCATION_WRONG_WAREHOUSE',
              message: `الموقع ${shelf.code} يتبع مخزنًا آخر غير مخزن الفرع المختار للرصيد الافتتاحي. ${fix}`,
              errors: { locationCode: shelf.code.slice(0, 64) },
            });
          }
          // The lowest level only: stock on a zone or an aisle is invisible to
          // the picking paths and locks that location against disabling.
          const below = typeof tx.storageLocation.count === 'function'
            ? await tx.storageLocation.count({
                where: { companyId, parentId: shelf.id, deletedAt: null },
              })
            : 0;
          if (below > 0) {
            throw new BadRequestException({
              code: 'STOCK_DOC_LOCATION_NOT_LEAF',
              message: `الموقع ${shelf.code} يحتوي مواقع أصغر منه، ولا تُوضع البضاعة إلا في الموقع الأدنى. اختر أحد المواقع التي بداخله؛ ${fix}`,
              errors: { locationCode: shelf.code.slice(0, 64) },
            });
          }
        }

        await tx.stockMovement.create({
          data: {
            companyId,
            branchId: branchId!,
            warehouseId,
            itemId: item.id,
            movementDate: asOf,
            direction: StockDirection.IN,
            quantity: openingQuantity!,
            // Opening stock is counted in the item's base unit, which is the
            // unit the create form asks for; say so on the movement.
            ...movementUnitSnapshot({
              baseUnitName: item.unit,
              baseQuantity: openingQuantity!,
            }),
            unitCost: openingUnitCost!,
            totalCost: total,
            referenceType: 'ITEM_OPENING_STOCK',
            referenceId: item.id,
            referenceNumber: item.code,
            notes: 'Opening stock entered with the item',
            createdBy: userId,
            ...({ storageLocationId: openingShelfId } as object),
          },
        });
        await this.ledger.post(tx, {
          companyId,
          branchId: branchId!,
          warehouseId,
          itemId: item.id,
          quantity: openingQuantity!,
          value: total,
        });

        await this.posting.post(tx, {
          companyId,
          branchId: branchId!,
          userId,
          entryDate: asOf,
          description: `Opening stock for ${item.code}`,
          sourceType: 'OPENING_BALANCE',
          sourceId: item.id,
          sourceNumber: item.code,
          lines: [
            {
              accountId: accounts.inventory,
              debit: total,
              description: `Opening stock ${item.code}`,
            },
            {
              accountId: accounts.openingBalanceEquity,
              credit: total,
              description: `Opening stock ${item.code}`,
            },
          ],
        });
      }

      return item;
    });

    await this.audit.record({
      companyId,
      userId,
      action: 'CREATE',
      entity: 'items',
      entityId: created.id,
      after: {
        code: created.code,
        nameEn: created.nameEn,
        openingQuantity: openingQuantity?.toFixed(MONEY_SCALE),
        openingUnitCost: openingUnitCost?.toFixed(MONEY_SCALE),
      },
    });

    return this.toResponse(created, mayReadCost);
  }

  async update(
    companyId: string,
    userId: string,
    id: string,
    body: object,
    mayReadCost = true,
    mayManageBarcodes = true,
  ) {
    const dto = body as Record<string, any>;
    const before = await this.prisma.item.findFirst({
      where: { id, companyId, deletedAt: null },
    });
    if (!before) throw new NotFoundException({ code: 'ITEM_NOT_FOUND', message: 'Item not found' });

    // Validate the effective pair, including unchanged names on partial edits.
    // A blank field is allowed if the other language has a name.
    if (dto.nameEn !== undefined || dto.nameAr !== undefined) {
      const nameEn = String(dto.nameEn ?? '').trim() || before.nameEn.trim();
      const nameAr = String(dto.nameAr ?? '').trim() || before.nameAr.trim();
      if (!nameEn && !nameAr) {
        throw new BadRequestException({ code: 'ITEMS_CREATE_E125', message: 'Provide an Arabic or English item name' });
      }
      dto.nameEn = nameEn || nameAr;
      dto.nameAr = nameAr || nameEn;
    }

    // Which unit the item will be based on after this save. The units table
    // can rename the base row in place, so the answer is not just `dto.unit`:
    // it is whichever row the form kept as the factor-1 row.
    const existingUnits = await this.prisma.itemUnit.findMany({
      where: { itemId: id },
      select: { id: true, unit: true, factor: true, isActive: true, barcode: true },
    });
    const currentBaseRow =
      existingUnits.find((row) => row.factor.equals(1)) ?? null;
    const nextBaseUnit = this.resolveBaseUnitName({
      requested: dto.unit,
      rows: Array.isArray(dto.units) ? dto.units : undefined,
      currentBase: before.unit,
      currentBaseRowId: currentBaseRow?.id ?? null,
    });

    // Renaming the base unit changes what every stored quantity means: 5 was
    // five cartons, now it would read as five bottles. Refused once the item
    // has any history, with a message that says so and offers the way out.
    const changingBaseUnit = nextBaseUnit !== before.unit;
    if (changingBaseUnit) {
      await this.assertBaseUnitMayChange(companyId, id, before.unit, nextBaseUnit);
    }

    if (dto.barcode !== undefined) {
      const barcode = String(dto.barcode ?? '').trim() || null;
      if (barcode) {
        const [itemBarcode, unitBarcode] = await Promise.all([
          this.prisma.item.findFirst({
            where: { companyId, barcode, id: { not: id }, deletedAt: null },
            select: { code: true },
          }),
          this.prisma.itemUnit.findFirst({
            where: { barcode, item: { companyId, id: { not: id }, deletedAt: null } },
            include: { item: { select: { code: true } } },
          }),
        ]);
        if (itemBarcode) throw new ConflictException({ code: 'BARCODE_TAKEN_ITEM', message: `Barcode ${barcode} is already assigned to item ${itemBarcode.code}`, params: { barcode: barcode, code: itemBarcode.code } });
        if (unitBarcode) throw new ConflictException({ code: 'BARCODE_TAKEN_UNIT', message: `Barcode ${barcode} is already assigned to unit ${unitBarcode.unit} of item ${unitBarcode.item.code}`, params: { barcode: barcode, unit: unitBarcode.unit, code: unitBarcode.item.code } });
      }
      dto.barcode = barcode;
    }

    const deactivating = dto.isActive === false && before.isActive;
    if (deactivating) await this.assertNoStockOnHand(id);
    if (dto.isStockTracked !== undefined && dto.isStockTracked !== before.isStockTracked) {
      // Same rule, and the same message, as the import path: both write the flag.
      await assertStockTrackingMayChange(this.prisma, companyId, id);
    }
    if (dto.categoryId) await this.assertCategoryInCompany(companyId, String(dto.categoryId));

    if (dto.requiresBatch !== undefined && dto.requiresBatch !== before.requiresBatch) {
      if (dto.requiresBatch && !(dto.isStockTracked ?? before.isStockTracked)) {
        throw new BadRequestException({
          code: 'ITEM_BATCH_NEEDS_STOCK',
          message: 'تتبع اللوط/الدفعات يحتاج صنفًا متتبعًا في المخزون. الإصلاح: علّم «تتبع المخزون» الأول، وبعدها علّم تتبع اللوط.',
        });
      }
      if (!dto.requiresBatch) await this.assertNoLotsOnHand(companyId, id);
    }

    const data: Prisma.ItemUpdateInput = { updatedBy: userId };
    for (const key of ['nameEn', 'nameAr', 'barcode', 'notes', 'isActive', 'isStockTracked', 'requiresBatch'] as const) {
      if (dto[key] !== undefined) (data as any)[key] = dto[key];
    }
    if (nextBaseUnit !== before.unit) data.unit = nextBaseUnit;
    if (dto.countryOfOrigin !== undefined) {
      data.countryOfOrigin = String(dto.countryOfOrigin).trim() || null;
    }
    if (dto.salePrice !== undefined) data.salePrice = this.money(dto.salePrice, 'salePrice');
    if (dto.purchasePrice !== undefined) data.purchasePrice = this.optionalMoney(dto.purchasePrice, 'purchasePrice');
    if (dto.reorderLevel !== undefined) data.reorderLevel = this.money(dto.reorderLevel, 'reorderLevel');
    if (dto.leadTimeDays !== undefined) data.leadTimeDays = this.leadDays(dto.leadTimeDays);
    if (dto.taxRate !== undefined) {
      data.taxRate = this.rate(dto.taxRate, 'taxRate');
    }
    if (dto.categoryId !== undefined) {
      data.category = dto.categoryId ? { connect: { id: String(dto.categoryId) } } : { disconnect: true };
    }

    // The item the editor loaded, when the client sends it: a save whose
    // token no longer matches is refused instead of overwriting a newer edit
    // from another user. Absent means an older client, which keeps the old
    // behaviour rather than failing every save.
    let expectedUpdatedAt: string | null = null;
    if (dto.expectedUpdatedAt !== undefined) {
      if (typeof dto.expectedUpdatedAt !== 'string' || !Number.isFinite(Date.parse(dto.expectedUpdatedAt))) {
        throw new BadRequestException({ code: 'FIELD_REQUIRED', message: 'expectedUpdatedAt is required', field: 'expectedUpdatedAt' });
      }
      expectedUpdatedAt = new Date(dto.expectedUpdatedAt).toISOString();
    }

    // One transaction for the item and its whole unit catalogue: a save that
    // adds a carton and fails on a bad barcode must leave neither behind.
    const unitRows = parseUnitRows(dto.units, nextBaseUnit);
    let beforeLocked: Record<string, any> | null = null;
    const updated = await this.prisma.$transaction(async (tx) => {
      if (expectedUpdatedAt !== null) {
        // The audit "before" is read here, inside the transaction, so it
        // names the row this save actually replaces rather than a copy
        // another save may already have changed.
        beforeLocked = (await tx.item.findFirst({ where: { id, companyId, deletedAt: null } })) as Record<string, any> | null;
        if (!beforeLocked) throw new NotFoundException({ code: 'ITEM_NOT_FOUND', message: 'Item not found' });
        // Claim the row in one statement: the update only lands while
        // updatedAt still matches what the editor loaded, so two saves cannot
        // both pass a read-then-write check.
        const claimed = await tx.item.updateMany({
          where: { id, companyId, updatedAt: new Date(expectedUpdatedAt) },
          data: { updatedAt: new Date() },
        });
        if (claimed.count !== 1) {
          throw new ConflictException({
            code: 'ITEM_CHANGED_RELOAD',
            message: 'Someone else changed this item while you were editing it. Reload the item, review their change, then apply yours again.',
          });
        }
      }
      const item = await tx.item.update({ where: { id }, data });
      if (unitRows !== null) {
        await this.applyUnitRows(tx, {
          companyId,
          itemId: id,
          baseUnit: nextBaseUnit,
          rows: unitRows,
          mayManageBarcodes,
        });
      } else if (item.unit !== before.unit) {
        // The client changed the base unit name without sending the unit
        // list: keep the factor-1 row's label aligned either way. The row is
        // the one already read above, so this can never add a second base.
        if (currentBaseRow) {
          await tx.itemUnit.update({
            where: { id: currentBaseRow.id },
            data: { unit: item.unit },
          });
        } else {
          await tx.itemUnit.create({
            data: { itemId: id, unit: item.unit, factor: new Prisma.Decimal(1), isActive: true },
          });
        }
      }
      return item;
    });

    const changed = this.changedFields((beforeLocked ?? before) as Record<string, any>, updated as Record<string, any>);
    await this.audit.record({
      companyId,
      userId,
      action: deactivating ? 'DEACTIVATE' : dto.isActive === true && !before.isActive ? 'REACTIVATE' : 'UPDATE',
      entity: 'items',
      entityId: id,
      before: changed.before,
      after: changed.after,
    });

    return this.toResponse(updated, mayReadCost);
  }

  private changedFields(before: Record<string, any>, after: Record<string, any>) {
    const keys = ['nameEn', 'nameAr', 'barcode', 'notes', 'isActive', 'isStockTracked', 'requiresBatch', 'unit', 'salePrice', 'purchasePrice', 'reorderLevel', 'leadTimeDays', 'taxRate', 'categoryId', 'countryOfOrigin'];
    const show = (v: any) => (v === null || v === undefined ? null : typeof v === 'object' && typeof v.toFixed === 'function' ? v.toFixed(MONEY_SCALE) : v);
    const b: Record<string, unknown> = {};
    const a: Record<string, unknown> = {};
    for (const k of keys) {
      if (show(before[k]) !== show(after[k])) { b[k] = show(before[k]); a[k] = show(after[k]); }
    }
    return { before: b, after: a };
  }

  private async assertNoStockOnHand(itemId: string): Promise<void> {
    const balances = await this.prisma.stockBalance.findMany({ where: { itemId }, select: { quantity: true } });
    const onHand = balances.reduce((sum, b) => sum.plus(b.quantity), new Prisma.Decimal(0));
    if (!onHand.isZero()) {
      throw new BadRequestException({ code: 'ITEM_HAS_STOCK', message: `This item still has ${onHand.toFixed(MONEY_SCALE)} in stock. Move it out before deactivating the item.` });
    }
  }

  /// A lot that still holds stock is the record of where that stock came from.
  /// Turning lot tracking off would leave the stock with a history the program
  /// can no longer ask for, so the change waits until the lots are empty.
  private async assertNoLotsOnHand(companyId: string, itemId: string): Promise<void> {
    const lots = await this.prisma.itemBatch.findMany({
      where: { companyId, itemId, remainingQuantity: { gt: 0 } },
      select: { batchNumber: true, remainingQuantity: true },
    });
    if (lots.length === 0) return;
    const total = lots.reduce((sum, lot) => sum.plus(lot.remainingQuantity), new Prisma.Decimal(0));
    throw new BadRequestException({
      code: 'ITEM_LOTS_ON_HAND',
      message: `الصنف ده لسه عليه ${total.toFixed(MONEY_SCALE)} موزّعة على ${lots.length} لوط. الإصلاح: اصرف اللوط دي الأول، وبعدها اقفل تتبع اللوط.`,
      params: { lots: lots.map((lot) => lot.batchNumber) },
    });
  }

  private async assertCategoryInCompany(companyId: string, categoryId: string): Promise<void> {
    const found = await this.prisma.itemCategory.findFirst({ where: { id: categoryId, companyId, deletedAt: null, isActive: true }, select: { id: true } });
    if (!found) throw new BadRequestException({ code: 'ITEM_CATEGORY_INVALID', message: 'The item category does not exist in this company, or it is disabled.' });
  }

  /** An item that has moved through stock is never deleted, only deactivated. */
  async deactivate(
    companyId: string,
    userId: string,
    id: string,
    mayReadCost = true,
  ) {
    const item = await this.prisma.item.findFirst({
      where: { id, companyId, deletedAt: null },
      include: { stockBalances: true },
    });
    if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND', message: 'Item not found' });
    if (!item.isActive) return this.toResponse(item, mayReadCost);

    const onHand = item.stockBalances.reduce(
      (sum, b) => sum.plus(b.quantity),
      new Prisma.Decimal(0),
    );
    if (!onHand.isZero()) {
      throw new BadRequestException({ code: 'ITEM_HAS_STOCK', message: `This item still has ${onHand.toFixed(MONEY_SCALE)} in stock. ` +
          'Move it out before deactivating the item.' });
    }

    const updated = await this.prisma.item.update({
      where: { id },
      data: { isActive: false, updatedBy: userId },
    });

    await this.audit.record({
      companyId,
      userId,
      action: 'DEACTIVATE',
      entity: 'items',
      entityId: id,
      before: { isActive: true },
      after: { isActive: false },
    });

    return this.toResponse(updated, mayReadCost);
  }

  /// Like `money`, but an absent/blank field means "not supplied" rather
  /// than zero. Opening stock of zero is not an opening entry.
  private optionalMoney(
    value: unknown,
    field: string,
  ): Prisma.Decimal | null {
    if (value === undefined || value === null || String(value).trim() === '') {
      return null;
    }
    return this.money(value, field);
  }

  /// A lead time in whole days, 1 to 180, or null when nothing was written.
  /// The item's own number is a promise to the buyer, so a value outside the
  /// range is refused rather than quietly corrected.
  private leadDays(value: string | null | undefined): number | null {
    const raw = (value ?? '').trim();
    if (raw === '') return null;
    const days = Number(raw);
    if (!Number.isInteger(days) || days < 1 || days > 180) {
      throw new BadRequestException({ code: 'ITEMS_LEAD_TIME_RANGE', message: 'مدة التوريد لازم تكون عدد أيام صحيح من ١ إلى ١٨٠. صحّح الرقم ثم احفظ. لم يُحفظ شيء. / The lead time must be a whole number of days between 1 and 180' });
    }
    return days;
  }

  private money(value: unknown, field: string): Prisma.Decimal {
    if (value === undefined || value === null || value === '') {
      return new Prisma.Decimal(0);
    }
    try {
      const d = new Prisma.Decimal(String(value)).toDecimalPlaces(MONEY_SCALE);
      if (d.isNegative()) throw new BadRequestException({ code: 'FIELD_NOT_NEGATIVE', message: `${field} cannot be negative`, field });
      return d;
    } catch {
      throw new BadRequestException({ code: 'FIELD_BAD_NUMBER', message: `${field} is not a valid amount`, field });
    }
  }

  private rate(value: unknown, field: string): Prisma.Decimal {
    if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
      return new Prisma.Decimal(0);
    }
    try {
      const d = new Prisma.Decimal(String(value)).toDecimalPlaces(RATE_SCALE);
      if (d.isNegative()) throw new BadRequestException({ code: 'FIELD_NOT_NEGATIVE', message: `${field} cannot be negative`, field });
      if (d.greaterThan(100)) throw new BadRequestException({ code: 'ITEM_PERCENT_RANGE', message: `${field} cannot exceed 100` });
      return d;
    } catch {
      throw new BadRequestException({ code: 'ITEM_PERCENT_RANGE', message: `${field} is not a valid percentage` });
    }
  }

  private toResponse(item: {
    id: string;
    companyId: string;
    code: string;
    nameEn: string;
    nameAr: string;
    unit: string;
    barcode: string | null;
    salePrice: Prisma.Decimal;
    purchasePrice: Prisma.Decimal | null;
    reorderLevel: Prisma.Decimal;
    leadTimeDays?: number | null;
    taxRate: Prisma.Decimal | null;
    isStockTracked: boolean;
    requiresBatch?: boolean;
    isActive: boolean;
    categoryId: string | null;
    countryOfOrigin?: string | null;
    notes: string | null;
    createdAt: Date;
    updatedAt?: Date;
    units?: Array<{
      id: string;
      unit: string;
      factor: Prisma.Decimal;
      barcode: string | null;
      salePrice: Prisma.Decimal | null;
      purchasePrice: Prisma.Decimal | null;
      isActive?: boolean;
      createdAt?: Date | null;
    }>;
    // The boolean controls purchase-price serialization; valuation costs are
    // handled by their own permission at endpoints that return them.
  }, mayReadCost = true) {
    return {
      id: item.id,
      companyId: item.companyId,
      code: item.code,
      nameEn: item.nameEn,
      nameAr: item.nameAr,
      unit: item.unit,
      barcode: item.barcode,
      salePrice: item.salePrice.toFixed(MONEY_SCALE),
      purchasePrice: mayReadCost ? item.purchasePrice?.toFixed(MONEY_SCALE) ?? null : null,
      reorderLevel: item.reorderLevel.toFixed(MONEY_SCALE),
      // Null means the lead time is not written on the item, so the reorder
      // suggestion follows the supplier's, then the company default.
      leadTimeDays: item.leadTimeDays ?? null,
      // Null here means "follow the company default", which is different
      // from the string "0" meaning exempt.
      taxRate: item.taxRate === null ? null : item.taxRate.toFixed(RATE_SCALE),
      isStockTracked: item.isStockTracked,
      // The card's own answer to "does this item move by lot", so a screen never
      // has to infer it from the presence of lots.
      requiresBatch: item.requiresBatch ?? false,
      isActive: item.isActive,
      categoryId: item.categoryId,
      countryOfOrigin: item.countryOfOrigin ?? null,
      notes: item.notes,
      createdAt: item.createdAt.toISOString(),
      // The token an editor sends back: a save made from an older copy of this
      // item is refused instead of overwriting a newer edit.
      updatedAt: item.updatedAt?.toISOString(),
      // Present whenever the query included units (findOne/findAll).
      units: Array.isArray(item.units)
        ? item.units.map((unit) => this.unitToResponse(unit, mayReadCost))
        : undefined,
    };
  }


  /**
   * Refuses a base-unit rename that would re-interpret stock already recorded.
   *
   * The rule itself lives in base-unit-history.ts, because the spreadsheet
   * import writes `items.unit` too and must refuse exactly the same cases: a
   * file is not a way around the screen. The message names the way out - add a
   * packing unit instead, or correct the stock through a counted adjustment
   * that the ledger can be read against.
   */
  private async assertBaseUnitMayChange(
    companyId: string,
    itemId: string,
    fromUnit: string,
    toUnit: string,
  ) {
    await assertBaseUnitHistoryMayChange(this.prisma, companyId, itemId, fromUnit, toUnit);
  }

  /**
   * Which unit the item will be based on after this save.
   *
   * The item form edits the base row inside the units table, so the base name
   * can arrive as `unit` (old clients, quick edit) or as a row (the new form).
   * Reading the row keeps the two paths saying the same thing instead of
   * letting `item.unit` and the factor-1 row drift apart.
   */
  private resolveBaseUnitName(options: {
    requested: unknown;
    rows: Array<Record<string, unknown>> | undefined;
    currentBase: string;
    currentBaseRowId: string | null;
  }): string {
    const text = (value: unknown) => String(value ?? '').trim();
    const requested = text(options.requested);
    if (requested !== '') return requested;

    const rows = options.rows;
    if (!rows || rows.length === 0) return options.currentBase;

    const currentKey = options.currentBase.trim().toLowerCase();

    // The row carrying the stored base row's id is that row, even when it was
    // renamed - the form edits it in place rather than adding a twin.
    if (options.currentBaseRowId) {
      const byId = rows.find(
        (row) => text(row.id) === options.currentBaseRowId,
      );
      if (byId && text(byId.unit) !== '') return text(byId.unit);
    }

    const byName = rows.find((row) => text(row.unit).toLowerCase() === currentKey);
    if (byName) return text(byName.unit);

    // A single row that declares itself the base by its factor of 1.
    const factorOne = rows.filter((row) => {
      const raw = text(row.factor);
      if (raw === '') return false;
      try {
        return new Prisma.Decimal(raw).equals(1);
      } catch {
        return false;
      }
    });
    if (factorOne.length === 1 && text(factorOne[0].unit) !== '') {
      return text(factorOne[0].unit);
    }

    // No row claims the base: the item keeps the one it had, and the planner
    // adds or renames the factor-1 row to match.
    return options.currentBase;
  }

  /**
   * Writes the unit catalogue a form sent: new rows, edited rows, and the rows
   * that disappeared switched off (never deleted, so old documents keep a unit
   * that exists). Runs inside the caller's transaction.
   */
  private async applyUnitRows(
    tx: Prisma.TransactionClient,
    options: {
      companyId: string;
      itemId: string;
      baseUnit: string;
      rows: ParsedUnitRow[];
      mayManageBarcodes: boolean;
    },
  ) {
    const existing = await tx.itemUnit.findMany({
      where: { itemId: options.itemId },
      select: {
        id: true,
        unit: true,
        factor: true,
        isActive: true,
        barcode: true,
      },
    });
    const plan = planUnitChanges({
      baseUnit: options.baseUnit,
      rows: options.rows,
      existing,
    });
    if (!plan) return;

    const storedBarcode = new Map(
      existing.map((row) => [row.id, (row.barcode ?? '').trim()]),
    );
    if (options.mayManageBarcodes) {
      await this.assertUnitBarcodesFree(tx, options.companyId, options.itemId, [
        ...plan.creates,
        ...plan.updates.map((entry) => entry.row),
      ]);
    } else {
      // Without the barcode grant the form may still be saved, as long as it
      // leaves the codes where they are: silently dropping a new code would
      // look saved and scan as nothing.
      const repointed = [
        ...plan.creates.filter((row) => (row.barcode ?? '').trim() !== ''),
        ...plan.updates.filter(
          (entry) =>
            (entry.row.barcode ?? '').trim() !== (storedBarcode.get(entry.id) ?? ''),
        ),
      ];
      if (repointed.length > 0) {
        throw new ForbiddenException({ code: 'BARCODE_PERMISSION', message: 'ليس لديك صلاحية تعديل أكواد باركود الوحدات. / Missing permission: inventory.barcodes.manage' });
      }
    }

    for (const entry of plan.updates) {
      await tx.itemUnit.update({
        where: { id: entry.id },
        data: this.unitWriteData(entry.row, options.mayManageBarcodes, false),
      });
    }
    for (const row of plan.creates) {
      await tx.itemUnit.create({
        data: {
          itemId: options.itemId,
          ...this.unitWriteData(row, options.mayManageBarcodes, true),
        },
      });
    }
    // A rename carries the row's barcode and prices with it: only the label
    // changes, because those describe the same physical pack.
    if (plan.baseRename) {
      await tx.itemUnit.update({
        where: { id: plan.baseRename.id },
        data: { unit: plan.baseRename.unit },
      });
    }
    if (plan.createBase) {
      await tx.itemUnit.create({
        data: {
          itemId: options.itemId,
          unit: options.baseUnit,
          factor: new Prisma.Decimal(1),
          isActive: true,
        },
      });
    }
    if (plan.deactivateIds.length > 0) {
      await tx.itemUnit.updateMany({
        where: { id: { in: plan.deactivateIds } },
        data: { isActive: false },
      });
    }
  }

  /// The columns to write for one unit row.
  ///
  /// A field the caller did not send is left as it is: a role shown no
  /// purchase prices would otherwise erase them on every save. A new row gets
  /// every column, because there is nothing there to preserve.
  private unitWriteData(
    row: ParsedUnitRow,
    mayManageBarcodes: boolean,
    isCreate: boolean,
  ) {
    const write = (provided: boolean) => isCreate || provided;
    return {
      unit: row.unit,
      factor: row.factor,
      ...(write(row.abbreviationProvided) ? { abbreviation: row.abbreviation } : {}),
      // A role without the barcode grant edits units but never repoints a
      // code that labels are printed from and scanners read.
      ...(mayManageBarcodes && write(row.barcodeProvided)
        ? { barcode: row.barcode }
        : {}),
      ...(write(row.salePriceProvided) ? { salePrice: row.salePrice } : {}),
      ...(write(row.purchasePriceProvided)
        ? { purchasePrice: row.purchasePrice }
        : {}),
      ...(write(row.allowFractionProvided)
        ? { allowFraction: row.allowFraction }
        : {}),
      ...(write(row.usageProvided)
        ? { usedInSales: row.usedInSales, usedInPurchases: row.usedInPurchases }
        : {}),
      ...(write(row.sortOrderProvided) ? { sortOrder: row.sortOrder } : {}),
      isActive: true,
    };
  }

  /**
   * A barcode identifies one thing in the company. A code already used by
   * another item, or by another unit of this item, is refused before writing.
   */
  private async assertUnitBarcodesFree(
    tx: Prisma.TransactionClient,
    companyId: string,
    itemId: string,
    rows: ParsedUnitRow[],
  ) {
    const codes = rows
      .map((row) => row.barcode)
      .filter((code): code is string => typeof code === 'string' && code !== '');
    if (codes.length === 0) return;

    const seen = new Set<string>();
    for (const code of codes) {
      if (seen.has(code)) {
        throw new ConflictException({ code: 'BARCODE_REPEATED_ON_ITEM', message: `الباركود ${code} مكرر داخل الصنف. / Barcode ${code} is used twice on this item.`, params: { barcode: code } });
      }
      seen.add(code);
    }

    const [unitClash, itemClash] = await Promise.all([
      tx.itemUnit.findFirst({
        where: {
          barcode: { in: codes },
          itemId: { not: itemId },
          item: { companyId },
        },
        include: { item: { select: { code: true } } },
      }),
      tx.item.findFirst({
        where: { companyId, barcode: { in: codes }, id: { not: itemId } },
        select: { code: true, barcode: true },
      }),
    ]);
    if (unitClash) {
      throw new ConflictException({ code: 'BARCODE_TAKEN_UNIT', message: `الباركود ${unitClash.barcode} مستخدم في وحدة "${unitClash.unit}" بالصنف ${unitClash.item.code}. / ` +
          `Barcode ${unitClash.barcode} is already assigned to unit ${unitClash.unit} of item ${unitClash.item.code}`, params: { barcode: unitClash.barcode, unit: unitClash.unit, code: unitClash.item.code } });
    }
    if (itemClash) {
      throw new ConflictException({ code: 'BARCODE_TAKEN_ITEM', message: `الباركود ${itemClash.barcode} مستخدم في الصنف ${itemClash.code}. / ` +
          `Barcode ${itemClash.barcode} is already assigned to item ${itemClash.code}`, params: { barcode: itemClash.barcode, code: itemClash.code } });
    }
  }

  /**
   * Guarantees the factor-1 base row exists. Items created before multi-unit
   * have no ItemUnit rows; this backfills the base unit the first time it is
   * needed without touching any document data.
   */
  async ensureBaseUnit(item: { id: string; unit: string }) {
    const existing = await this.prisma.itemUnit.findFirst({
      where: { itemId: item.id, factor: 1 },
      select: { id: true },
    });
    if (existing) return;
    await this.prisma.itemUnit.create({
      data: {
        itemId: item.id,
        unit: item.unit,
        factor: new Prisma.Decimal(1),
        isActive: true,
      },
    });
  }

  private unitToResponse(
    unit: {
      id: string;
      itemId?: string;
      unit: string;
      factor: Prisma.Decimal;
      barcode: string | null;
      salePrice: Prisma.Decimal | null;
      purchasePrice: Prisma.Decimal | null;
      isActive?: boolean;
      createdAt?: Date | null;
      abbreviation?: string | null;
      allowFraction?: boolean;
      usedInSales?: boolean;
      usedInPurchases?: boolean;
      sortOrder?: number;
      isDefaultSale?: boolean;
      isDefaultPurchase?: boolean;
    },
    mayReadCost = true,
  ) {
    return {
      id: unit.id,
      itemId: unit.itemId,
      unit: unit.unit,
      factor: unit.factor.toFixed(6),
      barcode: unit.barcode,
      salePrice: unit.salePrice === null || unit.salePrice === undefined
        ? null
        : unit.salePrice.toFixed(MONEY_SCALE),
      purchasePrice:
        mayReadCost &&
        unit.purchasePrice !== null &&
        unit.purchasePrice !== undefined
          ? unit.purchasePrice.toFixed(MONEY_SCALE)
          : null,
      // Pre-multi-unit rows carry no active flag; treat them as active rather
      // than hiding a unit the catalogue always offered.
      isActive: unit.isActive ?? true,
      isBase: unit.factor.equals(1),
      // The rest of what a unit now carries. Defaults repeat the column
      // defaults so a row read before this migration cannot turn a unit off.
      abbreviation: unit.abbreviation ?? null,
      allowFraction: unit.allowFraction ?? true,
      usedInSales: unit.usedInSales ?? true,
      usedInPurchases: unit.usedInPurchases ?? true,
      sortOrder: unit.sortOrder ?? 0,
      // The invoice editor picks its starting unit from these. Absent, every
      // item defaulted to its base unit however the catalogue was configured.
      isDefaultSale: unit.isDefaultSale === true,
      isDefaultPurchase: unit.isDefaultPurchase === true,
      createdAt: unit.createdAt ? unit.createdAt.toISOString() : null,
    };
  }
}
