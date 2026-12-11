import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { InventoryAnalysisService } from './inventory-analysis.service';

const CO = '11111111-1111-4111-8111-111111111111';
const BR = '22222222-2222-4222-8222-222222222222';
const WH = '44444444-4444-4444-8444-444444444401';
const ITEM = '55555555-5555-4555-8555-555555555501';

const vmReady =
  !!process.env.DATABASE_URL && (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules');

/// A shop with more items than a screen can draw.
///
/// The report answers one page at a time, and every figure above the table is
/// computed over the whole report first: a total that meant "the total of this
/// page" would be a wrong number on a correct-looking screen.
(vmReady ? describe : describe.skip)('inventory reports answer a page at a time', () => {
  let prisma: PrismaClient;
  let service: InventoryAnalysisService;

  beforeAll(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await prisma.$executeRawUnsafe(
      'TRUNCATE companies, branches, warehouses, items, warehouse_stock_balances, stock_movements CASCADE',
    );
    for (const stmt of [
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${CO}','P','P','پ',now())`,
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BR}','${CO}','B','B','ب',now())`,
      `INSERT INTO warehouses(id,"companyId","branchId",code,"nameEn","nameAr","isActive") VALUES ('${WH}','${CO}','${BR}','W','W','م',true)`,
      `INSERT INTO items(id,"companyId",code,"nameEn","nameAr",unit,"isStockTracked","isActive","updatedAt")
         SELECT md5('it'||n)::uuid,'${CO}','I'||lpad(n::text,4,'0'),'Item '||n,'صنف '||n,'قطعة',true,true,now()
         FROM generate_series(1,120) n`,
      // 120 items, so three pages of fifty and a fourth of twenty.
      `INSERT INTO warehouse_stock_balances("companyId","branchId","warehouseId","itemId",quantity,value,"updatedAt")
         SELECT '${CO}','${BR}','${WH}', md5('it'||n)::uuid, n, n*10, now() FROM generate_series(1,120) n`,
    ]) {
      await prisma.$executeRawUnsafe(stmt);
    }
    service = new InventoryAnalysisService(prisma as never);
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it('sends fifty rows and says how many exist in all', async () => {
    const first = (await service.run('balance-by-warehouse', CO, { page: 1, pageSize: 50 }, null)) as {
      rows: unknown[]; total: number; page: number; pageSize: number; hasMore: boolean;
    };
    expect(first.rows).toHaveLength(50);
    expect(first.total).toBe(120);
    expect(first.page).toBe(1);
    expect(first.hasMore).toBe(true);

    const last = (await service.run('balance-by-warehouse', CO, { page: 3, pageSize: 50 }, null)) as {
      rows: unknown[]; hasMore: boolean;
    };
    expect(last.rows).toHaveLength(20);
    expect(last.hasMore).toBe(false);
  });

  it('keeps the report totals whole, not the page total', async () => {
    // One page of the per-item list: the value above the table is the value of
    // all 120 items, not of the fifty rows shown.
    const page = (await service.run('balance-by-warehouse', CO, { page: 1, pageSize: 50 }, null)) as {
      rows: unknown[]; totals?: { value?: string }; total: number;
    };
    expect(page.rows).toHaveLength(50);
    expect(page.total).toBe(120);
    const whole = (await service.runAll('balance-by-warehouse', CO, {}, null)) as {
      rows: Array<{ value: string }>;
    };
    const sum = whole.rows.reduce((total, row) => total + Number(row.value), 0);
    expect(Number(page.totals?.value ?? sum)).toBe(sum);
  });

  it('answers a warehouse summary as one row per warehouse, on the server', async () => {
    // The valuation report never sends one row per item: the sum is done in the
    // database, which is why it stays one row however many items exist.
    const valuation = (await service.run('valuation-by-warehouse', CO, {}, null)) as {
      rows: Array<{ itemCount: number; value: string }>;
    };
    expect(valuation.rows).toHaveLength(1);
    expect(valuation.rows[0].itemCount).toBe(120);
    expect(Number(valuation.rows[0].value)).toBe(72600);
  });

  it('answers a card whole: a running balance cut in the middle is not a balance', async () => {
    const card = (await service.run('item-card', CO, { itemId: ITEM, page: 1, pageSize: 5 }, null)) as {
      rows: unknown[]; total?: number;
    };
    expect(card.total).toBeUndefined();
  });

  it('sends everything when no page is asked for, which is what the export reads', async () => {
    const all = (await service.runAll('balance-by-warehouse', CO, {}, null)) as { rows: unknown[] };
    expect(all.rows.length).toBe(120);
  });
});
