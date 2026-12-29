import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { CustomerProfitService } from './customer-profit.service';
import { ReportsService } from './reports.service';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE = '44444444-4444-4444-8444-444444444444';
const C1 = '55555555-5555-4555-8555-555555555551';
const C2 = '55555555-5555-4555-8555-555555555552';
const C3 = '55555555-5555-4555-8555-555555555553';
const AR = '99999999-9999-4999-8999-000000001103';
const INV = '99999999-9999-4999-8999-000000001104';
const VAT = '99999999-9999-4999-8999-000000002103';
const SALES = '99999999-9999-4999-8999-000000004101';
const COGS = '99999999-9999-4999-8999-000000005101';
const TEA = '10010000-0000-4000-8000-000000001001';
const SUGAR = '10020000-0000-4000-8000-000000001002';
const SOAP = '10030000-0000-4000-8000-000000001003';
const SI1 = '99999999-9999-4999-8999-000000000011';
const CN1 = '99999999-9999-4999-8999-000000000012';
const SI2 = '99999999-9999-4999-8999-000000000013';
const SI3 = '99999999-9999-4999-8999-000000000014';
const L1 = '88888888-8888-4888-8888-000000000011';
const L2 = '88888888-8888-4888-8888-000000000012';
const L3 = '88888888-8888-4888-8888-000000000013';
const L4 = '88888888-8888-4888-8888-000000000014';
const L5 = '88888888-8888-4888-8888-000000000015';
const L6 = '88888888-8888-4888-8888-000000000016';

