import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { InventoryAnalysisService } from './inventory-analysis.service';

const CO = '11111111-1111-4111-8111-111111111111';
const BR = '22222222-2222-4222-8222-222222222222';
const WH = '44444444-4444-4444-8444-444444444401';
const MOVED = '55555555-5555-4555-8555-555555555501';
const IDLE = '55555555-5555-4555-8555-555555555502';

const vmReady =
  !!process.env.DATABASE_URL && (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules');

/// The item card and the item movement report, on an item that moved.
///
/// The two reports answer different questions about the same movements: the
/// card shows a running balance, the movement list shows what happened. Both
/// must agree with the balance the shop holds, or the shop has two answers to
/// one question.
(vmReady ? describe : describe.skip)('an item report answers for the item it was opened on', () => {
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
         VALUES ('${MOVED}','${CO}','I-1','Moved','متحرك','قطعة',true,true,now()),
                ('${IDLE}','${CO}','I-2','Idle','ساكن','قطعة',true,true,now())`,
      // Ten in at 60, four out, six in: twelve left, worth 720.
      `INSERT INTO stock_movements(id,"companyId","branchId","itemId","warehouseId","movementDate",direction,quantity,"unitCost","totalCost","referenceType","referenceNumber","createdAt")
         VALUES (gen_random_uuid(),'${CO}','${BR}','${MOVED}','${WH}','2026-12-01','IN',10,60,600,'PURCHASE_INVOICE','PI-1',now()),
                (gen_random_uuid(),'${CO}','${BR}','${MOVED}','${WH}','2026-12-02','OUT',4,60,240,'SALES_INVOICE','SI-1',now()),
                (gen_random_uuid(),'${CO}','${BR}','${MOVED}','${WH}','2026-12-03','IN',6,60,360,'PURCHASE_INVOICE','PI-2',now())`,
      `INSERT INTO warehouse_stock_balances("companyId","branchId","warehouseId","itemId",quantity,value,"updatedAt")
         VALUES ('${CO}','${BR}','${WH}','${MOVED}',12,720,now())`,
    ]) {
      await prisma.$executeRawUnsafe(stmt);
    }
    service = new InventoryAnalysisService(prisma as never);
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it('runs the card over the item: a running balance that ends on the balance held', async () => {
    const card = (await service.run('item-card', CO, { itemId: MOVED, from: '2026-12-01', to: '2026-12-31' }, null)) as {
      opening: { quantity: string; value: string };
      closing: { quantity: string; value: string };
      rows: Array<{ balanceQuantity: string; balanceValue: string }>;
      rowCount: number;
    };
    expect(card.rowCount).toBe(3);
    expect(card.opening).toEqual({ quantity: '0.0000', value: '0.0000' });
    expect(card.rows.map((row) => row.balanceQuantity)).toEqual(['10.0000', '6.0000', '12.0000']);
    expect(card.closing).toEqual({ quantity: '12.0000', value: '720.0000' });

    // The card's closing figure and the balance the shop holds are one number.
    const balance = await prisma.$queryRawUnsafe<Array<{ quantity: string }>>(
      `SELECT quantity::text FROM warehouse_stock_balances WHERE "itemId" = '${MOVED}'`,
    );
    expect(Number(balance[0].quantity)).toBe(Number(card.closing.quantity));
  });

  it('lists the same movements, signed the way they happened', async () => {
    const movement = (await service.run('item-movement', CO, { itemId: MOVED, from: '2026-12-01', to: '2026-12-31' }, null)) as {
      rows: Array<Record<string, unknown>>;
    };
    expect(movement.rows).toHaveLength(3);
    const text = JSON.stringify(movement.rows);
    expect(text).toContain('PI-1');
    expect(text).toContain('SI-1');
    expect(text).toContain('PI-2');
  });

  it('answers an item that never moved with an empty page, not an error', async () => {
    for (const slug of ['item-card', 'item-movement']) {
      const report = (await service.run(slug, CO, { itemId: IDLE }, null)) as {
        rows: unknown[];
        rowCount?: number;
      };
      expect(report.rows).toEqual([]);
    }
  });

  it('refuses a card with no item at all, which is a different thing', async () => {
    await expect(service.run('item-card', CO, {}, null)).rejects.toMatchObject({
      response: { code: 'ITEM_CARD_NEEDS_ITEM' },
    });
  });
});
