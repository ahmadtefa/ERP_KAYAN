import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { AuditService } from '../../common/audit/audit.service';
import { ItemRepriceService } from './item-reprice.service';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const CATEGORY = '44444444-4444-4444-8444-444444444401';
const A = '77777777-7777-4777-8777-777777777701';
const B = '77777777-7777-4777-8777-777777777702';
const C = '77777777-7777-4777-8777-777777777703';
const INACTIVE = '77777777-7777-4777-8777-777777777704';
const DELETED = '77777777-7777-4777-8777-777777777705';
const CHEAP = '77777777-7777-4777-8777-777777777706';

const vmReady =
  !!process.env.DATABASE_URL && (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules');

/// The bulk reprice, written to a real database.
///
/// The unit spec beside this file drives the arithmetic and the refusals
/// against a fake client, and a fake client agrees with whatever it is told.
/// These cases run the same service against PostgreSQL, because the promises
/// that matter are about the rows: that only the items in the preview moved,
/// that the price on the shelf is the number the preview showed after the
/// shop's own rounding, that cost, stock and the ledger were not touched, that
/// a preview the world has moved on from is refused before anything is
/// written, and that one impossible price stops the whole batch rather than
/// half of it landing.
(vmReady ? describe : describe.skip)('bulk reprice against PostgreSQL', () => {
  let prisma: PrismaClient;
  let service: ItemRepriceService;

  const priceOf = async (id: string): Promise<string> => {
    const row = await prisma.item.findUniqueOrThrow({ where: { id }, select: { salePrice: true } });
    return row.salePrice.toFixed(4);
  };

  const auditRows = () =>
    prisma.auditLog.findMany({ where: { companyId: COMPANY, entity: 'items' }, orderBy: { createdAt: 'asc' } });

  /// The refusal's own code, read the way the screen reads it: from the body
  /// the exception answers with, not from the exception class.
  const refusal = async (run: () => Promise<unknown>): Promise<string | null> => {
    try {
      await run();
      return null;
    } catch (error) {
      const response = (error as { getResponse?: () => unknown }).getResponse?.();
      const code = (response as { code?: string } | undefined)?.code;
      if (code) return code;
      throw error;
    }
  };

  beforeEach(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await prisma.$executeRawUnsafe(
      `TRUNCATE companies, branches, users, item_categories, items, stock_balances, audit_logs,
                journal_entries, journal_lines, stock_movements CASCADE`,
    );
    for (const statement of [
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${COMPANY}','CO','Company','شركة',now())`,
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BRANCH}','${COMPANY}','B','Branch','فرع',now())`,
      `INSERT INTO users(id,"companyId",username,"fullNameEn","fullNameAr","passwordHash","isActive","isSuperAdmin","tokenVersion","failedLoginCount","createdAt","updatedAt")
         VALUES ('${USER}','${COMPANY}','operator','Operator','مستخدم','x',true,false,0,0,now(),now())`,
      `INSERT INTO item_categories(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${CATEGORY}','${COMPANY}','CAT','Shelf','رف',now())`,
      // Two ordinary items with stock behind them, one with no stock at all
      // (its cost comes from the catalogue price), one switched off, one
      // deleted, and one that is cheap enough for a steep decrease to wipe it.
      `INSERT INTO items(id,"companyId",code,"nameEn","nameAr",unit,"salePrice","purchasePrice","categoryId","isActive","updatedAt") VALUES
         ('${A}','${COMPANY}','A-1','Item A','صنف أ','قطعة',10.0000,6.0000,'${CATEGORY}',true,now()),
         ('${B}','${COMPANY}','B-1','Item B','صنف ب','قطعة',12.3000,5.0000,'${CATEGORY}',true,now()),
         ('${C}','${COMPANY}','C-1','Item C','صنف ج','قطعة',20.0000,2.0000,NULL,true,now()),
         ('${INACTIVE}','${COMPANY}','D-1','Off','مقفول','قطعة',7.0000,3.0000,NULL,false,now()),
         ('${DELETED}','${COMPANY}','E-1','Gone','محذوف','قطعة',8.0000,3.0000,NULL,true,now()),
         ('${CHEAP}','${COMPANY}','F-1','Cheap','رخيص','قطعة',1.0000,0.5000,NULL,true,now())`,
      `UPDATE items SET "deletedAt" = now() WHERE id = '${DELETED}'`,
      `INSERT INTO stock_balances("companyId","branchId","itemId",quantity,value,"updatedAt") VALUES
         ('${COMPANY}','${BRANCH}','${A}',10,60.0000,now()),
         ('${COMPANY}','${BRANCH}','${B}',4,20.0000,now())`,
    ]) {
      await prisma.$executeRawUnsafe(statement);
    }
    service = new ItemRepriceService(
      prisma as never,
      new AuditService(prisma as never),
      // The shop's own rounding step, the same setting the per-item
      // suggestion reads: half a pound.
      { get: async () => ({ salePriceRounding: '0.50' }) } as never,
    );
  });

  afterEach(async () => {
    await prisma.$disconnect();
  });

  it('moves exactly the items the preview showed, to the price the preview showed', async () => {
    const preview = await service.preview(COMPANY, { percent: '10', direction: 'increase', scope: { all: true } });

    // The switched-off item and the deleted one are not part of "everything".
    expect(preview.rows.map((row) => row.code)).toEqual(['A-1', 'B-1', 'C-1', 'F-1']);
    // 10.00 x 1.10 = 11.00; 12.30 x 1.10 = 13.53 -> 13.50 on a half-pound step;
    // 20.00 x 1.10 = 22.00; 1.00 x 1.10 = 1.10 -> 1.00, which is where it
    // already was, so the shop's own step leaves it alone and says so.
    expect(preview.rows.map((row) => row.newPrice)).toEqual(['11.00', '13.50', '22.00', '1.00']);
    expect(preview.rows[3].warnings).toContain('UNCHANGED');
    expect(preview.counts).toEqual({ total: 4, changing: 3, belowCost: 0, unchanged: 1 });

    const applied = await service.apply(COMPANY, USER, {
      percent: '10',
      direction: 'increase',
      scope: { all: true },
      fingerprint: preview.fingerprint,
    });
    expect(applied.changed).toBe(3);
    expect(applied.skipped).toBe(1);
    expect(applied.batchNumber).toMatch(/^RP-\d{8}-[0-9A-F]{6}$/);

    // On the shelf: the rounded numbers, exactly.
    expect(await priceOf(A)).toBe('11.0000');
    expect(await priceOf(B)).toBe('13.5000');
    expect(await priceOf(C)).toBe('22.0000');
    // The one the rounding left where it was is still where it was.
    expect(await priceOf(CHEAP)).toBe('1.0000');
    // Untouched: the switched-off item, the deleted one, and every cost.
    expect(await priceOf(INACTIVE)).toBe('7.0000');
    expect(await priceOf(DELETED)).toBe('8.0000');
    const costs = await prisma.item.findMany({
      where: { companyId: COMPANY },
      select: { code: true, purchasePrice: true },
      orderBy: { code: 'asc' },
    });
    expect(costs.map((row) => [row.code, row.purchasePrice?.toFixed(4) ?? null])).toEqual([
      ['A-1', '6.0000'],
      ['B-1', '5.0000'],
      ['C-1', '2.0000'],
      ['D-1', '3.0000'],
      ['E-1', '3.0000'],
      ['F-1', '0.5000'],
    ]);
    // And nothing else moved: no stock, no ledger, no movement.
    const balances = await prisma.stockBalance.findMany({
      where: { companyId: COMPANY },
      select: { itemId: true, quantity: true, value: true },
      orderBy: { itemId: 'asc' },
    });
    expect(balances.map((row) => [row.itemId, row.quantity.toFixed(4), row.value.toFixed(4)])).toEqual([
      [A, '10.0000', '60.0000'],
      [B, '4.0000', '20.0000'],
    ]);
    expect(await prisma.journalEntry.count({ where: { companyId: COMPANY } })).toBe(0);
    expect(await prisma.stockMovement.count({ where: { companyId: COMPANY } })).toBe(0);
  });

  it('changes only the chosen items when the scope is a selection', async () => {
    const preview = await service.preview(COMPANY, {
      percent: '25',
      direction: 'increase',
      scope: { itemIds: [B] },
    });
    expect(preview.rows.map((row) => row.code)).toEqual(['B-1']);
    expect(preview.rows[0].newPrice).toBe('15.50'); // 12.30 x 1.25 = 15.375 -> 15.50

    const applied = await service.apply(COMPANY, USER, {
      percent: '25',
      direction: 'increase',
      scope: { itemIds: [B] },
      fingerprint: preview.fingerprint,
    });
    expect(applied.changed).toBe(1);
    expect(await priceOf(B)).toBe('15.5000');
    expect(await priceOf(A)).toBe('10.0000');
    expect(await priceOf(C)).toBe('20.0000');
  });

  it('refuses a preview the world has moved on from, before writing anything', async () => {
    const preview = await service.preview(COMPANY, { percent: '10', direction: 'increase', scope: { all: true } });
    // Somebody edits an item in another window between the preview and the
    // press: the numbers on the screen are no longer the numbers on the shelf.
    await prisma.$executeRawUnsafe(`UPDATE items SET "salePrice" = 15.0000 WHERE id = '${A}'`);

    expect(await refusal(() => service.apply(COMPANY, USER, {
      percent: '10',
      direction: 'increase',
      scope: { all: true },
      fingerprint: preview.fingerprint,
    }))).toBe('REPRICE_PREVIEW_STALE');

    // Nothing was written by the refused pass: the other items keep their
    // prices, the edited one keeps the value the other window gave it, and no
    // audit entry claims a pass happened.
    expect(await priceOf(A)).toBe('15.0000');
    expect(await priceOf(B)).toBe('12.3000');
    expect(await priceOf(C)).toBe('20.0000');
    expect(await auditRows()).toHaveLength(0);
  });

  it('leaves an audit entry per moved item with the old price, the new price and the batch', async () => {
    const preview = await service.preview(COMPANY, { percent: '10', direction: 'increase', scope: { all: true } });
    const applied = await service.apply(COMPANY, USER, {
      percent: '10',
      direction: 'increase',
      scope: { all: true },
      fingerprint: preview.fingerprint,
    });

    const rows = await auditRows();
    // Three moved, so three entries: the item the rounding left alone is not
    // recorded as having been repriced.
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.action)).toEqual(['UPDATE', 'UPDATE', 'UPDATE']);
    expect(rows.map((row) => row.userId)).toEqual([USER, USER, USER]);
    const byItem = rows.map((row) => ({
      id: row.entityId,
      before: (row.beforeJson as { salePrice: string }).salePrice,
      after: (row.afterJson as { salePrice: string; batchNumber: string; percent: string; direction: string })
        .salePrice,
      batch: (row.afterJson as { batchNumber: string }).batchNumber,
      percent: (row.afterJson as { percent: string }).percent,
      direction: (row.afterJson as { direction: string }).direction,
    }));
    expect(byItem).toEqual([
      { id: A, before: '10.0000', after: '11.0000', batch: applied.batchNumber, percent: '10.00', direction: 'increase' },
      { id: B, before: '12.3000', after: '13.5000', batch: applied.batchNumber, percent: '10.00', direction: 'increase' },
      { id: C, before: '20.0000', after: '22.0000', batch: applied.batchNumber, percent: '10.00', direction: 'increase' },
    ]);
    expect(byItem.some((row) => row.id === CHEAP)).toBe(false);
    // The item that was not in the preview has no entry at all.
    expect(byItem.some((row) => row.id === INACTIVE || row.id === DELETED)).toBe(false);
  });

  it('refuses the whole batch when one item would land on zero, and writes nothing', async () => {
    const scope = { itemIds: [A, CHEAP] };
    const preview = await service.preview(COMPANY, { percent: '90', direction: 'decrease', scope });
    // 10.00 x 0.10 = 1.00 survives; 1.00 x 0.10 = 0.10 rounds to 0.00 on a
    // half-pound step, which a sale cannot use.
    expect(preview.rows.map((row) => [row.code, row.newPrice])).toEqual([
      ['A-1', '1.00'],
      ['F-1', '0.00'],
    ]);
    expect(preview.rows[1].warnings).toContain('NOT_POSITIVE');

    expect(await refusal(() => service.apply(COMPANY, USER, {
      percent: '90',
      direction: 'decrease',
      scope,
      fingerprint: preview.fingerprint,
    }))).toBe('REPRICE_NOT_POSITIVE');

    // Not a partial pass: the item that would have been fine did not move.
    expect(await priceOf(A)).toBe('10.0000');
    expect(await priceOf(CHEAP)).toBe('1.0000');
    expect(await auditRows()).toHaveLength(0);
  });
});
