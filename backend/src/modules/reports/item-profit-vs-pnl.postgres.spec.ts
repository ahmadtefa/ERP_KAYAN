import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { ItemProfitService } from './item-profit.service';
import { ReportsService } from './reports.service';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE = '44444444-4444-4444-8444-444444444444';
const CUSTOMER = '55555555-5555-4555-8555-555555555555';
const AR = '99999999-9999-4999-8999-000000001103';
const INV = '99999999-9999-4999-8999-000000001104';
const VAT = '99999999-9999-4999-8999-000000002103';
const SALES = '99999999-9999-4999-8999-000000004101';
const COGS = '99999999-9999-4999-8999-000000005101';
const TEA = '10010000-0000-4000-8000-000000001001';
const SUGAR = '10020000-0000-4000-8000-000000001002';

const vmReady =
  !!process.env.DATABASE_URL && (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules');

/// The item profit report against the profit and loss account.
///
/// The report answers per item; the ledger answers per account. If the two do
/// not agree the shop has two profits, and the one on the item report would be
/// the one that never reaches the tax return.
(vmReady ? describe : describe.skip)('item profit ties to the profit and loss (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let profit: ItemProfitService;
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
      `INSERT INTO customers(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${CUSTOMER}','${COMPANY}','C1','Buyer','مشتري',now())`,
      `INSERT INTO accounts(id,"companyId",code,"nameEn","nameAr",type,"isPostable","isActive","updatedAt") VALUES
         ('${AR}','${COMPANY}','1103','Receivables','مدينون','ASSET',true,true,now()),
         ('${INV}','${COMPANY}','1104','Inventory','مخزون','ASSET',true,true,now()),
         ('${VAT}','${COMPANY}','2103','VAT payable','ضريبة مستحقة','LIABILITY',true,true,now()),
         ('${SALES}','${COMPANY}','4101','Sales','مبيعات','REVENUE',true,true,now()),
         ('${COGS}','${COMPANY}','5101','Cost of goods sold','تكلفة المبيعات','EXPENSE',true,true,now())`,
      `INSERT INTO items(id,"companyId",code,"nameEn","nameAr",unit,"isStockTracked","isActive","salePrice","purchasePrice","updatedAt")
         VALUES ('${TEA}','${COMPANY}','1001','Tea','شاي','قطعة',true,true,0,0,now()),
                ('${SUGAR}','${COMPANY}','1002','Sugar','سكر','قطعة',true,true,0,0,now())`,
      // Two sales on credit, 2,000 before tax and 300 of VAT, costing 1,100.
      `INSERT INTO sales_invoices(id,"companyId","branchId","warehouseId","invoiceNumber","invoiceDate","customerId",status,"documentType","subTotal","taxAmount","totalAmount","updatedAt")
         VALUES ('99999999-9999-4999-8999-000000000001','${COMPANY}','${BRANCH}','${WAREHOUSE}','SI-1','2026-12-02','${CUSTOMER}','POSTED','INVOICE',2000,300,2300,now())`,
      `INSERT INTO sales_invoice_lines(id,"invoiceId","lineNumber","itemId",description,quantity,"unitPrice","taxRate","taxAmount","lineTotal")
         VALUES ('88888888-8888-4888-8888-000000000001','99999999-9999-4999-8999-000000000001',1,'${TEA}','شاي',10,100,15,150,1000),
                ('88888888-8888-4888-8888-000000000002','99999999-9999-4999-8999-000000000001',2,'${SUGAR}','سكر',5,200,15,150,1000)`,
      `INSERT INTO stock_movements(id,"companyId","branchId","warehouseId","itemId","movementDate",direction,quantity,"unitCost","totalCost","sourceLineId","referenceType","referenceId")
         VALUES (gen_random_uuid(),'${COMPANY}','${BRANCH}','${WAREHOUSE}','${TEA}','2026-12-02','OUT',10,60,600,'88888888-8888-4888-8888-000000000001','SALES_INVOICE','99999999-9999-4999-8999-000000000001'),
                (gen_random_uuid(),'${COMPANY}','${BRANCH}','${WAREHOUSE}','${SUGAR}','2026-12-02','OUT',5,100,500,'88888888-8888-4888-8888-000000000002','SALES_INVOICE','99999999-9999-4999-8999-000000000001')`,
      // The entry the same invoice posts: receivables against sales and VAT,
      // and the cost of the goods out of stock.
      `INSERT INTO journal_entries(id,"companyId","branchId","entryNumber","entryDate",status,"totalDebit","totalCredit","sourceType","sourceId","sourceNumber","updatedAt")
         VALUES ('77777777-7777-4777-8777-000000000001','${COMPANY}','${BRANCH}','JE-1','2026-12-02','POSTED',2300,2300,'SALES_INVOICE','99999999-9999-4999-8999-000000000001','SI-1',now()),
                ('77777777-7777-4777-8777-000000000002','${COMPANY}','${BRANCH}','JE-2','2026-12-02','POSTED',1100,1100,'SALES_INVOICE','99999999-9999-4999-8999-000000000001','SI-1',now())`,
      `INSERT INTO journal_lines(id,"journalEntryId","lineNumber","accountId",debit,credit,description)
         VALUES (gen_random_uuid(),'77777777-7777-4777-8777-000000000001',1,'${AR}',2300,0,'مدينون'),
                (gen_random_uuid(),'77777777-7777-4777-8777-000000000001',2,'${SALES}',0,2000,'مبيعات'),
                (gen_random_uuid(),'77777777-7777-4777-8777-000000000001',3,'${VAT}',0,300,'ضريبة'),
                (gen_random_uuid(),'77777777-7777-4777-8777-000000000002',1,'${COGS}',1100,0,'تكلفة المبيعات'),
                (gen_random_uuid(),'77777777-7777-4777-8777-000000000002',2,'${INV}',0,1100,'مخزون')`,
    ]) {
      await prisma.$executeRawUnsafe(stmt);
    }
    profit = new ItemProfitService(prisma as never);
    reports = new ReportsService(prisma as never);
  });

  afterAll(async () => { await prisma.$disconnect(); });

  const period = { from: '2026-12-01', to: '2026-12-31' };

  it('answers each item: quantity, revenue, cost, profit and its share', async () => {
    const result = await profit.report(COMPANY, period, { canSeeCost: true });
    const tea = result.rows.find((row) => row.code === '1001');
    const sugar = result.rows.find((row) => row.code === '1002');
    expect(tea).toMatchObject({
      quantity: '10.000',
      revenue: '1000.00',
      cost: '600.00',
      margin: '400.00',
      marginPercent: '40.00',
    });
    expect(sugar).toMatchObject({
      quantity: '5.000',
      revenue: '1000.00',
      cost: '500.00',
      margin: '500.00',
      marginPercent: '50.00',
    });
    // Sugar earned more per pound sold, so it comes first.
    expect(result.rows.map((row) => row.code)).toEqual(['1002', '1001']);
  });

  it('totals the same profit the profit and loss account reports', async () => {
    const result = await profit.report(COMPANY, period, { canSeeCost: true });
    const pnl = await reports.profitAndLoss(COMPANY, period);

    const ledgerRevenue = pnl.revenue.find((row) => row.code === '4101');
    const ledgerCost = pnl.expenses.find((row) => row.code === '5101');
    expect(ledgerRevenue?.amount).toBe('2000.0000');
    expect(ledgerCost?.amount).toBe('1100.0000');

    // The item report's totals are the ledger's two lines, to the piaster.
    expect(Number(result.totals.revenue)).toBe(Number(ledgerRevenue?.amount));
    expect(Number(result.totals.cost)).toBe(Number(ledgerCost?.amount));
    expect(Number(result.totals.margin)).toBe(
      Number(ledgerRevenue?.amount) - Number(ledgerCost?.amount),
    );
    // And the rows add up to the totals.
    const rowsRevenue = result.rows.reduce((sum, row) => sum + Number(row.revenue), 0);
    const rowsCost = result.rows.reduce((sum, row) => sum + Number(row.cost), 0);
    expect(rowsRevenue).toBe(Number(result.totals.revenue));
    expect(rowsCost).toBe(Number(result.totals.cost));
  });

  it('says the same profit as the period net in the profit and loss account', async () => {
    const result = await profit.report(COMPANY, period, { canSeeCost: true });
    const pnl = await reports.profitAndLoss(COMPANY, period);
    expect(Number(result.totals.margin)).toBe(Number(pnl.totals.netProfit));
  });
});
