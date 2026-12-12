/// What the fourteen cases in the permissions matrix became here.
///
/// The matrix was written against another product ("Almarwa Lite") and its six
/// reports, with invented roles. Each case was checked against KAYAN's code
/// before it was kept:
///
///  * 1, 2, 3, 5, 6 (a report's numbers for a full role) - not taken: they are
///    one product's figures for reports KAYAN answers differently. The shape
///    they test - a reader sees their own company's figures to the piaster - is
///    what the four tests here measure, on this seed's own numbers.
///  * 4, 8, 14 (operational reports allowed; warehouse-level scope) - already
///    covered by `inventory-analysis.warehouse-scope.spec.ts`, which pins a
///    reader with one warehouse grant to that warehouse's rows.
///  * 7, 9 (a partial or limited role blocked) - already covered by
///    `inventory-analysis.controller.spec.ts`: every report carries its own
///    `inventory.reports.<slug>.read`, and the catalogue leaves out what the
///    reader may not open.
///  * 10 (company isolation in the totals) and 11 (the same in the file) - the
///    totals are measured below; the file is measured by
///    `inventory-report-export.spec.ts`, which reads the workbook back and
///    checks the totals row against the same reader.
///  * 12 (an empty period) - measured below: company one's January is zero
///    while company two's January is not, so the zero means something.
///  * 13 (a period that starts after it ends) - KAYAN now refuses it with
///    REPORT_PERIOD_REVERSED (`inventory-report-filters.spec.ts`) instead of
///    answering an empty report, which is the difference between a wrong input
///    and a quiet month.
///
/// Two of the matrix's open questions are answered by the code rather than by
/// the owner: permissions are per report (`reports.<slug>.read` in the reports
/// module, `inventory.reports.<slug>.read` in inventory), and export has its
/// own grant (`reports.export`, `inventory.export`) separate from reading.
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { InventoryAnalysisService } from '../inventory/inventory-analysis.service';
import { ReportsService } from './reports.service';

const CO1 = '11111111-1111-4111-8111-111111111111';
const CO2 = '99999999-9999-4999-8999-999999999999';
const BR1 = '22222222-2222-4222-8222-222222222222';
const BR2 = '88888888-8888-4888-8888-888888888888';
const WH1 = '44444444-4444-4444-8444-444444444401';
const WH2 = '77777777-7777-4777-8777-777777777701';
const ITEM1 = '55555555-5555-4555-8555-555555555501';
const ITEM2 = '55555555-5555-4555-8555-555555555502';
const CUST1 = '66666666-6666-4666-8666-666666666601';
const CUST2 = '66666666-6666-4666-8666-666666666602';
const SUP1 = '66666666-6666-4666-8666-666666666701';
const SUP2 = '66666666-6666-4666-8666-666666666702';
const REV1 = '99999999-9999-4999-8999-000000004101';
const EXP1 = '99999999-9999-4999-8999-000000005201';
const REV2 = '99999999-9999-4999-8999-000000004102';
const EXP2 = '99999999-9999-4999-8999-000000005202';
const AR1 = '99999999-9999-4999-8999-000000001103';
const AP1 = '99999999-9999-4999-8999-000000002101';
const AR2 = '99999999-9999-4999-8999-000000001104';
const AP2 = '99999999-9999-4999-8999-000000002102';

