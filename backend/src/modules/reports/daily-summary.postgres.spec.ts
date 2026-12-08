import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { CompanySettingsService } from '../../common/settings/company-settings.module';
import { DailySummaryService } from './daily-summary.service';
import { ReportsService } from './reports.service';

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

/// The daily summary against a real database: the day's own documents, the
/// quiet day, and the sentence the report opens with.
(vmReady ? describe : describe.skip)('daily summary (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let service: DailySummaryService;

  beforeEach(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await prisma.$executeRawUnsafe('TRUNCATE companies CASCADE');
    for (const stmt of [
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${COMPANY}','CO','Company','شركة',now())`,
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BRANCH}','${COMPANY}','B1','Branch 1','فرع تجريبي 1',now())`,
      `INSERT INTO users(id,"companyId",username,"fullNameEn","fullNameAr","passwordHash","updatedAt") VALUES ('${USER}','${COMPANY}','u','U','م','x',now())`,
      `INSERT INTO customers(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${CUSTOMER}','${COMPANY}','C1','Customer 1','عميل تجريبي 1',now())`,
      `INSERT INTO suppliers(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${SUPPLIER}','${COMPANY}','S1','Vendor','مورد',now())`,
      `INSERT INTO items(id,"companyId",code,"nameEn","nameAr",unit,"isStockTracked","isActive","salePrice","purchasePrice","updatedAt")
         VALUES ('${ITEM_A}','${COMPANY}','أ','Item A','صنف تجريبي أ','علبة',true,true,0,0,now()),
                ('${ITEM_B}','${COMPANY}','ب','Item B','صنف تجريبي ب','علبة',true,true,0,0,now())`,
    ]) {
      await prisma.$executeRawUnsafe(stmt);
    }
    service = new DailySummaryService(
      prisma as never,
      new ReportsService(prisma as never),
      new CompanySettingsService(prisma as never, { record: async () => undefined } as never),
    );
  });

  afterEach(async () => { await prisma.$disconnect(); });

  const invoice = async (
    kind: 'INVOICE' | 'CREDIT_NOTE',
    date: string,
    lines: { itemId: string; quantity: string; unitPrice: string; lineTotal: string }[],
    discountAmount = '0',
  ) => {
    const id = `88888888-8888-4888-8888-${String(Math.random()).slice(2, 14)}`;
    const total = lines.reduce((sum, line) => sum + Number(line.lineTotal), 0) - Number(discountAmount);
    await prisma.$executeRawUnsafe(
      `INSERT INTO sales_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","customerId",status,"documentType","discountAmount","totalAmount","updatedAt")
       VALUES ('${id}','${COMPANY}','${BRANCH}','SI-${id.slice(-6)}','${date}','${CUSTOMER}','POSTED','${kind}',${discountAmount},${total},now())`,
    );
    let n = 0;
    for (const line of lines) {
      n += 1;
      await prisma.$executeRawUnsafe(
        `INSERT INTO sales_invoice_lines(id,"invoiceId","lineNumber","itemId",description,quantity,"unitPrice","taxRate","taxAmount","lineTotal")
         VALUES (gen_random_uuid(),'${id}',${n},'${line.itemId}','line',${line.quantity},${line.unitPrice},14,0,${line.lineTotal})`,
      );
    }
  };

  const purchase = async (kind: 'INVOICE' | 'CREDIT_NOTE', date: string, total: string) => {
    const id = `99999999-9999-4999-8999-${String(Math.random()).slice(2, 14)}`;
    await prisma.$executeRawUnsafe(
      `INSERT INTO purchase_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","supplierId",status,"documentType","totalAmount","updatedAt")
       VALUES ('${id}','${COMPANY}','${BRANCH}','PI-${id.slice(-6)}','${date}','${SUPPLIER}','POSTED','${kind}',${total},now())`,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO purchase_invoice_lines(id,"invoiceId","lineNumber","itemId",description,quantity,"unitPrice","taxRate","taxAmount","lineTotal")
       VALUES (gen_random_uuid(),'${id}',1,'${ITEM_A}','line',1,${total},14,0,${total})`,
    );
  };

  it('adds the day up the way the specification says, and says it in one paragraph', async () => {
    await invoice('INVOICE', '2026-12-08', [
      { itemId: ITEM_A, quantity: '10', unitPrice: '50', lineTotal: '500' },
    ]);
    await invoice('INVOICE', '2026-12-08', [
      { itemId: ITEM_B, quantity: '6', unitPrice: '50', lineTotal: '300' },
    ], '50');
    await invoice('CREDIT_NOTE', '2026-12-08', [
      { itemId: ITEM_A, quantity: '2', unitPrice: '50', lineTotal: '100' },
    ]);
    await purchase('INVOICE', '2026-12-08', '1000');
    await purchase('CREDIT_NOTE', '2026-12-08', '200');

    const report = await service.report(COMPANY, { date: '2026-12-08', branchId: BRANCH });
    const byLabel = Object.fromEntries(report.rows.map((row) => [row.labelEn, row.value]));
    expect(byLabel['Gross sales']).toBe('800.00');
    expect(byLabel['Returns']).toBe('100.00');
    expect(byLabel['Discounts']).toBe('50.00');
    expect(byLabel['Net sales']).toBe('650.00');
    expect(byLabel['Invoices']).toBe('2');
    expect(byLabel['Average invoice']).toBe('325.00');
    expect(byLabel['Gross purchases']).toBe('1000.00');
    expect(byLabel['Purchase returns']).toBe('200.00');
    expect(byLabel['Net purchases']).toBe('800.00');

    // The item with the larger value comes first, whatever the quantity.
    expect(report.topItems.map((item) => item.code)).toEqual(['أ', 'ب']);
    expect(report.topItems[0].value).toBe('500.00');

    expect(report.quiet).toBe(false);
    expect(report.textAr).toContain('ملخص يوم 2026-12-08');
    expect(report.textAr).toContain('650.00');
    expect(report.textAr).toContain('325.00');
    expect(report.textAr).toContain('عميل تجريبي 1');
    expect(report.branchNameAr).toBe('فرع تجريبي 1');
  });

  it('says there was no movement on a quiet day instead of printing a row of zeros as news', async () => {
    const report = await service.report(COMPANY, { date: '2026-12-08' });
    expect(report.quiet).toBe(true);
    expect(report.textAr).toContain('مفيش حركة مسجلة في اليوم');
    expect(report.textEn).toContain('nothing was recorded');
    expect(report.topItems).toEqual([]);
  });

  it('reads the debtor from the balances report, so the two cannot disagree', async () => {
    await invoice('INVOICE', '2026-12-08', [
      { itemId: ITEM_A, quantity: '10', unitPrice: '340', lineTotal: '3400' },
    ]);

    const report = await service.report(COMPANY, { date: '2026-12-08' });
    expect(report.topDebtors).toHaveLength(1);
    expect(report.topDebtors[0].balance).toBe('3400.00');
    expect(report.textAr).toContain('3,400.00');
  });

  it('names only the number of items the company asked for', async () => {
    await invoice('INVOICE', '2026-12-08', [
      { itemId: ITEM_A, quantity: '10', unitPrice: '50', lineTotal: '500' },
      { itemId: ITEM_B, quantity: '6', unitPrice: '50', lineTotal: '300' },
    ]);
    await prisma.$executeRawUnsafe(
      `INSERT INTO company_settings("companyId","dailySummaryTopItems","updatedAt") VALUES ('${COMPANY}',1,now())
       ON CONFLICT ("companyId") DO UPDATE SET "dailySummaryTopItems" = 1`,
    );

    const report = await service.report(COMPANY, { date: '2026-12-08' });
    expect(report.topItems).toHaveLength(1);
  });
});
