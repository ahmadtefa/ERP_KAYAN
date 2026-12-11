import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { ReportsService } from './reports.service';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const C_OWES = '55555555-5555-4555-8555-555555555501';
const C_PAID = '55555555-5555-4555-8555-555555555502';
const C_SILENT = '55555555-5555-4555-8555-555555555503';
const S_OWES = '66666666-6666-4666-8666-666666666601';
const S_PAID = '66666666-6666-4666-8666-666666666602';
const S_SILENT = '66666666-6666-4666-8666-666666666603';

const vmReady =
  !!process.env.DATABASE_URL &&
  (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules');

/// A shop that sells for cash has every customer at zero. The balances report
/// has to keep those customers, at 0.00, instead of showing an empty table: the
/// customer list is an answer, and a table with no rows is not.
(vmReady ? describe : describe.skip)('party balances keep a party whose movements cancel out (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let service: ReportsService;

  beforeAll(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await prisma.$executeRawUnsafe('TRUNCATE companies CASCADE');
    for (const stmt of [
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${COMPANY}','CO','Company','شركة',now())`,
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BRANCH}','${COMPANY}','B1','Branch 1','فرع',now())`,
      `INSERT INTO customers(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES
         ('${C_OWES}','${COMPANY}','C1','Owes','عميل عليه رصيد',now()),
         ('${C_PAID}','${COMPANY}','C2','Paid','عميل مدفوع',now()),
         ('${C_SILENT}','${COMPANY}','C3','Silent','عميل من غير حركة',now())`,
      `INSERT INTO suppliers(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES
         ('${S_OWES}','${COMPANY}','S1','Owed','مورد عليه رصيد',now()),
         ('${S_PAID}','${COMPANY}','S2','Settled','مورد مدفوع',now()),
         ('${S_SILENT}','${COMPANY}','S3','Silent','مورد من غير حركة',now())`,
      // One customer owes 1150 of 1150, one paid its 575 in full, one never bought.
      `INSERT INTO sales_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","customerId",status,"documentType","subTotal","taxAmount","totalAmount","paidAmount","costOfGoods",currency,"updatedAt")
         VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01','${COMPANY}','${BRANCH}','SI-1','2026-12-05','${C_OWES}','POSTED','INVOICE',1000,150,1150,0,600,'EGP',now())`,
      `INSERT INTO sales_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","customerId",status,"documentType","subTotal","taxAmount","totalAmount","paidAmount","costOfGoods",currency,"updatedAt")
         VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02','${COMPANY}','${BRANCH}','SI-2','2026-12-06','${C_PAID}','POSTED','INVOICE',500,75,575,575,300,'EGP',now())`,
      // One supplier is owed 800, one was paid its 400 in full, one never sold to us.
      `INSERT INTO purchase_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","supplierId",status,"documentType","subTotal","taxAmount","totalAmount","paidAmount",currency,"updatedAt")
         VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01','${COMPANY}','${BRANCH}','PI-1','2026-12-05','${S_OWES}','POSTED','INVOICE',800,0,800,0,'EGP',now())`,
      `INSERT INTO purchase_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","supplierId",status,"documentType","subTotal","taxAmount","totalAmount","paidAmount",currency,"updatedAt")
         VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb02','${COMPANY}','${BRANCH}','PI-2','2026-12-06','${S_PAID}','POSTED','INVOICE',400,0,400,400,'EGP',now())`,
    ]) {
      await prisma.$executeRawUnsafe(stmt);
    }
    service = new ReportsService(prisma as never);
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it('keeps a customer whose invoices are all paid, at zero, and hides only the one with no document', async () => {
    const report = await service.customerBalances(COMPANY, { asOf: '2026-12-31' });
    const byCode = new Map(report.rows.map((row) => [row.code, row]));
    // The one who owes money is there with the amount.
    expect(byCode.get('C1')).toMatchObject({ balance: '1150.0000', invoiced: '1150.0000', paid: '0.0000' });
    // The one who paid in full is there, at zero: a customer of the shop, not a hole in the table.
    expect(byCode.get('C2')).toMatchObject({ balance: '0.0000', invoiced: '575.0000', paid: '575.0000' });
    // The one with no document at all stays out until it is asked for.
    expect(byCode.has('C3')).toBe(false);
    // The header figures agree with the rows.
    expect(report.count).toBe(2);
    expect(report.totalBalance).toBe('1150.0000');
  });

  it('lists the customer with no document when showZero asks for it', async () => {
    const report = await service.customerBalances(COMPANY, { asOf: '2026-12-31', showZero: true });
    const byCode = new Map(report.rows.map((row) => [row.code, row]));
    expect(byCode.get('C3')).toMatchObject({ balance: '0.0000', invoiced: '0.0000', paid: '0.0000' });
    expect(report.count).toBe(3);
    // A party with no movement adds nothing to the total.
    expect(report.totalBalance).toBe('1150.0000');
  });

  it('treats the supplier side the same way', async () => {
    const report = await service.supplierBalances(COMPANY, { asOf: '2026-12-31' });
    const byCode = new Map(report.rows.map((row) => [row.code, row]));
    expect(byCode.get('S1')).toMatchObject({ balance: '800.0000' });
    expect(byCode.get('S2')).toMatchObject({ balance: '0.0000', paid: '400.0000' });
    expect(byCode.has('S3')).toBe(false);
    expect(report.count).toBe(2);
    expect(report.totalBalance).toBe('800.0000');
    const withSilent = await service.supplierBalances(COMPANY, { asOf: '2026-12-31', showZero: true });
    expect(withSilent.count).toBe(3);
  });
});
