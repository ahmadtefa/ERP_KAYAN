import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { CompanySettingsService } from '../../common/settings/company-settings.module';
import { ReorderSuggestionService } from './reorder-suggestion.service';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const CUSTOMER = '55555555-5555-4555-8555-555555555555';
const SUPPLIER = '66666666-6666-4666-8666-666666666666';
const ITEM_A = '77777777-7777-4777-8777-777777777701';
const ITEM_B = '77777777-7777-4777-8777-777777777702';

const vmReady =
  !!process.env.DATABASE_URL &&
  (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules');

/// The reorder suggestion, read from the balance and the movements the company
/// already has: the specification's own worked example, and the states it says
/// a row can be in when there is nothing to suggest.
(vmReady ? describe : describe.skip)('reorder suggestion (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let service: ReorderSuggestionService;

  beforeEach(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await prisma.$executeRawUnsafe('TRUNCATE companies CASCADE');
    for (const stmt of [
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${COMPANY}','CO','Company','شركة',now())`,
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BRANCH}','${COMPANY}','B1','Branch 1','فرع تجريبي 1',now())`,
      `INSERT INTO users(id,"companyId",username,"fullNameEn","fullNameAr","passwordHash","updatedAt") VALUES ('${USER}','${COMPANY}','u','U','م','x',now())`,
      `INSERT INTO customers(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${CUSTOMER}','${COMPANY}','C1','Buyer','مشتري',now())`,
      `INSERT INTO suppliers(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${SUPPLIER}','${COMPANY}','S1','Vendor','مورد',now())`,
      `INSERT INTO items(id,"companyId",code,"nameEn","nameAr",unit,"isStockTracked","isActive","salePrice","purchasePrice","updatedAt")
         VALUES ('${ITEM_A}','${COMPANY}','1001','Item A','صنف تجريبي أ','علبة',true,true,0,0,now()),
                ('${ITEM_B}','${COMPANY}','1002','Item B','صنف تجريبي ب','كيس',true,true,0,0,now())`,
    ]) {
      await prisma.$executeRawUnsafe(stmt);
    }
    service = new ReorderSuggestionService(
      prisma as never,
      new CompanySettingsService(prisma as never, { record: async () => undefined } as never),
    );
  });

  afterEach(async () => { await prisma.$disconnect(); });

  const balance = async (itemId: string, quantity: string) => {
    await prisma.$executeRawUnsafe(
      `INSERT INTO stock_balances("companyId","branchId","itemId",quantity,value,"updatedAt")
       VALUES ('${COMPANY}','${BRANCH}','${itemId}',${quantity},0,now())`,
    );
  };

  const leadTime = async (itemId: string, days: number) => {
    await prisma.$executeRawUnsafe(`UPDATE items SET "leadTimeDays" = ${days} WHERE id = '${itemId}'`);
  };

  const sale = async (date: string, lines: { itemId: string; quantity: string }[]) => {
    const invoiceId = `88888888-8888-4888-8888-${String(Math.random()).slice(2, 14)}`;
    await prisma.$executeRawUnsafe(
      `INSERT INTO sales_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","customerId",status,"documentType","updatedAt")
       VALUES ('${invoiceId}','${COMPANY}','${BRANCH}','SI-${invoiceId.slice(-6)}','${date}','${CUSTOMER}','POSTED','INVOICE',now())`,
    );
    let n = 0;
    for (const line of lines) {
      n += 1;
      await prisma.$executeRawUnsafe(
        `INSERT INTO sales_invoice_lines(id,"invoiceId","lineNumber","itemId",description,quantity,"unitPrice","taxRate","taxAmount","lineTotal")
         VALUES (gen_random_uuid(),'${invoiceId}',${n},'${line.itemId}','line',${line.quantity},0,14,0,0)`,
      );
    }
  };

  const purchase = async (date: string, itemId: string) => {
    const id = `99999999-9999-4999-8999-${String(Math.random()).slice(2, 14)}`;
    await prisma.$executeRawUnsafe(
      `INSERT INTO purchase_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","supplierId",status,"updatedAt")
       VALUES ('${id}','${COMPANY}','${BRANCH}','PI-${id.slice(-6)}','${date}','${SUPPLIER}','POSTED',now())`,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO purchase_invoice_lines(id,"invoiceId","lineNumber","itemId",description,quantity,"unitPrice","taxRate","taxAmount","lineTotal")
       VALUES (gen_random_uuid(),'${id}',1,'${itemId}','line',1,0,14,0,0)`,
    );
  };

  it('turns the specification example into 11 units to order on 2026-12-11, and nothing for the second item', async () => {
    await balance(ITEM_A, '40');
    await balance(ITEM_B, '12');
    await leadTime(ITEM_A, 10);
    await leadTime(ITEM_B, 10);
    await sale('2026-12-05', [
      { itemId: ITEM_A, quantity: '90' },
      { itemId: ITEM_B, quantity: '18' },
    ]);

    const result = await service.report(COMPANY, { to: '2026-12-08' });
    expect(result.windowDays).toBe(30);
    expect(result.safetyDays).toBe(7);

    const first = result.rows.find((row) => row.code === '1001')!;
    expect(first.dailyRate).toBe('3.000');
    expect(first.leadTimeDays).toBe(10);
    expect(first.suggestedQuantity).toBe(11);
    expect(first.orderDate).toBe('2026-12-11');
    expect(first.status).toBe('AFTER_DAYS');
    expect(first.daysUntilOrder).toBe(3);
    expect(first.lastPurchaseDate).toBeNull();

    const second = result.rows.find((row) => row.code === '1002')!;
    expect(second.dailyRate).toBe('0.600');
    expect(second.suggestedQuantity).toBeNull();
    expect(second.status).toBe('NO_SUGGESTION');
  });

  it('an item that never sold has no rate, so no suggestion', async () => {
    await balance(ITEM_A, '40');
    await leadTime(ITEM_A, 10);

    const row = (await service.report(COMPANY, { to: '2026-12-08' })).rows[0];
    expect(row.status).toBe('NO_RATE');
    expect(row.suggestedQuantity).toBeNull();
    expect(row.dailyRate).toBe('0.000');
  });

  it('an item with sales but no lead time and no recorded supplier says the lead time is missing', async () => {
    await balance(ITEM_A, '40');
    await sale('2026-12-05', [{ itemId: ITEM_A, quantity: '30' }]);

    const row = (await service.report(COMPANY, { to: '2026-12-08' })).rows[0];
    expect(row.status).toBe('LEAD_MISSING');
    expect(row.leadTimeDays).toBeNull();
    expect(row.suggestedQuantity).toBeNull();
  });

  it('the supplier lead time applies when the item has none, and the last purchase date is shown', async () => {
    await balance(ITEM_A, '40');
    await sale('2026-12-05', [{ itemId: ITEM_A, quantity: '90' }]);
    await purchase('2026-11-20', ITEM_A);
    await prisma.$executeRawUnsafe(`UPDATE suppliers SET "leadTimeDays" = 4 WHERE id = '${SUPPLIER}'`);

    const row = (await service.report(COMPANY, { to: '2026-12-08' })).rows[0];
    expect(row.leadTimeDays).toBe(4);
    expect(row.lastPurchaseDate).toBe('2026-11-20');
    // 3.000 × (4 + 7) − 40 = -7, so nothing to order, but the plan is complete.
    expect(row.suggestedQuantity).toBeNull();
    expect(row.status).toBe('NO_SUGGESTION');
  });

  it('the minimum lead time floors a shorter one, and an empty shelf is still planned', async () => {
    await balance(ITEM_A, '0');
    await sale('2026-12-05', [{ itemId: ITEM_A, quantity: '90' }]);
    await purchase('2026-11-20', ITEM_A);
    await prisma.$executeRawUnsafe(`UPDATE suppliers SET "leadTimeDays" = 2 WHERE id = '${SUPPLIER}'`);
    // The row is created with its defaults by the first read, so read once
    // before the update can touch it.
    await service.report(COMPANY, { to: '2026-12-08' });
    await prisma.$executeRawUnsafe(
      `UPDATE company_settings SET "reorderMinLeadDays" = 5 WHERE "companyId" = '${COMPANY}'`,
    );

    const row = (await service.report(COMPANY, { to: '2026-12-08' })).rows[0];
    expect(row.leadTimeDays).toBe(5);
    expect(row.balance).toBe('0.000');
    // 3.000 × (5 + 7) − 0 = 36
    expect(row.suggestedQuantity).toBe(36);
  });

  it('dueOnly keeps the items whose order date has arrived', async () => {
    await balance(ITEM_A, '40');
    await balance(ITEM_B, '1');
    await leadTime(ITEM_A, 10);
    await leadTime(ITEM_B, 10);
    await sale('2026-12-05', [
      { itemId: ITEM_A, quantity: '90' },
      { itemId: ITEM_B, quantity: '90' },
    ]);

    const all = await service.report(COMPANY, { to: '2026-12-08' });
    const due = all.rows.find((row) => row.code === '1002')!;
    expect(due.status).toBe('ORDER_TODAY');
    expect(due.daysUntilOrder).toBeLessThanOrEqual(0);

    const only = await service.report(COMPANY, { to: '2026-12-08', dueOnly: true });
    expect(only.rows.map((row) => row.code)).toEqual(['1002']);
  });

  it('a company that turned the suggestion off gets an empty report that says so', async () => {
    await balance(ITEM_A, '40');
    await leadTime(ITEM_A, 10);
    await sale('2026-12-05', [{ itemId: ITEM_A, quantity: '90' }]);
    await service.report(COMPANY, { to: '2026-12-08' });
    await prisma.$executeRawUnsafe(
      `UPDATE company_settings SET "reorderEnabled" = false WHERE "companyId" = '${COMPANY}'`,
    );

    const report = await service.report(COMPANY, { to: '2026-12-08' });
    expect(report.enabled).toBe(false);
    expect(report.rows).toEqual([]);
  });
});