const vmReady =
  !!process.env.DATABASE_URL && (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules');

/// The permission matrix's isolation claims, measured on KAYAN's own reports.
///
/// The matrix was written against another product's six reports with invented
/// roles. What carries over is the shape of the claim: a reader of one company
/// sees that company's rows, its totals and its export, and never the other
/// company's - and the control direction matters, because a report that hides
/// everything from everyone passes half of that test.
///
/// The figures here are this test's own: company one earned 1300 and spent 800,
/// company two earned 450 and spent 180. The mixed numbers the matrix lists for
/// a leak (1750, 630) are what these assertions would catch.
(vmReady ? describe : describe.skip)('a report answers for the company that asked', () => {
  let prisma: PrismaClient;
  let reports: ReportsService;
  let inventory: InventoryAnalysisService;

  const entry = async (
    companyId: string,
    branchId: string,
    id: string,
    number: string,
    date: string,
    lines: Array<[string, string, string]>,
  ) => {
    const debit = lines.reduce((sum, line) => sum + Number(line[1]), 0);
    const credit = lines.reduce((sum, line) => sum + Number(line[2]), 0);
    await prisma.$executeRawUnsafe(
      `INSERT INTO journal_entries(id,"companyId","branchId","entryNumber","entryDate",status,"totalDebit","totalCredit","updatedAt")
       VALUES ('${id}','${companyId}','${branchId}','${number}','${date}','POSTED',${debit},${credit},now())`,
    );
    let lineNumber = 0;
    for (const [accountId, lineDebit, lineCredit] of lines) {
      lineNumber += 1;
      await prisma.$executeRawUnsafe(
        `INSERT INTO journal_lines(id,"journalEntryId","lineNumber","accountId",debit,credit)
         VALUES (gen_random_uuid(),'${id}',${lineNumber},'${accountId}',${lineDebit},${lineCredit})`,
      );
    }
  };

  beforeAll(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await prisma.$executeRawUnsafe(
      'TRUNCATE companies, branches, warehouses, items, customers, suppliers, accounts, journal_entries, journal_lines, sales_invoices, purchase_invoices, stock_balances, warehouse_stock_balances, stock_movements CASCADE',
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO installation_flags(key, enabled) VALUES ('multi_company', true) ON CONFLICT (key) DO UPDATE SET enabled = true`,
    );
    for (const stmt of [
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES
         ('${CO1}','P1','First','الأولى',now()), ('${CO2}','P2','Second','التانية',now())`,
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES
         ('${BR1}','${CO1}','B1','B1','ب١',now()), ('${BR2}','${CO2}','B2','B2','ب٢',now())`,
      `INSERT INTO warehouses(id,"companyId","branchId",code,"nameEn","nameAr","isActive") VALUES
         ('${WH1}','${CO1}','${BR1}','W1','Store one','مخزن ١',true),
         ('${WH2}','${CO2}','${BR2}','W2','Store two','مخزن ٢',true)`,
      `INSERT INTO items(id,"companyId",code,"nameEn","nameAr",unit,"isStockTracked","isActive","updatedAt") VALUES
         ('${ITEM1}','${CO1}','1001','Item one','صنف ١','قطعة',true,true,now()),
         ('${ITEM2}','${CO2}','1001','Item two','صنف ٢','قطعة',true,true,now())`,
      `INSERT INTO customers(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES
         ('${CUST1}','${CO1}','C-1','Buyer one','عميل ١',now()), ('${CUST2}','${CO2}','C-2','Buyer two','عميل ٢',now())`,
      `INSERT INTO suppliers(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES
         ('${SUP1}','${CO1}','S-1','Seller one','مورد ١',now()), ('${SUP2}','${CO2}','S-2','Seller two','مورد ٢',now())`,
      `INSERT INTO accounts(id,"companyId",code,"nameEn","nameAr",type,"isPostable","isActive","updatedAt") VALUES
         ('${REV1}','${CO1}','4101','Sales','مبيعات','REVENUE',true,true,now()),
         ('${EXP1}','${CO1}','5201','Purchases','مشتريات','EXPENSE',true,true,now()),
         ('${AR1}','${CO1}','1103','Receivables','مدينون','ASSET',true,true,now()),
         ('${AP1}','${CO1}','2101','Payables','دائنون','LIABILITY',true,true,now()),
         ('${REV2}','${CO2}','4101','Sales','مبيعات','REVENUE',true,true,now()),
         ('${EXP2}','${CO2}','5201','Purchases','مشتريات','EXPENSE',true,true,now()),
         ('${AR2}','${CO2}','1103','Receivables','مدينون','ASSET',true,true,now()),
         ('${AP2}','${CO2}','2101','Payables','دائنون','LIABILITY',true,true,now())`,
      // Stock: company one holds 400 worth of 1001, company two holds 870.
      `INSERT INTO stock_balances("companyId","branchId","itemId",quantity,value,"updatedAt") VALUES
         ('${CO1}','${BR1}','${ITEM1}',8,400,now()), ('${CO2}','${BR2}','${ITEM2}',29,870,now())`,
      `INSERT INTO warehouse_stock_balances("companyId","branchId","warehouseId","itemId",quantity,value,"updatedAt") VALUES
         ('${CO1}','${BR1}','${WH1}','${ITEM1}',8,400,now()), ('${CO2}','${BR2}','${WH2}','${ITEM2}',29,870,now())`,
      // One credit sale each, so the party balances are not zero on both sides.
      `INSERT INTO sales_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","customerId",status,"documentType","totalAmount","paidAmount","updatedAt") VALUES
         (gen_random_uuid(),'${CO1}','${BR1}','SI-1','2026-12-05','${CUST1}','POSTED','INVOICE',1150,0,now()),
         (gen_random_uuid(),'${CO2}','${BR2}','SI-2','2026-12-05','${CUST2}','POSTED','INVOICE',575,0,now())`,
      `INSERT INTO purchase_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","supplierId",status,"documentType","totalAmount","paidAmount","updatedAt") VALUES
         (gen_random_uuid(),'${CO1}','${BR1}','PI-1','2026-12-06','${SUP1}','POSTED','INVOICE',800,0,now()),
         (gen_random_uuid(),'${CO2}','${BR2}','PI-2','2026-12-06','${SUP2}','POSTED','INVOICE',171,0,now())`,
    ]) {
      await prisma.$executeRawUnsafe(stmt);
    }

    // Company one: revenue 1300, cost 800, net 500.
    await entry(CO1, BR1, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01', 'JE-1', '2026-12-05', [
      [REV1, '0', '1300'],
      [EXP1, '800', '0'],
    ]);
    // Company two: revenue 450, cost 180, net 270.
    await entry(CO2, BR2, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01', 'JE-2', '2026-12-05', [
      [REV2, '0', '450'],
      [EXP2, '180', '0'],
    ]);
    // Company two alone sells in January; company one has a quiet month.
    await entry(CO2, BR2, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb02', 'JE-3', '2027-01-15', [
      [REV2, '0', '75'],
      [EXP2, '30', '0'],
    ]);

    reports = new ReportsService(prisma as never);
    inventory = new InventoryAnalysisService(prisma as never);
  });

  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DELETE FROM installation_flags WHERE key = 'multi_company'`);
    await prisma.$disconnect();
  });

  it('answers the profit report with one company, and the other company with its own', async () => {
    const first = (await reports.profitAndLoss(CO1, { from: '2026-12-01', to: '2026-12-31' })) as {
      totals: { revenue: string; expenses: string; netProfit: string };
    };
    expect(first.totals).toMatchObject({ revenue: '1300.0000', expenses: '800.0000', netProfit: '500.0000' });

    const second = (await reports.profitAndLoss(CO2, { from: '2026-12-01', to: '2026-12-31' })) as {
      totals: { revenue: string; expenses: string; netProfit: string };
    };
    // The control direction: the second shop reads its own 450/180/270, so a
    // report that answered everyone with nothing cannot pass this test.
    expect(second.totals).toMatchObject({ revenue: '450.0000', expenses: '180.0000', netProfit: '270.0000' });
  });

  it('keeps each company on its own side of the customer and supplier balances', async () => {
    const customers1 = (await reports.customerBalances(CO1, { asOf: '2026-12-31' })) as {
      rows: Array<{ code: string; balance: string }>;
    };
    expect(customers1.rows.map((row) => row.code)).toEqual(['C-1']);
    const customers2 = (await reports.customerBalances(CO2, { asOf: '2026-12-31' })) as {
      rows: Array<{ code: string; balance: string }>;
    };
    expect(customers2.rows.map((row) => row.code)).toEqual(['C-2']);

    const suppliers1 = (await reports.supplierBalances(CO1, { asOf: '2026-12-31' })) as {
      rows: Array<{ code: string; balance: string }>;
    };
    expect(suppliers1.rows.map((row) => row.code)).toEqual(['S-1']);
    const suppliers2 = (await reports.supplierBalances(CO2, { asOf: '2026-12-31' })) as {
      rows: Array<{ code: string; balance: string }>;
    };
    expect(suppliers2.rows.map((row) => row.code)).toEqual(['S-2']);
  });

  it('answers the stock report with one company total, not two companies added together', async () => {
    const first = (await inventory.run('balance-by-warehouse', CO1, {}, null)) as {
      rows: Array<{ itemCode: string; quantity: string; value: string }>;
      totals?: { value?: string };
    };
    expect(first.rows).toHaveLength(1);
    expect(first.rows[0]).toMatchObject({ itemCode: '1001', quantity: '8.0000', value: '400.0000' });
    // 400, never 1270 (400 + 870).
    expect(first.totals?.value).toBe('400.0000');

    const second = (await inventory.run('balance-by-warehouse', CO2, {}, null)) as {
      rows: Array<{ quantity: string; value: string }>;
      totals?: { value?: string };
    };
    expect(second.totals?.value).toBe('870.0000');
  });

  it('answers a period with nothing in it with nothing, and does not borrow the other company month', async () => {
    const january = (await reports.profitAndLoss(CO1, { from: '2027-01-01', to: '2027-01-31' })) as {
      totals: { revenue: string; netProfit: string };
    };
    expect(january.totals).toMatchObject({ revenue: '0.0000', netProfit: '0.0000' });

    // The same January in the other shop is not empty, which is what makes the
    // first answer mean something.
    const other = (await reports.profitAndLoss(CO2, { from: '2027-01-01', to: '2027-01-31' })) as {
      totals: { revenue: string; netProfit: string };
    };
    expect(other.totals).toMatchObject({ revenue: '75.0000', netProfit: '45.0000' });
  });
});
