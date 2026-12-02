import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { issueAtAverage, movingAverage } from './batch-policy';

/// Where a stock change lands.
///
/// `warehouseId` is the shelf that actually moves. A posting that names no
/// warehouse (an old document, a branch-level adjustment) still changes the
/// branch book, and only the branch book: inventing a warehouse for it would
/// be a valuation nobody could trace back to a movement.
export interface LedgerTarget {
  companyId: string;
  branchId: string;
  warehouseId?: string | null;
  itemId: string;
}

export interface LedgerPosting extends LedgerTarget {
  quantity: Prisma.Decimal | number | string;
  value: Prisma.Decimal | number | string;
}

/// One row of the book, read under lock when the caller says so.
export interface LedgerPosition {
  quantity: Prisma.Decimal;
  value: Prisma.Decimal;
  /// value / quantity, at six decimals. Zero on an empty shelf.
  unitCost: Prisma.Decimal;
}

const COST_SCALE = 6;
const MONEY_SCALE = 4;

/// True when the failure is the warehouse non-negative backstop
/// (migration 20261201020000) refusing a write. Prisma reports the raw
/// SQLSTATE 23514 with some drivers and the engine's generic constraint
/// text with others, so the constraint name is the stable half to match.
function isWarehouseNegativeViolation(error: unknown): boolean {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  if (code === '23514') return true;
  const text = String((error as { message?: unknown } | null | undefined)?.message ?? error ?? '');
  return text.includes('warehouse_stock_balances_quantity_nonnegative');
}

/// The stock book every writer shares.
///
/// Two books, one rule. `warehouse_stock_balances` holds what one shelf holds
/// and what it is worth, so the average of a warehouse that bought at 30 is
/// never diluted by a warehouse that bought at 15. `stock_balances` stays as
/// the branch roll-up that reports, reconciliation and the existing screens
/// already read, and it is maintained in the same statement as the shelf so
/// the two can never disagree.
///
/// Every method takes the transaction. There is no ambient client: a ledger
/// write that escapes the posting transaction is a stock figure no reversal
/// can undo.
@Injectable()
export class StockLedgerService {
  /// Reads a shelf (or the branch, when no warehouse is named), locking the
  /// row so two postings draining the same shelf queue behind each other
  /// instead of both seeing the same quantity.
  async position(
    tx: Prisma.TransactionClient,
    target: LedgerTarget,
    options: { forUpdate?: boolean } = {},
  ): Promise<LedgerPosition> {
    if (target.warehouseId) {
      const rows = await tx.$queryRaw<
        Array<{ quantity: Prisma.Decimal; value: Prisma.Decimal }>
      >(Prisma.sql`
        SELECT "quantity", "value"
          FROM "warehouse_stock_balances"
         WHERE "companyId" = ${target.companyId}::uuid
           AND "warehouseId" = ${target.warehouseId}::uuid
           AND "itemId" = ${target.itemId}::uuid
         ${options.forUpdate ? Prisma.sql`FOR UPDATE` : Prisma.empty}
      `);
      return this.toPosition(rows[0]?.quantity ?? 0, rows[0]?.value ?? 0);
    }

    const rows = await tx.$queryRaw<
      Array<{ quantity: Prisma.Decimal; value: Prisma.Decimal }>
    >(Prisma.sql`
      SELECT "quantity", "value"
        FROM "stock_balances"
       WHERE "companyId" = ${target.companyId}::uuid
         AND "branchId" = ${target.branchId}::uuid
         AND "itemId" = ${target.itemId}::uuid
       ${options.forUpdate ? Prisma.sql`FOR UPDATE` : Prisma.empty}
    `);
    return this.toPosition(rows[0]?.quantity ?? 0, rows[0]?.value ?? 0);
  }

  /// The average a shelf carries right now. This is the number an issue is
  /// priced at, and it is read from the shelf, not from the branch.
  async averageCost(
    tx: Prisma.TransactionClient,
    target: LedgerTarget,
    options: { forUpdate?: boolean } = {},
  ): Promise<Prisma.Decimal> {
    const position = await this.position(tx, target, options);
    return position.unitCost;
  }

  /// Prices an issue at the shelf average without writing anything.
  issuePrice(
    position: LedgerPosition,
    quantity: Prisma.Decimal | number | string,
  ) {
    return issueAtAverage(
      { quantity: position.quantity, value: position.value },
      quantity,
    );
  }

