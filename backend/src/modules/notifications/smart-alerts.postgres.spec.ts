import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { CompanySettingsService } from '../../common/settings/company-settings.module';
import { NotificationsService } from './notifications.service';
import { SmartAlertsService } from './smart-alerts.service';
import {
  NEGATIVE_STOCK,
  PURCHASE_PRICE_UP,
  STAGNANT_STOCK,
  UNUSUAL_DISCOUNT,
} from './notification-kinds';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const CUSTOMER = '55555555-5555-4555-8555-555555555555';
const SUPPLIER = '66666666-6666-4666-8666-666666666666';
const ITEM_B = '77777777-7777-4777-8777-777777777701';
const ITEM_TA = '77777777-7777-4777-8777-777777777702';
const ITEM_YA = '77777777-7777-4777-8777-777777777703';
const ITEM_D = '77777777-7777-4777-8777-777777777704';
const ITEM_H = '77777777-7777-4777-8777-777777777705';
const ITEM_FIRST = '77777777-7777-4777-8777-777777777706';

const vmReady =
  !!process.env.DATABASE_URL &&
  (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules');

/// The four smart alerts against a real database: the worked examples from the
/// specification, and the states it says must stay quiet.
(vmReady ? describe : describe.skip)('smart alerts (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let service: SmartAlertsService;

  beforeEach(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await prisma.$executeRawUnsafe('TRUNCATE companies CASCADE');
    for (const stmt of [
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${COMPANY}','CO','Company','شركة',now())`,
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BRANCH}','${COMPANY}','B1','Branch 1','فرع تجريبي 1',now())`,
      `INSERT INTO users(id,"companyId",username,"fullNameEn","fullNameAr","passwordHash","updatedAt") VALUES ('${USER}','${COMPANY}','u','U','م','x',now())`,
      `INSERT INTO customers(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${CUSTOMER}','${COMPANY}','C1','Buyer','مشتري',now())`,
      `INSERT INTO suppliers(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${SUPPLIER}','${COMPANY}','S1','Vendor','مورد',now())`,
      `INSERT INTO items(id,"companyId",code,"nameEn","nameAr",unit,"isStockTracked","isActive","salePrice","purchasePrice","createdAt","updatedAt")
         VALUES ('${ITEM_B}','${COMPANY}','ب','Item B','صنف تجريبي ب','علبة',true,true,0,0,'2026-01-01',now()),
                ('${ITEM_TA}','${COMPANY}','ط','Item Ta','صنف تجريبي ط','علبة',true,true,0,0,'2026-01-01',now()),
                ('${ITEM_YA}','${COMPANY}','ي','Item Ya','صنف تجريبي ي','علبة',true,true,0,0,'2026-01-01',now()),
                ('${ITEM_D}','${COMPANY}','د','Item D','صنف تجريبي د','علبة',true,true,0,0,'2026-01-01',now()),
                ('${ITEM_H}','${COMPANY}','هـ','Item H','صنف تجريبي هـ','علبة',true,true,0,0,'2026-01-01',now()),
                ('${ITEM_FIRST}','${COMPANY}','و','Item W','صنف تجريبي و','علبة',true,true,0,0,'2026-01-01',now())`,
    ]) {
      await prisma.$executeRawUnsafe(stmt);
    }
    const notifications = new NotificationsService(
      prisma as never,
      new CompanySettingsService(prisma as never, { record: async () => undefined } as never),
    );
    service = new SmartAlertsService(
      prisma as never,
      notifications,
      new CompanySettingsService(prisma as never, { record: async () => undefined } as never),
    );
  });

  afterEach(async () => { await prisma.$disconnect(); });

  const sale = async (
    date: string,
    lines: { itemId: string; quantity: string; unitPrice: string; discountAmount?: string }[],
    discountAmount = '0',
  ) => {
    const id = `88888888-8888-4888-8888-${String(Math.random()).slice(2, 14)}`;
    await prisma.$executeRawUnsafe(
      `INSERT INTO sales_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","customerId",status,"documentType","discountAmount","updatedAt")
       VALUES ('${id}','${COMPANY}','${BRANCH}','SI-${id.slice(-6)}','${date}','${CUSTOMER}','POSTED','INVOICE',${discountAmount},now())`,
    );
    let n = 0;
    for (const line of lines) {
      n += 1;
      await prisma.$executeRawUnsafe(
        `INSERT INTO sales_invoice_lines(id,"invoiceId","lineNumber","itemId",description,quantity,"unitPrice","taxRate","taxAmount","lineTotal","discountAmount")
         VALUES (gen_random_uuid(),'${id}',${n},'${line.itemId}','line',${line.quantity},${line.unitPrice},14,0,0,${line.discountAmount ?? '0'})`,
      );
    }
  };

  const purchase = async (date: string, itemId: string, unitPrice: string) => {
    const id = `99999999-9999-4999-8999-${String(Math.random()).slice(2, 14)}`;
    await prisma.$executeRawUnsafe(
      `INSERT INTO purchase_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","supplierId",status,"updatedAt")
       VALUES ('${id}','${COMPANY}','${BRANCH}','PI-${id.slice(-6)}','${date}','${SUPPLIER}','POSTED',now())`,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO purchase_invoice_lines(id,"invoiceId","lineNumber","itemId",description,quantity,"unitPrice","taxRate","taxAmount","lineTotal")
       VALUES (gen_random_uuid(),'${id}',1,'${itemId}','line',1,${unitPrice},14,0,0)`,
    );
  };

  const balance = async (itemId: string, quantity: string) => {
    await prisma.$executeRawUnsafe(
      `INSERT INTO stock_balances("companyId","branchId","itemId",quantity,value,"updatedAt")
       VALUES ('${COMPANY}','${BRANCH}','${itemId}',${quantity},0,now())`,
    );
  };

  /// A negative balance the way a legacy row has it: the guard constraint is
  /// NOT VALID, so a row written before it existed can still hold less than
  /// nothing. The constraint is dropped only for this insert and put back the
  /// same way, so the rest of the database keeps its guard.
  const negativeBalance = async (itemId: string, quantity: string) => {
    await prisma.$executeRawUnsafe(
      'ALTER TABLE stock_balances DROP CONSTRAINT IF EXISTS stock_balances_quantity_nonnegative',
    );
    try {
      await prisma.$executeRawUnsafe(
        `INSERT INTO stock_balances("companyId","branchId","itemId",quantity,value,"updatedAt")
         VALUES ('${COMPANY}','${BRANCH}','${itemId}',${quantity},0,now())`,
      );
    } finally {
      await prisma.$executeRawUnsafe(
        'ALTER TABLE stock_balances ADD CONSTRAINT stock_balances_quantity_nonnegative CHECK (quantity >= 0) NOT VALID',
      );
    }
  };

  /// A real market movement: the idle clock only follows a sale.
  const movement = async (itemId: string, date: string, referenceType = 'SALES_INVOICE') => {
    await prisma.$executeRawUnsafe(
      `INSERT INTO stock_movements(id,"companyId","branchId","itemId","movementDate",direction,quantity,"unitCost","totalCost","referenceType")
       VALUES (gen_random_uuid(),'${COMPANY}','${BRANCH}','${itemId}','${date}','IN',1,1,1,'${referenceType}')`,
    );
  };

  const raised = async (type: string) => {
    const rows = await prisma.notification.findMany({
      where: { companyId: COMPANY, type },
      select: { id: true, titleAr: true, bodyAr: true, raisedCount: true, entityId: true },
      orderBy: { titleAr: 'asc' },
    });
    return rows;
  };

  it('raises a purchase price that went up, with the difference and the percentage', async () => {
    await purchase('2026-11-01', ITEM_B, '18.00');
    await purchase('2026-12-06', ITEM_B, '21.50');

    const counts = await service.scan(COMPANY, '2026-12-08');
    expect(counts.purchasePriceUp).toBe(1);
    const rows = await raised(PURCHASE_PRICE_UP);
    expect(rows).toHaveLength(1);
    expect(rows[0].bodyAr).toContain('3.50');
    expect(rows[0].bodyAr).toContain('19.44');
  });

  it('stays quiet on a first purchase, and on a price that did not rise', async () => {
    await purchase('2026-12-06', ITEM_FIRST, '50.00');
    await purchase('2026-11-01', ITEM_B, '18.00');
    await purchase('2026-12-06', ITEM_B, '18.00');

    const counts = await service.scan(COMPANY, '2026-12-08');
    expect(counts.purchasePriceUp).toBe(0);
    expect(await raised(PURCHASE_PRICE_UP)).toHaveLength(0);
  });

  it('raises an invoice discount above the company limit, against the total before discount', async () => {
    // 480.00 before discount, 145.00 taken off: 30.21%.
    await sale('2026-12-06', [
      { itemId: ITEM_TA, quantity: '12', unitPrice: '40' },
    ], '145');

    const counts = await service.scan(COMPANY, '2026-12-08');
    expect(counts.unusualDiscount).toBe(1);
    const rows = await raised(UNUSUAL_DISCOUNT);
    expect(rows).toHaveLength(1);
    expect(rows[0].bodyAr).toContain('30.21');
  });

  it('raises a sale price a tenth below the item average, and not one just under it', async () => {
    // ط: average 25.00 (two earlier sales), sold at 22.00 -> 12.00%.
    await sale('2026-11-10', [{ itemId: ITEM_TA, quantity: '1', unitPrice: '25' }]);
    await sale('2026-11-20', [{ itemId: ITEM_TA, quantity: '1', unitPrice: '25' }]);
    await sale('2026-12-06', [{ itemId: ITEM_TA, quantity: '1', unitPrice: '22' }]);
    // ي: average 20.00, sold at 18.50 -> 7.50%, under the limit.
    await sale('2026-11-10', [{ itemId: ITEM_YA, quantity: '1', unitPrice: '20' }]);
    await sale('2026-12-06', [{ itemId: ITEM_YA, quantity: '1', unitPrice: '18.50' }]);

    await service.scan(COMPANY, '2026-12-08');
    const rows = await raised(UNUSUAL_DISCOUNT);
    const priceAlerts = rows.filter((row) => row.titleAr.includes('متوسط'));
    expect(priceAlerts).toHaveLength(1);
    expect(priceAlerts[0].titleAr).toContain('ط');
    expect(priceAlerts[0].bodyAr).toContain('12.00');
  });

  it('raises a negative balance with the negative number shown as it is', async () => {
    await negativeBalance(ITEM_D, '-2');

    const counts = await service.scan(COMPANY, '2026-12-08');
    expect(counts.negativeStock).toBe(1);
    const rows = await raised(NEGATIVE_STOCK);
    expect(rows).toHaveLength(1);
    expect(rows[0].bodyAr).toContain('-2.00');
  });

  it('raises an item whose stock has not moved for the company stagnant days', async () => {
    await balance(ITEM_H, '5');
    await movement(ITEM_H, '2026-08-20');

    const counts = await service.scan(COMPANY, '2026-12-08');
    expect(counts.stagnantStock).toBe(1);
    const rows = await raised(STAGNANT_STOCK);
    expect(rows).toHaveLength(1);
    expect(rows[0].bodyAr).toContain('110');
    expect(rows[0].bodyAr).toContain('2026-08-20');
  });

  it('does not let an internal document reset the idle clock', async () => {
    await balance(ITEM_FIRST, '5');
    await movement(ITEM_FIRST, '2026-01-05');
    // A stock adjustment in December is the company correcting its own goods,
    // not a sale: the item is still idle from January.
    await movement(ITEM_FIRST, '2026-12-01', 'STOCK_ADJUSTMENT');

    const counts = await service.scan(COMPANY, '2026-12-08');
    expect(counts.stagnantStock).toBe(1);
    const bodies = (await raised(STAGNANT_STOCK)).map((row) => row.bodyAr).join('\n');
    expect(bodies).toContain('2026-01-05');
    expect(bodies).not.toContain('2026-12-01');
  });

  it('raises nothing when the master switch is off', async () => {
    await negativeBalance(ITEM_D, '-2');
    await purchase('2026-11-01', ITEM_B, '18.00');
    await purchase('2026-12-06', ITEM_B, '21.50');
    await prisma.$executeRawUnsafe(
      `INSERT INTO company_settings("companyId","updatedAt") VALUES ('${COMPANY}', now())
       ON CONFLICT ("companyId") DO NOTHING`,
    );
    await prisma.$executeRawUnsafe(
      `UPDATE company_settings SET "smartAlertsEnabled" = false WHERE "companyId" = '${COMPANY}'`,
    );

    const counts = await service.scan(COMPANY, '2026-12-08');
    expect(counts).toEqual({ purchasePriceUp: 0, unusualDiscount: 0, negativeStock: 0, stagnantStock: 0 });
    expect(await raised(NEGATIVE_STOCK)).toHaveLength(0);
    expect(await raised(PURCHASE_PRICE_UP)).toHaveLength(0);
  });

  it('counts the repeat when the same fact is raised again', async () => {
    await negativeBalance(ITEM_D, '-2');
    await service.scan(COMPANY, '2026-12-08');
    // A second pass the same day sees the same fact; the row is one row.
    await service.scan(COMPANY, '2026-12-08');
    const rows = await raised(NEGATIVE_STOCK);
    expect(rows).toHaveLength(1);
  });
});