const vmReady =
  !!process.env.DATABASE_URL && (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules');

/// The customer profit report against the profit and loss account, on a period
/// that carries a line discount and a return.
///
/// The report answers per customer; the ledger answers per account. If the two
/// disagree the shop has two profits, and the customer report is the one a
/// salesman would quote. The discount and the credit note are the two places
/// where a report built from document totals rather than from the posted lines
/// drifts away from the ledger.
(vmReady ? describe : describe.skip)('customer profit ties to the profit and loss (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let profit: CustomerProfitService;
  let reports: ReportsService;

  beforeAll(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await prisma.$executeRawUnsafe(
      'TRUNCATE companies, branches, warehouses, users, customers, items, accounts, journal_entries, journal_lines, sales_invoices, sales_invoice_lines, stock_movements CASCADE',
    );
    for (const stmt of [
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${COMPANY}','CO','Company','شركة',now())`,
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BRANCH}','${COMPANY}','B','Branch','فرع',now())`,
      `INSERT INTO warehouses(id,"companyId","branchId",code,"nameEn","nameAr","isDefault","isActive","updatedAt") VALUES ('${WAREHOUSE}','${COMPANY}','${BRANCH}','W','Store','مخزن',true,true,now())`,
      `INSERT INTO customers(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES
         ('${C1}','${COMPANY}','C1','Nour trading','مؤسسة النور',now()),
         ('${C2}','${COMPANY}','C2','Amal contracting','شركة الأمل',now()),
         ('${C3}','${COMPANY}','C3','Horeya furniture','ورشة الحرية',now())`,
      `INSERT INTO accounts(id,"companyId",code,"nameEn","nameAr",type,"isPostable","isActive","updatedAt") VALUES
         ('${AR}','${COMPANY}','1103','Receivables','مدينون','ASSET',true,true,now()),
         ('${INV}','${COMPANY}','1104','Inventory','مخزون','ASSET',true,true,now()),
         ('${VAT}','${COMPANY}','2103','VAT payable','ضريبة مستحقة','LIABILITY',true,true,now()),
         ('${SALES}','${COMPANY}','4101','Sales','مبيعات','REVENUE',true,true,now()),
         ('${COGS}','${COMPANY}','5101','Cost of goods sold','تكلفة المبيعات','EXPENSE',true,true,now())`,
      `INSERT INTO items(id,"companyId",code,"nameEn","nameAr",unit,"isStockTracked","isActive","salePrice","purchasePrice","updatedAt")
         VALUES ('${TEA}','${COMPANY}','1001','Tea','شاي','قطعة',true,true,0,0,now()),
                ('${SUGAR}','${COMPANY}','1002','Sugar','سكر','قطعة',true,true,0,0,now()),
                ('${SOAP}','${COMPANY}','1003','Soap','صابون','قطعة',true,true,0,0,now())`,
      // An invoice with a line discount, the credit note that returns part of
      // it, a second customer's invoice, and an invoice whose goods never moved.
      `INSERT INTO sales_invoices(id,"companyId","branchId","warehouseId","invoiceNumber","invoiceDate","customerId",status,"documentType","subTotal","taxAmount","totalAmount","updatedAt")
         VALUES ('${SI1}','${COMPANY}','${BRANCH}','${WAREHOUSE}','SI-1','2026-12-02','${C1}','POSTED','INVOICE',1900,300,2200,now()),
                ('${CN1}','${COMPANY}','${BRANCH}','${WAREHOUSE}','CN-1','2026-12-09','${C1}','POSTED','CREDIT_NOTE',200,30,230,now()),
                ('${SI2}','${COMPANY}','${BRANCH}','${WAREHOUSE}','SI-2','2026-12-04','${C2}','POSTED','INVOICE',500,75,575,now()),
                ('${SI3}','${COMPANY}','${BRANCH}','${WAREHOUSE}','SI-3','2026-12-05','${C3}','POSTED','INVOICE',700,105,805,now())`,
      `UPDATE sales_invoices SET "originalInvoiceId"='${SI1}' WHERE id='${CN1}'`,
      `INSERT INTO sales_invoice_lines(id,"invoiceId","lineNumber","itemId",description,quantity,"unitPrice","taxRate","taxAmount","lineTotal","invoiceDiscountAmount")
         VALUES ('${L1}','${SI1}',1,'${TEA}','شاي',10,100,15,150,1000,100),
                ('${L2}','${SI1}',2,'${SUGAR}','سكر',5,200,15,150,1000,0),
                ('${L3}','${CN1}',1,'${TEA}','شاي مرتجع',2,100,15,30,200,0),
                ('${L4}','${SI2}',1,'${SOAP}','صابون',1,500,15,75,500,0),
                ('${L5}','${SI3}',1,'${SOAP}','صابون',3,233.3333,15,105,700,0)`,
      `INSERT INTO stock_movements(id,"companyId","branchId","warehouseId","itemId","movementDate",direction,quantity,"unitCost","totalCost","sourceLineId","referenceType","referenceId")
         VALUES (gen_random_uuid(),'${COMPANY}','${BRANCH}','${WAREHOUSE}','${TEA}','2026-12-02','OUT',10,60,600,'${L1}','SALES_INVOICE','${SI1}'),
                (gen_random_uuid(),'${COMPANY}','${BRANCH}','${WAREHOUSE}','${SUGAR}','2026-12-02','OUT',5,100,500,'${L2}','SALES_INVOICE','${SI1}'),
                (gen_random_uuid(),'${COMPANY}','${BRANCH}','${WAREHOUSE}','${TEA}','2026-12-09','IN',2,60,120,'${L3}','SALES_INVOICE','${CN1}'),
                (gen_random_uuid(),'${COMPANY}','${BRANCH}','${WAREHOUSE}','${SOAP}','2026-12-04','OUT',1,300,300,'${L4}','SALES_INVOICE','${SI2}')`,
      // What the same documents posted: 2,200 of sales and 1,280 of cost.
      `INSERT INTO journal_entries(id,"companyId","branchId","entryNumber","entryDate",status,"totalDebit","totalCredit","sourceType","sourceId","sourceNumber","updatedAt")
         VALUES ('77777777-7777-4777-8777-000000000011','${COMPANY}','${BRANCH}','JE-11','2026-12-02','POSTED',2200,2200,'SALES_INVOICE','${SI1}','SI-1',now()),
                ('77777777-7777-4777-8777-000000000012','${COMPANY}','${BRANCH}','JE-12','2026-12-02','POSTED',1100,1100,'SALES_INVOICE','${SI1}','SI-1',now()),
                ('77777777-7777-4777-8777-000000000013','${COMPANY}','${BRANCH}','JE-13','2026-12-09','POSTED',350,350,'SALES_INVOICE','${CN1}','CN-1',now()),
                ('77777777-7777-4777-8777-000000000014','${COMPANY}','${BRANCH}','JE-14','2026-12-04','POSTED',875,875,'SALES_INVOICE','${SI2}','SI-2',now()),
                ('77777777-7777-4777-8777-000000000015','${COMPANY}','${BRANCH}','JE-15','2026-12-05','POSTED',805,805,'SALES_INVOICE','${SI3}','SI-3',now())`,
      `INSERT INTO journal_lines(id,"journalEntryId","lineNumber","accountId",debit,credit,description)
         VALUES (gen_random_uuid(),'77777777-7777-4777-8777-000000000011',1,'${AR}',2200,0,'مدينون'),
                (gen_random_uuid(),'77777777-7777-4777-8777-000000000011',2,'${SALES}',0,1900,'مبيعات'),
                (gen_random_uuid(),'77777777-7777-4777-8777-000000000011',3,'${VAT}',0,300,'ضريبة'),
                (gen_random_uuid(),'77777777-7777-4777-8777-000000000012',1,'${COGS}',1100,0,'تكلفة المبيعات'),
                (gen_random_uuid(),'77777777-7777-4777-8777-000000000012',2,'${INV}',0,1100,'مخزون'),
                (gen_random_uuid(),'77777777-7777-4777-8777-000000000013',1,'${SALES}',200,0,'مرتجع مبيعات'),
                (gen_random_uuid(),'77777777-7777-4777-8777-000000000013',2,'${VAT}',30,0,'ضريبة مرتجعة'),
                (gen_random_uuid(),'77777777-7777-4777-8777-000000000013',3,'${AR}',0,230,'مدينون'),
                (gen_random_uuid(),'77777777-7777-4777-8777-000000000013',4,'${INV}',120,0,'مخزون مرتجع'),
                (gen_random_uuid(),'77777777-7777-4777-8777-000000000013',5,'${COGS}',0,120,'تكلفة مرتجعة'),
                (gen_random_uuid(),'77777777-7777-4777-8777-000000000014',1,'${AR}',575,0,'مدينون'),
                (gen_random_uuid(),'77777777-7777-4777-8777-000000000014',2,'${SALES}',0,500,'مبيعات'),
                (gen_random_uuid(),'77777777-7777-4777-8777-000000000014',3,'${VAT}',0,75,'ضريبة'),
                (gen_random_uuid(),'77777777-7777-4777-8777-000000000014',4,'${COGS}',300,0,'تكلفة المبيعات'),
                (gen_random_uuid(),'77777777-7777-4777-8777-000000000014',5,'${INV}',0,300,'مخزون'),
                (gen_random_uuid(),'77777777-7777-4777-8777-000000000015',1,'${AR}',805,0,'مدينون'),
                (gen_random_uuid(),'77777777-7777-4777-8777-000000000015',2,'${SALES}',0,700,'مبيعات'),
                (gen_random_uuid(),'77777777-7777-4777-8777-000000000015',3,'${VAT}',0,105,'ضريبة')`,
    ]) {
      await prisma.$executeRawUnsafe(stmt);
    }
    profit = new CustomerProfitService(prisma as never);
    reports = new ReportsService(prisma as never);
  });

  afterAll(async () => { await prisma.$disconnect(); });

  const period = { from: '2026-12-01', to: '2026-12-31' };

  it('answers each customer with the discount and the return taken off', async () => {
    const result = await profit.report(COMPANY, period, { canSeeCost: true });
    const nour = result.rows.find((row) => row.code === 'C1');
    const amal = result.rows.find((row) => row.code === 'C2');
    // 900 after the line discount + 1,000, less the 200 credit note.
    expect(nour).toMatchObject({
      documents: 2,
      revenue: '1700.00',
      cost: '980.00',
      margin: '720.00',
      marginPercent: '42.35',
      costKnown: true,
    });
    expect(amal).toMatchObject({
      documents: 1,
      revenue: '500.00',
      cost: '300.00',
      margin: '200.00',
    });
    // The customer whose goods never moved is named, not counted at full price.
    const horeya = result.rows.find((row) => row.code === 'C3');
    expect(horeya).toMatchObject({ costKnown: false, cost: null, margin: null, alert: 'COST_UNKNOWN' });
    expect(result.excluded).toEqual({ customers: 1, revenue: '700.00', quantity: '3.000' });
    expect(result.totals).toMatchObject({ revenue: '2200.00', customers: 2 });
  });

  it('totals the same profit the profit and loss account reports', async () => {
    const result = await profit.report(COMPANY, period, { canSeeCost: true });
    const pnl = await reports.profitAndLoss(COMPANY, period);
    const ledgerRevenue = pnl.revenue.find((row) => row.code === '4101');
    const ledgerCost = pnl.expenses.find((row) => row.code === '5101');
    expect(Number(ledgerRevenue?.amount)).toBe(2900);
    expect(Number(ledgerCost?.amount)).toBe(1280);
    // The customer report's totals are the ledger's two lines, to the piaster,
    // with the discounted and returned customers included.
    const countedRevenue =
      Number(result.totals.revenue) + Number(result.excluded.revenue);
    expect(countedRevenue).toBe(Number(ledgerRevenue?.amount));
    expect(Number(result.totals.cost)).toBe(Number(ledgerCost?.amount));
    expect(Number(result.totals.margin)).toBe(
      Number(result.totals.revenue) - Number(result.totals.cost),
    );
  });

  it('leaves the ledger only the profit of the customers whose cost is known', async () => {
    const result = await profit.report(COMPANY, period, { canSeeCost: true });
    const pnl = await reports.profitAndLoss(COMPANY, period);
    // The customer whose goods never moved has revenue in the ledger and no
    // cost anywhere, so the ledger's net profit is the counted margin plus
    // exactly that revenue. If the two ever stop agreeing, one of them is
    // counting something the other is not.
    expect(Number(result.totals.margin) + Number(result.excluded.revenue)).toBe(
      Number(pnl.totals.netProfit),
    );
  });

  it('gives a reader without cost access no cost, no margin and no percentage', async () => {
    const result = await profit.report(COMPANY, period, { canSeeCost: false });
    expect(result.canSeeCost).toBe(false);
    expect(result.totals.cost).toBeNull();
    expect(result.totals.margin).toBeNull();
    expect(result.totals.marginPercent).toBeNull();
    for (const row of result.rows) {
      expect(row.cost).toBeNull();
      expect(row.margin).toBeNull();
      expect(row.marginPercent).toBeNull();
    }
    // The revenue they are allowed to see is still there.
    expect(result.totals.revenue).toBe('2200.00');
  });
});
