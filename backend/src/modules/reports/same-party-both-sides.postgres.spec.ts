import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { AgingService } from './aging.service';
import { ReportsService } from './reports.service';

const CO = '11111111-1111-4111-8111-111111111111';
const BR = '22222222-2222-4222-8222-222222222222';
const CUSTOMER = '55555555-5555-4555-8555-555555555501';
const SUPPLIER = '66666666-6666-4666-8666-666666666601';

const vmReady =
  !!process.env.DATABASE_URL &&
  (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules');

/// One company that sells to a firm and also buys from it: the same name and
/// the same tax number, kept as a customer and as a supplier. The two sides are
/// two debts in opposite directions, and the program must report each one on
/// its own side. Nothing may net them: a report that quietly subtracted the
/// purchase from the sale would hide both the money owed to us and the money
/// we owe, and would leave a settlement nobody agreed to.
(vmReady ? describe : describe.skip)('a party on both sides of the books (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let reports: ReportsService;
  let aging: AgingService;

  beforeAll(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await prisma.$executeRawUnsafe(
      'TRUNCATE companies, journal_entries, journal_lines, document_sequences, sales_invoices, sales_invoice_lines, purchase_invoices, purchase_invoice_lines CASCADE',
    );
    for (const stmt of [
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${CO}','CO','Company','شركة',now())`,
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BR}','${CO}','B1','Branch','فرع',now())`,
      // The same firm, twice: once as a customer, once as a supplier.
      `INSERT INTO customers(id,"companyId",code,"nameEn","nameAr","taxNumber","updatedAt")
         VALUES ('${CUSTOMER}','${CO}','C-100','Al Noor Trading','النور للتجارة','310123456700003',now())`,
      `INSERT INTO suppliers(id,"companyId",code,"nameEn","nameAr","taxNumber","updatedAt")
         VALUES ('${SUPPLIER}','${CO}','S-100','Al Noor Trading','النور للتجارة','310123456700003',now())`,
      // We sold them 1000 on credit...
      `INSERT INTO sales_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","customerId",status,"documentType","totalAmount","paidAmount","updatedAt")
         VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01','${CO}','${BR}','SI-1','2026-12-05','${CUSTOMER}','POSTED','INVOICE',1000,0,now())`,
      // ...and bought 700 from them on credit.
      `INSERT INTO purchase_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","supplierId",status,"documentType","totalAmount","paidAmount","updatedAt")
         VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01','${CO}','${BR}','PI-1','2026-12-06','${SUPPLIER}','POSTED','INVOICE',700,0,now())`,
    ]) {
      await prisma.$executeRawUnsafe(stmt);
    }
    reports = new ReportsService(prisma as never);
    aging = new AgingService(prisma as never);
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it('shows the sale on the customer side and the purchase on the supplier side, each in full', async () => {
    const customers = await reports.customerBalances(CO, { asOf: '2026-12-31' });
    const suppliers = await reports.supplierBalances(CO, { asOf: '2026-12-31' });
    expect(customers.rows).toHaveLength(1);
    expect(customers.rows[0]).toMatchObject({ code: 'C-100', balance: '1000.0000', invoiced: '1000.0000' });
    expect(suppliers.rows).toHaveLength(1);
    expect(suppliers.rows[0]).toMatchObject({ code: 'S-100', balance: '700.0000', invoiced: '700.0000' });
    // Neither figure was reduced by the other: 1000 owed to us, 700 owed by us.
    expect(customers.totalBalance).toBe('1000.0000');
    expect(suppliers.totalBalance).toBe('700.0000');
  });

  it('keeps the two sides apart in the aging reports too', async () => {
    const ar = await aging.receivables(CO, { asOf: '2026-12-31' } as never);
    const ap = await aging.payables(CO, { asOf: '2026-12-31' } as never);
    expect(ar.totals.total).toBe('1000.0000');
    expect(ap.totals.total).toBe('700.0000');
    expect(ar.rows.map((r) => r.code)).toEqual(['C-100']);
    expect(ap.rows.map((r) => r.code)).toEqual(['S-100']);
  });
});