  /// The value an issue of `quantity` removes at the current average.
  async issueValue(
    tx: Prisma.TransactionClient,
    target: LedgerTarget,
    quantity: Prisma.Decimal | number | string,
  ): Promise<{ unitCost: Prisma.Decimal; value: Prisma.Decimal }> {
    const position = await this.position(tx, target);
    const priced = this.issuePrice(position, quantity);
    return { unitCost: priced.unitCost, value: priced.value };
  }

  /// Moves one item's quantity and value on one shelf, and on the branch.
  ///
  /// Positive quantity adds, negative removes; `value` follows the same sign.
  ///
  /// The order of the four steps below is the whole defence against a balance
  /// that goes negative by accident, and it is deliberate:
  ///
  ///   1. create the row at zero if it does not exist (`ON CONFLICT DO
  ///      NOTHING`), so a balance is never *inserted* with a negative figure;
  ///   2. lock it (`FOR UPDATE`), so a second posting queues behind this one
  ///      instead of reading the same balance and writing the same result;
  ///   3. read it back inside the lock and compute the result in memory;
  ///   4. write that result as an absolute value, never as "add this much".
  ///
  /// Step 4 matters as much as the lock: an increment applied twice - by a
  /// retried request, or by a second writer in the same transaction - silently
  /// doubles the movement. An absolute figure computed from a locked read
  /// cannot be applied twice.
  ///
  /// The branch book is refused below zero unconditionally. It is the branch
  /// total every report and reconciliation reads, and the database itself
  /// enforces `stock_balances_quantity_nonnegative`; refusing here turns what
  /// would be a 500 from the constraint into a readable refusal that names the
  /// item, the figure held and the figure asked for. `allowNegative` still
  /// skips the shelf's own check below, but the database backstop
  /// `warehouse_stock_balances_quantity_nonnegative` refuses the same write at
  /// the statement level, and applyShelf turns that violation into the same
  /// coded refusal instead of a raw 500: a warehouse no longer goes negative,
  /// whatever the setting says. A branch total never does either.
  async post(
    tx: Prisma.TransactionClient,
    posting: LedgerPosting,
    options: { allowNegative?: boolean } = {},
  ): Promise<LedgerPosition> {
    const quantity = new Prisma.Decimal(posting.quantity).toDecimalPlaces(MONEY_SCALE);
    const value = new Prisma.Decimal(posting.value).toDecimalPlaces(MONEY_SCALE);
    const allowNegative = options.allowNegative ?? false;

    if (!quantity.isZero()) {
      await this.assertNotFrozenByCount(tx, posting);
    }
    if (!quantity.isZero() || !value.isZero()) {
      await this.applyBranch(tx, posting, quantity, value);
    }
    if (!posting.warehouseId) {
      return this.branchPosition(tx, posting);
    }
    return this.applyShelf(tx, posting, quantity, value, allowNegative);
  }

