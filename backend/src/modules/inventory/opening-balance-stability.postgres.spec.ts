import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { InventoryAnalysisService } from './inventory-analysis.service';

const CO = '11111111-1111-4111-8111-111111111111';
const BR = '22222222-2222-4222-8222-222222222222';
const WH = '44444444-4444-4444-8444-444444444401';
const ITEM = '55555555-5555-4555-8555-555555555501';

const vmReady =
  !!process.env.DATABASE_URL && (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules');

/// The opening balance a card starts from.
///
/// It is not a figure the card may invent: it is everything that happened
/// before the first day of the window, and nothing inside it. A card whose
/// opening drifts - by reading a balance table that lags, by counting a
/// movement twice, by taking the day's own movements as opening - shows a
/// closing figure that is wrong for a reason nobody can see on the screen.
///
/// The item here moves before the window (ten in at 60), on the first day of
/// the window (four out) and after it (six in), so every one of those
/// boundaries can be told apart from the others.
(vmReady ? describe : describe.skip)('the opening balance a card starts from', () => {
  let prisma: PrismaClient;
  let service: InventoryAnalysisService;

  const card = async (from: string, to: string) =>
    (await service.run('item-card', CO, { itemId: ITEM, from, to }, null)) as {
      opening: { quantity: string; value: string };
      closing: { quantity: string; value: string };
      rows: Array<{ date: string; direction: string; quantityIn: string; quantityOut: string }>;
      rowCount: number;
    };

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
         VALUES ('${ITEM}','${CO}','I-1','Item','صنف','قطعة',true,true,now())`,
      // Before the window: ten in at 60. Inside it: four out at 60. After it:
      // six in at 60.
      `INSERT INTO stock_movements(id,"companyId","branchId","itemId","warehouseId","movementDate",direction,quantity,"unitCost","totalCost","referenceType","referenceNumber","createdAt")
         VALUES (gen_random_uuid(),'${CO}','${BR}','${ITEM}','${WH}','2026-11-20','IN',10,60,600,'PURCHASE_INVOICE','PI-BEFORE',now()),
                (gen_random_uuid(),'${CO}','${BR}','${ITEM}','${WH}','2026-12-02','OUT',4,60,240,'SALES_INVOICE','SI-INSIDE',now()),
                (gen_random_uuid(),'${CO}','${BR}','${ITEM}','${WH}','2027-01-05','IN',6,60,360,'PURCHASE_INVOICE','PI-AFTER',now())`,
      `INSERT INTO warehouse_stock_balances("companyId","branchId","warehouseId","itemId",quantity,value,"updatedAt")
         VALUES ('${CO}','${BR}','${WH}','${ITEM}',12,720,now())`,
    ]) {
      await prisma.$executeRawUnsafe(stmt);
    }
    service = new InventoryAnalysisService(prisma as never);
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it('is everything before the first day, not a figure read from a balance table', async () => {
    const december = await card('2026-12-01', '2026-12-31');
    expect(december.opening).toEqual({ quantity: '10.0000', value: '600.0000' });
    // One movement inside the window, and the closing is opening minus it.
    expect(december.rowCount).toBe(1);
    expect(december.closing).toEqual({ quantity: '6.0000', value: '360.0000' });
  });

  it('does not move when the same card is asked for twice', async () => {
    const first = await card('2026-12-01', '2026-12-31');
    const second = await card('2026-12-01', '2026-12-31');
    expect(second.opening).toEqual(first.opening);
    expect(second.closing).toEqual(first.closing);
    expect(second.rowCount).toBe(first.rowCount);
  });

  it('does not move when only the end of the period changes', async () => {
    const short = await card('2026-12-01', '2026-12-05');
    const long = await card('2026-12-01', '2026-12-31');
    expect(short.opening).toEqual(long.opening);
    // The January receipt is outside both periods, so both close on the same
    // six: changing the end of the window cannot change where it started.
    expect(short.closing).toEqual({ quantity: '6.0000', value: '360.0000' });
    expect(long.closing).toEqual({ quantity: '6.0000', value: '360.0000' });
  });

  it('moves by exactly the movements that fall before a later start', async () => {
    const fromFirst = await card('2026-12-01', '2026-12-31');
    // Starting after the four that left the shelf puts them into the opening.
    const fromLater = await card('2026-12-10', '2026-12-31');
    expect(fromLater.opening).toEqual({ quantity: '6.0000', value: '360.0000' });
    const moved =
      Number(fromFirst.opening.quantity) - Number(fromLater.opening.quantity);
    expect(moved).toBe(4);
  });

  it('agrees with the movements the card lists, line by line', async () => {
    const report = await card('2026-12-01', '2026-12-31');
    const ins = report.rows.reduce((sum, row) => sum + Number(row.quantityIn), 0);
    const outs = report.rows.reduce((sum, row) => sum + Number(row.quantityOut), 0);
    expect(Number(report.closing.quantity)).toBeCloseTo(
      Number(report.opening.quantity) + ins - outs,
      4,
    );
  });
});
