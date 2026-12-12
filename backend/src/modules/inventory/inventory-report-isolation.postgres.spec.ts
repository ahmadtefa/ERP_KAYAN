import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { InventoryAnalysisService } from './inventory-analysis.service';

const CO1 = '11111111-1111-4111-8111-111111111111';
const CO2 = '99999999-9999-4999-8999-999999999999';
const BR1 = '22222222-2222-4222-8222-222222222222';
const BR2 = '88888888-8888-4888-8888-888888888888';
const WH1 = '44444444-4444-4444-8444-444444444401';
const WH2 = '77777777-7777-4777-8777-777777777701';
const ITEM1 = '55555555-5555-4555-8555-555555555501';
const ITEM2 = '55555555-5555-4555-8555-555555555502';

const vmReady =
  !!process.env.DATABASE_URL && (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules');

/// One item code, two companies.
///
/// The code is the same in both shops on purpose: a report that joins on the
/// code instead of the company would answer company one with company two's
/// movements, and the two figures are far apart so a leak cannot be mistaken
/// for a rounding difference.
(vmReady ? describe : describe.skip)('a report answers for one company only', () => {
  let prisma: PrismaClient;
  let service: InventoryAnalysisService;

  beforeAll(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await prisma.$executeRawUnsafe(
      'TRUNCATE companies, branches, warehouses, items, warehouse_stock_balances, stock_movements CASCADE',
    );
    // One company per installation is the rule unless the multi-company switch
    // is on, and a second company is the whole point of this test. The switch
    // is a row no API writes; a test may set it.
    await prisma.$executeRawUnsafe(
      `INSERT INTO installation_flags(key, enabled) VALUES ('multi_company', true)
       ON CONFLICT (key) DO UPDATE SET enabled = true`,
    );
    for (const stmt of [
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES
         ('${CO1}','P1','First','الأولى',now()), ('${CO2}','P2','Second','التانية',now())`,
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES
         ('${BR1}','${CO1}','B1','B1','ب١',now()), ('${BR2}','${CO2}','B2','B2','ب٢',now())`,
      `INSERT INTO warehouses(id,"companyId","branchId",code,"nameEn","nameAr","isActive") VALUES
         ('${WH1}','${CO1}','${BR1}','W1','Store one','مخزن ١',true),
         ('${WH2}','${CO2}','${BR2}','W2','Store two','مخزن ٢',true)`,
      // The same code 1001 in both companies: 10 + 2 in, 2 out for the first;
      // 5 in and 6 out for the second.
      `INSERT INTO items(id,"companyId",code,"nameEn","nameAr",unit,"isStockTracked","isActive","updatedAt") VALUES
         ('${ITEM1}','${CO1}','1001','Item one','صنف ١','قطعة',true,true,now()),
         ('${ITEM2}','${CO2}','1001','Item two','صنف ٢','قطعة',true,true,now())`,
      `INSERT INTO stock_movements(id,"companyId","branchId","itemId","warehouseId","movementDate",direction,quantity,"unitCost","totalCost","referenceType","referenceNumber","createdAt") VALUES
         (gen_random_uuid(),'${CO1}','${BR1}','${ITEM1}','${WH1}','2026-12-01','IN',10,60,600,'PURCHASE_INVOICE','PI-1-0001',now()),
         (gen_random_uuid(),'${CO1}','${BR1}','${ITEM1}','${WH1}','2026-12-06','OUT',2,60,120,'SALES_INVOICE','SI-1-0001',now()),
         (gen_random_uuid(),'${CO1}','${BR1}','${ITEM1}','${WH1}','2026-12-06','IN',2,60,120,'SALES_RETURN','SR-1-0001',now()),
         (gen_random_uuid(),'${CO2}','${BR2}','${ITEM2}','${WH2}','2026-12-06','IN',5,30,150,'PURCHASE_INVOICE','PI-2-0001',now()),
         (gen_random_uuid(),'${CO2}','${BR2}','${ITEM2}','${WH2}','2026-12-06','OUT',6,30,180,'SALES_INVOICE','SI-2-0001',now())`,
      `INSERT INTO warehouse_stock_balances("companyId","branchId","warehouseId","itemId",quantity,value,"updatedAt") VALUES
         ('${CO1}','${BR1}','${WH1}','${ITEM1}',10,600,now()),
         ('${CO2}','${BR2}','${WH2}','${ITEM2}',29,870,now())`,
    ]) {
      await prisma.$executeRawUnsafe(stmt);
    }
    service = new InventoryAnalysisService(prisma as never);
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it('answers the first company with its own movements, not the second company of the same code', async () => {
    const report = (await service.run(
      'item-movement',
      CO1,
      { itemId: ITEM1, from: '2026-12-01', to: '2026-12-31' },
      null,
    )) as { rows: Array<{ reference: string; quantity: string }>; rowCount: number };
    expect(report.rowCount).toBe(3);
    const references = report.rows.map((row) => row.reference);
    // Two movements share a day, so the order within the day is not the claim;
    // which shop's documents appear is.
    expect([...references].sort()).toEqual(['PI-1-0001', 'SI-1-0001', 'SR-1-0001']);
    expect(references.some((reference) => reference.includes('-2-'))).toBe(false);
    // 10 + 2 in and 2 out leaves ten, not the 29 the other shop holds.
    const balance = (await service.run('balance-by-warehouse', CO1, {}, null)) as {
      rows: Array<{ itemCode: string; quantity: string }>;
    };
    expect(balance.rows).toHaveLength(1);
    expect(balance.rows[0]).toMatchObject({ itemCode: '1001', quantity: '10.0000' });
  });

  it('answers the second company with its own movements', async () => {
    const report = (await service.run(
      'item-movement',
      CO2,
      { itemId: ITEM2, from: '2026-12-01', to: '2026-12-31' },
      null,
    )) as { rows: Array<{ reference: string }>; rowCount: number };
    expect(report.rowCount).toBe(2);
    expect(report.rows.map((row) => row.reference).sort()).toEqual(['PI-2-0001', 'SI-2-0001']);
  });

  it('does not let one company read the other company item by its id', async () => {
    // The id is company two's; asking as company one must find nothing rather
    // than serve the other shop's card.
    const report = (await service.run(
      'item-card',
      CO1,
      { itemId: ITEM2, from: '2026-12-01', to: '2026-12-31' },
      null,
    )) as { rows: unknown[]; rowCount: number };
    expect(report.rowCount).toBe(0);
    expect(report.rows).toEqual([]);
  });

  it('answers a period with no movements with nothing, not with an error', async () => {
    const report = (await service.run(
      'item-movement',
      CO1,
      { itemId: ITEM1, from: '2027-06-01', to: '2027-06-30' },
      null,
    )) as { rows: unknown[]; rowCount: number };
    expect(report.rowCount).toBe(0);
    expect(report.rows).toEqual([]);

    const idle = (await service.run('slow-moving', CO1, { days: 1 }, null)) as {
      rows: Array<{ quantity: string }>;
      totals?: { value?: string };
    };
    // The item did move, so a one-day window over a December shop is a period
    // with nothing in it rather than a report that fails.
    expect(Array.isArray(idle.rows)).toBe(true);
  });
});
