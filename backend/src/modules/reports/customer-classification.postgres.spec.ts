import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { CompanySettingsService } from '../../common/settings/company-settings.module';
import { CustomerClassificationService } from './customer-classification.service';
import { ReportsService } from './reports.service';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const C1 = '55555555-5555-4555-8555-555555555501';
const C2 = '55555555-5555-4555-8555-555555555502';
const C3 = '55555555-5555-4555-8555-555555555503';
const C4 = '55555555-5555-4555-8555-555555555504';
const C5 = '55555555-5555-4555-8555-555555555505';
const ITEM = '77777777-7777-4777-8777-777777777701';

const vmReady =
  !!process.env.DATABASE_URL &&
  (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules');

/// The four states a customer can be in, with the numbers the specification
/// says decide them, on a real database.
(vmReady ? describe : describe.skip)('customer classification (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let service: CustomerClassificationService;

  beforeEach(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await prisma.$executeRawUnsafe('TRUNCATE companies CASCADE');
    for (const stmt of [
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${COMPANY}','CO','Company','شركة',now())`,
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BRANCH}','${COMPANY}','B1','Branch 1','فرع تجريبي 1',now())`,
      `INSERT INTO users(id,"companyId",username,"fullNameEn","fullNameAr","passwordHash","updatedAt") VALUES ('${USER}','${COMPANY}','u','U','م','x',now())`,
      `INSERT INTO items(id,"companyId",code,"nameEn","nameAr",unit,"isStockTracked","isActive","salePrice","purchasePrice","updatedAt")
         VALUES ('${ITEM}','${COMPANY}','أ','Item A','صنف تجريبي أ','علبة',true,true,0,0,now())`,
      `INSERT INTO customers(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES
         ('${C1}','${COMPANY}','C1','Customer 1','عميل تجريبي 1',now()),
         ('${C2}','${COMPANY}','C2','Customer 2','عميل تجريبي 2',now()),
         ('${C3}','${COMPANY}','C3','Customer 3','عميل تجريبي 3',now()),
         ('${C4}','${COMPANY}','C4','Customer 4','عميل تجريبي 4',now()),
         ('${C5}','${COMPANY}','C5','Customer 5','عميل تجريبي 5',now())`,
    ]) {
      await prisma.$executeRawUnsafe(stmt);
    }
    service = new CustomerClassificationService(
      prisma as never,
      new ReportsService(prisma as never),
      new CompanySettingsService(prisma as never, { record: async () => undefined } as never),
    );
  });

  afterEach(async () => { await prisma.$disconnect(); });

  const sale = async (customerId: string, date: string, total: string, dueDate: string | null) => {
    const id = `88888888-8888-4888-8888-${String(Math.random()).slice(2, 14)}`;
    await prisma.$executeRawUnsafe(
      `INSERT INTO sales_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","dueDate","customerId",status,"documentType","totalAmount","updatedAt")
       VALUES ('${id}','${COMPANY}','${BRANCH}','SI-${id.slice(-6)}','${date}',${dueDate ? `'${dueDate}'` : 'NULL'},'${customerId}','POSTED','INVOICE',${total},now())`,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO sales_invoice_lines(id,"invoiceId","lineNumber","itemId",description,quantity,"unitPrice","taxRate","taxAmount","lineTotal")
       VALUES (gen_random_uuid(),'${id}',1,'${ITEM}','line',1,${total},14,0,${total})`,
    );
  };

  const classify = async () => {
    const report = await service.report(COMPANY, { asOf: '2026-12-08' });
    return { report, byCode: new Map(report.rows.map((row) => [row.code, row])) };
  };

  it('puts each customer in the state the specification names, with the numbers behind it', async () => {
    // Regular: sold three days ago, late by 18 days, which is under the 30 limit.
    await sale(C1, '2026-12-05', '3400', '2026-11-20');
    await sale(C1, '2026-11-20', '500', null);
    await sale(C1, '2026-11-01', '400', null);
    // Late: sold ten days ago, but 54 days past the oldest due date.
    await sale(C2, '2026-11-28', '2750', '2026-10-15');
    // Stopped buying: 100 days since the last sale.
    await sale(C3, '2026-08-30', '900', '2026-07-25');
    // Owes money, but nothing is due yet.
    await sale(C4, '2026-12-01', '600', '2026-12-20');

    const { report, byCode } = await classify();
    expect(report.overdueDays).toBe(30);
    expect(report.dormantDays).toBe(90);

    const one = byCode.get('C1')!;
    expect(one.classification).toBe('REGULAR');
    expect(one.lastSaleDate).toBe('2026-12-05');
    expect(one.daysSinceLastSale).toBe(3);
    expect(one.invoicesInWindow).toBe(3);
    expect(one.oldestDueDate).toBe('2026-11-20');
    expect(one.daysOverdue).toBe(18);
    expect(one.reasonAr).toContain('18');

    const two = byCode.get('C2')!;
    expect(two.classification).toBe('OVERDUE');
    expect(two.daysOverdue).toBe(54);
    expect(two.reasonAr).toContain('54');

    const three = byCode.get('C3')!;
    expect(three.classification).toBe('DORMANT');
    expect(three.daysSinceLastSale).toBe(100);
    expect(three.reasonAr).toContain('100');

    const four = byCode.get('C4')!;
    expect(four.classification).toBe('REGULAR');
    expect(four.daysOverdue).toBe(0);

    const five = byCode.get('C5')!;
    expect(five.classification).toBe('UNCLASSIFIED');
    expect(five.lastSaleDate).toBeNull();
    expect(five.reasonAr).toContain('مفيش بيع');

    expect(report.counts).toEqual({ REGULAR: 2, OVERDUE: 1, DORMANT: 1, UNCLASSIFIED: 1 });
  });

  it('says the due date is missing when a customer owes money and no invoice carries one', async () => {
    await sale(C1, '2026-12-05', '1000', null);
    const { byCode } = await classify();
    const one = byCode.get('C1')!;
    expect(one.classification).toBe('UNCLASSIFIED');
    expect(one.reasonAr).toContain('تاريخ الاستحقاق');
  });

  it('reads the two lengths of time from the company settings', async () => {
    await sale(C2, '2026-11-28', '2750', '2026-10-15');
    await prisma.$executeRawUnsafe(
      `INSERT INTO company_settings("companyId","customerOverdueDays","updatedAt") VALUES ('${COMPANY}',60,now())
       ON CONFLICT ("companyId") DO UPDATE SET "customerOverdueDays" = 60`,
    );
    const { report, byCode } = await classify();
    expect(report.overdueDays).toBe(60);
    // 54 days is no longer "more than 60", so the customer is regular.
    expect(byCode.get('C2')!.classification).toBe('REGULAR');
  });

  it('returns nothing at all when the company turned the classification off', async () => {
    await sale(C2, '2026-11-28', '2750', '2026-10-15');
    await prisma.$executeRawUnsafe(
      `INSERT INTO company_settings("companyId","customerClassificationEnabled","updatedAt") VALUES ('${COMPANY}',false,now())
       ON CONFLICT ("companyId") DO UPDATE SET "customerClassificationEnabled" = false`,
    );
    const { report } = await classify();
    expect(report.rows).toEqual([]);
  });
});