  /// While a stock count is open (COUNTING, REVIEW or APPROVED) the counted item is frozen: stock leaving it would be counted twice (once by
  /// the shelf walk and again as a variance against the frozen figure), and stock arriving would show up as a
  /// false surplus. Issues, transfers and receipts of a counted item are refused until the count is posted or
  /// cancelled (design decision by ERP practice). The freeze also holds through the posting window: a session
  /// claimed POSTED keeps freezing until its own adjustment document is actually POSTED, and the adjustment
  /// itself passes because its document is claimed POSTED before its movements are written. A posting that
  /// names no warehouse still moves the branch book, so a branch-wide count (one that never named a warehouse)
  /// holds it too.
  private async assertNotFrozenByCount(tx: Prisma.TransactionClient, posting: LedgerPosting): Promise<void> {
    const sessions = (tx as unknown as { stockTakeSession?: Prisma.TransactionClient['stockTakeSession'] }).stockTakeSession;
    if (!sessions) return;
    if (posting.warehouseId) {
      // Share the count-opening lock: a stock take holds the exclusive half of
      // this key while it freezes its snapshot, so a movement that started
      // before the session existed waits here, then sees the frozen session
      // below and is refused instead of slipping between snapshot and commit.
      await (tx as { $executeRaw: Prisma.TransactionClient['$executeRaw'] }).$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${`stocktake-open:${posting.warehouseId}`}, 0))`;
    }
    const warehouseWhere = posting.warehouseId
      ? { OR: [{ warehouseId: posting.warehouseId as string }, { warehouseId: null, branchId: posting.branchId }] }
      : { warehouseId: null, branchId: posting.branchId };
    const find = (statuses: string[]) => sessions.findFirst({
      where: {
        companyId: posting.companyId,
        status: { in: statuses },
        ...warehouseWhere,
        AND: [{ OR: [{ scope: 'FULL' }, { lines: { some: { itemId: posting.itemId } } }] }],
      },
      select: { code: true, status: true, documentId: true, postedAt: true },
    } as never) as Promise<{ code: string; status: string; documentId: string | null; postedAt: Date | null } | null>;
    // An open count is looked for first and on its own: a finished (POSTED) session returning early below
    // must never hide a count that is still open on the same shelf.
    const counting = (await find(['COUNTING', 'REVIEW', 'APPROVED'])) ?? (await find(['POSTED']));
    if (!counting) return;
    if (counting.status === 'POSTED') {
      // Claimed but not yet booked keeps the freeze; booked lifts it. The
      // count's own adjustment is claimed POSTED before its movements run, so
      // it is the one posting this check lets through.
      if (counting.documentId) {
        const documents = (tx as unknown as { stockDocument?: Prisma.TransactionClient['stockDocument'] }).stockDocument;
        const booked = documents
          ? await (documents as { findFirst: (args: unknown) => Promise<{ id: string } | null> }).findFirst({
              where: { id: counting.documentId, companyId: posting.companyId, status: 'POSTED', deletedAt: null },
              select: { id: true },
            })
          : null;
        if (booked) return;
      } else {
        // No document linked: either the claim is live and its adjustment is
        // still being created (frozen), or it is a finished count that booked
        // nothing / a claim whose attempt died before creating one (open, so
        // a dead attempt can never freeze a warehouse for good). The same
        // 120-second liveness window the posting path uses decides.
        const claimAge = counting.postedAt ? Date.now() - counting.postedAt.getTime() : Number.MAX_SAFE_INTEGER;
        if (claimAge >= 120_000) return;
      }
    }
    throw new BadRequestException({
      code: 'STOCK_FROZEN_BY_COUNT',
      message: `This item is being counted in stock count ${counting.code}, so stock cannot move in or out of it now. Post or cancel the count first.`,
      params: { code: counting.code },
    });
  }

  /// Receives into a shelf and reports the average it now carries.
  async receive(
    tx: Prisma.TransactionClient,
    target: LedgerTarget,
    quantity: Prisma.Decimal | number | string,
    value: Prisma.Decimal | number | string,
  ): Promise<{ unitCost: Prisma.Decimal; position: LedgerPosition }> {
    const before = await this.position(tx, target, { forUpdate: true });
    const after = movingAverage(before, { quantity, value });
    const position = await this.post(tx, { ...target, quantity, value });
    return { unitCost: after.unitCost, position };
  }

  /// The branch roll-up: created at zero, locked, then written as a figure.
  private async applyBranch(
    tx: Prisma.TransactionClient,
    posting: LedgerPosting,
    quantity: Prisma.Decimal,
    value: Prisma.Decimal,
  ): Promise<void> {
    await tx.stockBalance.createMany({
      data: [
        {
          companyId: posting.companyId,
          branchId: posting.branchId,
          itemId: posting.itemId,
          quantity: new Prisma.Decimal(0),
          value: new Prisma.Decimal(0),
        },
      ],
      skipDuplicates: true,
    });

    const rows = await tx.$queryRaw<
      Array<{ quantity: Prisma.Decimal; value: Prisma.Decimal }>
    >(Prisma.sql`
      SELECT "quantity", "value"
        FROM "stock_balances"
       WHERE "companyId" = ${posting.companyId}::uuid
         AND "branchId" = ${posting.branchId}::uuid
         AND "itemId" = ${posting.itemId}::uuid
       FOR UPDATE
    `);
    const current = this.toPosition(rows[0]?.quantity ?? 0, rows[0]?.value ?? 0);
    const nextQuantity = current.quantity.plus(quantity);
    const nextValue = current.value.plus(value).toDecimalPlaces(MONEY_SCALE);

    if (nextQuantity.lessThan(0)) {
      throw new BadRequestException({ code: 'STOCK_LEDGER_APPLY_BRANCH_E024', message: `Not enough stock in this branch: ${current.quantity.toFixed(MONEY_SCALE)} available, ` +
          `${quantity.abs().toFixed(MONEY_SCALE)} requested. The branch total is never allowed ` +
          'below zero, whatever a shelf is allowed to do. / رصيد الفرع لا يصبح سالبًا.', params: { available: current.quantity.toFixed(MONEY_SCALE), requested: quantity.abs().toFixed(MONEY_SCALE) } });
    }

    await tx.stockBalance.update({
      where: {
        companyId_branchId_itemId: {
          companyId: posting.companyId,
          branchId: posting.branchId,
          itemId: posting.itemId,
        },
      },
      data: {
        quantity: nextQuantity,
        // A branch left holding nothing is worth nothing: a rounded average
        // must not leave a fils of valuation behind on an empty balance.
        value: nextQuantity.isZero() ? new Prisma.Decimal(0) : nextValue,
      },
    });
  }

  /// One shelf, on the same four steps as the branch.
  private async applyShelf(
    tx: Prisma.TransactionClient,
    posting: LedgerPosting,
    quantity: Prisma.Decimal,
    value: Prisma.Decimal,
    allowNegative: boolean,
  ): Promise<LedgerPosition> {
    const warehouseId = posting.warehouseId as string;
    await tx.warehouseStockBalance.createMany({
      data: [
        {
          companyId: posting.companyId,
          branchId: posting.branchId,
          warehouseId,
          itemId: posting.itemId,
          quantity: new Prisma.Decimal(0),
          value: new Prisma.Decimal(0),
        },
      ],
      skipDuplicates: true,
    });

    const before = await this.position(tx, posting, { forUpdate: true });
    const after = {
      quantity: before.quantity.plus(quantity),
      value: before.value.plus(value).toDecimalPlaces(MONEY_SCALE),
    };
    if (after.quantity.lessThan(0) && !allowNegative) {
      throw new BadRequestException({ code: 'STOCK_SHORT_IN_WAREHOUSE', message: `Not enough stock in the selected warehouse: ${before.quantity.toFixed(MONEY_SCALE)} available, ` +
          `${quantity.abs().toFixed(MONEY_SCALE)} requested.` });
    }
    // Value below zero (a reversal or a return posted at a cost above what remains)
    // corrupts the average: the next issue would book negative cost of goods. The
    // check no longer depends on quantity: a movement that empties the shelf while
    // carrying out more value than the shelf holds used to pass it, and the shelf's
    // value was then quietly set to zero - a loss that reached no account. A cent of
    // rounding is still allowed, and an emptied shelf is still worth exactly nothing.
    if (!allowNegative && after.value.lessThan(new Prisma.Decimal('-0.01'))) {
      throw new BadRequestException({ code: 'STOCK_VALUE_NEGATIVE', message: 'This movement would leave the item with a negative stock value. Check the movement cost and try again. / هذه الحركة تجعل قيمة المخزون سالبة.' });
    }
    // An emptied shelf is worth nothing: a rounded average must not leave a
    // fils of valuation floating on a shelf that holds no stock.
    const shelfValue = after.quantity.isZero() ? new Prisma.Decimal(0) : after.value;

    try {
      await tx.warehouseStockBalance.update({
        where: {
          companyId_branchId_warehouseId_itemId: {
            companyId: posting.companyId,
            branchId: posting.branchId,
            warehouseId,
            itemId: posting.itemId,
          },
        },
        data: { quantity: after.quantity, value: shelfValue },
      });
    } catch (error) {
      // allowNegative skipped the readable check above; the database
      // backstop refuses the same write. Translate the violation into the
      // coded refusal the client already renders bilingually, instead of
      // leaking a raw 500.
      if (isWarehouseNegativeViolation(error)) {
        throw new BadRequestException({ code: 'STOCK_SHORT_IN_WAREHOUSE', message: `Not enough stock in the selected warehouse: ${before.quantity.toFixed(MONEY_SCALE)} available, ` +
            `${quantity.abs().toFixed(MONEY_SCALE)} requested.` });
      }
      throw error;
    }

    return {
      quantity: after.quantity,
      value: shelfValue,
      unitCost: after.quantity.isZero()
        ? new Prisma.Decimal(0)
        : shelfValue.div(after.quantity).toDecimalPlaces(COST_SCALE),
    };
  }

  /// The branch position, read without creating a row.
  private async branchPosition(
    tx: Prisma.TransactionClient,
    target: LedgerTarget,
  ): Promise<LedgerPosition> {
    return this.position(tx, target);
  }

  /// What the branch holds next to what its shelves hold.
  ///
  /// By the system's rules the branch total is the sum of its shelves, plus
  /// whatever was posted before warehouses existed (the migration moved that
  /// residual onto each branch's default warehouse, so on a healthy company
  /// the two figures are equal). A difference means a writer bypassed the
  /// ledger, and this is how a person finds that out instead of discovering
  /// it in a valuation report.
  async reconcile(
    tx: Prisma.TransactionClient,
    target: LedgerTarget,
  ): Promise<{
    branch: Prisma.Decimal;
    shelves: Prisma.Decimal;
    difference: Prisma.Decimal;
    branchValue: Prisma.Decimal;
    shelvesValue: Prisma.Decimal;
    valueDifference: Prisma.Decimal;
  }> {
    const branch = await this.position(tx, { ...target, warehouseId: null });
    const rows = await tx.$queryRaw<
      Array<{ quantity: Prisma.Decimal; value: Prisma.Decimal }>
    >(Prisma.sql`
      SELECT COALESCE(SUM("quantity"), 0) AS "quantity",
             COALESCE(SUM("value"), 0) AS "value"
        FROM "warehouse_stock_balances"
       WHERE "companyId" = ${target.companyId}::uuid
         AND "branchId" = ${target.branchId}::uuid
         AND "itemId" = ${target.itemId}::uuid
    `);
    const shelves = new Prisma.Decimal(rows[0]?.quantity ?? 0);
    const shelvesValue = new Prisma.Decimal(rows[0]?.value ?? 0);
    return {
      branch: branch.quantity,
      shelves,
      difference: branch.quantity.minus(shelves),
      branchValue: branch.value,
      shelvesValue,
      valueDifference: branch.value.minus(shelvesValue),
    };
  }

  /// Rebuilds one shelf from the movements that produced it. Used by the
  /// integrity check and by the integration suite; never by a posting.
  async rebuildFromMovements(
    tx: Prisma.TransactionClient,
    target: LedgerTarget,
  ): Promise<LedgerPosition> {
    if (!target.warehouseId) {
      throw new BadRequestException({ code: 'LEDGER_REBUILD_NEEDS_WAREHOUSE', message: 'A rebuild needs a warehouse.' });
    }
    const rows = await tx.$queryRaw<
      Array<{ quantity: Prisma.Decimal; value: Prisma.Decimal }>
    >(Prisma.sql`
      SELECT COALESCE(SUM(CASE WHEN "direction" = 'IN' THEN "quantity" ELSE -"quantity" END), 0) AS "quantity",
             COALESCE(SUM(CASE WHEN "direction" = 'IN' THEN "totalCost" ELSE -"totalCost" END), 0) AS "value"
        FROM "stock_movements"
       WHERE "companyId" = ${target.companyId}::uuid
         AND "warehouseId" = ${target.warehouseId}::uuid
         AND "itemId" = ${target.itemId}::uuid
    `);
    const position = this.toPosition(rows[0]?.quantity ?? 0, rows[0]?.value ?? 0);
    await tx.warehouseStockBalance.upsert({
      where: {
        companyId_branchId_warehouseId_itemId: {
          companyId: target.companyId,
          branchId: target.branchId,
          warehouseId: target.warehouseId,
          itemId: target.itemId,
        },
      },
      create: {
        companyId: target.companyId,
        branchId: target.branchId,
        warehouseId: target.warehouseId,
        itemId: target.itemId,
        quantity: position.quantity,
        value: position.value,
      },
      update: { quantity: position.quantity, value: position.value },
    });
    return position;
  }

  private toPosition(
    quantity: Prisma.Decimal | number | string,
    value: Prisma.Decimal | number | string,
  ): LedgerPosition {
    const q = new Prisma.Decimal(quantity);
    const v = new Prisma.Decimal(value);
    return {
      quantity: q,
      value: v,
      unitCost: q.isZero() ? new Prisma.Decimal(0) : v.div(q).toDecimalPlaces(COST_SCALE),
    };
  }
}
