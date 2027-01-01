import { Prisma } from '@prisma/client';

import { AuditService } from '../common/audit/audit.service';
import { PrismaService } from '../common/prisma/prisma.service';
import { WarehouseService } from '../common/warehouse/warehouse.service';
import { StockLedgerService } from '../common/warehouse/stock-ledger.service';
import { AccountMapService } from '../modules/accounting/account-map.service';
import { CostCentersService } from '../modules/accounting/cost-centers.service';
import { DocumentNumberService } from '../modules/accounting/document-number.service';
import { FiscalPeriodsService } from '../modules/accounting/fiscal-periods.service';
import { PostingService } from '../modules/accounting/posting.service';
import { BatchesService } from '../modules/inventory/batches.service';
import { PartiesService } from '../modules/parties/parties.service';
import { PurchaseInvoicesService } from '../modules/purchases/purchase-invoices.service';
import { FixedAssetsService } from '../modules/fixed-assets/fixed-assets.service';
import { CustomerCreditService } from '../modules/sales/customer-credit.service';
import { SalesInvoicesService } from '../modules/sales/sales-invoices.service';
import { FinancialStatementsService } from '../modules/reports/financial-statements.service';
import { PartyReconciliationService } from '../modules/reports/party-reconciliation.service';
import { ReconciliationCenterService } from '../modules/reports/reconciliation-center.service';
import { CostAdjustmentsService } from '../modules/inventory/cost-adjustments.service';
import { ReportsService } from '../modules/reports/reports.service';

/// One shop's year, start to finish, on a real PostgreSQL: goods bought, sold, a sale cancelled,
/// another sold, and then every number the owner reads. Nothing here is hand-written into the
/// journal: each document is posted by the production service, so the entries, the stock
/// movements and the valuation are the ones the product makes. The expected figures are worked
/// out by hand in this file, and the report must match them to the piaster.
///
///   buy 100 @ 50, VAT 14%        stock 100 = 5,000   payable 5,700   VAT in 700
///   sell 40 @ 80, VAT 14%        revenue 3,200  cost 2,000  receivable 3,648  VAT out 448
///   cancel that sale             everything above undone, stock back to 100
///   sell 30 @ 80, VAT 14%        revenue 2,400  cost 1,500  receivable 2,736  VAT out 336
///
///   closing:  inventory 3,500  receivable 2,736  VAT in 700 = assets 6,936
///             payable 5,700    VAT out 336                    = liabilities 6,036
///             revenue 2,400 - cost 1,500                    = result 900
///             6,036 + 900 = 6,936, so the balance sheet closes
///
/// Needs a scratch database with the migrations applied:
///   KAYAN_ACCOUNTING_SCENARIO_PG=1 DATABASE_URL=<scratch db> npx jest --runInBand <this file>

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const WAREHOUSE = '44444444-4444-4444-8444-444444444444';
const ITEM = '55555555-5555-4555-8555-555555555555';
const CUSTOMER = '66666666-6666-4666-8666-666666666666';
const SUPPLIER = '77777777-7777-4777-8777-777777777777';
// The cancellation posts its reversal on the day it happens, which is today, so
// a window or an as-of date fixed at the end of the scenario's year hides that
// reversal and every report then reads the un-cancelled figures. The reports are
// asked for a window that reaches past today instead: the scenario's documents
// stay in 2026, and the reversal is included wherever it landed.
const EVERYTHING = '2099-12-31';
const PI = '88888888-8888-4888-8888-888888888801';
const SI1 = '88888888-8888-4888-8888-888888888802';
const SI2 = '88888888-8888-4888-8888-888888888803';

const ACCOUNTS: Array<[string, string, string]> = [
  ['1103', 'Accounts receivable', 'ASSET'],
  ['1104', 'Inventory', 'ASSET'],
  ['1105', 'VAT receivable', 'ASSET'],
  ['2101', 'Accounts payable', 'LIABILITY'],
  ['2103', 'VAT payable', 'LIABILITY'],
  ['4101', 'Sales revenue', 'REVENUE'],
  ['5101', 'Cost of goods sold', 'EXPENSE'],
];

const enabled = process.env.KAYAN_ACCOUNTING_SCENARIO_PG === '1' && Boolean(process.env.DATABASE_URL);

(enabled ? describe : describe.skip)('the full accounting scenario: buy, sell, cancel, sell, then every report', () => {
  jest.setTimeout(240_000);
  let prisma: PrismaService;
  let sales: SalesInvoicesService;
  let purchases: PurchaseInvoicesService;

  const run = (sql: string) => prisma.$executeRawUnsafe(sql);
  const one = async <T = Record<string, unknown>>(sql: string): Promise<T> => (await prisma.$queryRawUnsafe(sql) as unknown[])[0] as T;

  /** the figures a report prints, printed as the run goes */
  const printed: Record<string, string> = {};
  const show = (label: string, value: string) => {
    printed[label] = value;
    // eslint-disable-next-line no-console
    console.log(`  ${label.padEnd(38)} ${value}`);
  };

  const accountId = (code: string) => `99999999-9999-4999-8999-${code.padStart(12, '0')}`;

  const stock = async () => {
    const row = await one<{ quantity: string; value: string }>(
      `SELECT quantity::text AS quantity, value::text AS value FROM stock_balances
        WHERE "companyId"='${COMPANY}' AND "branchId"='${BRANCH}' AND "itemId"='${ITEM}'`,
    );
    return { quantity: new Prisma.Decimal(row?.quantity ?? 0), value: new Prisma.Decimal(row?.value ?? 0) };
  };

  const balanceOf = async (code: string) => {
    const row = await one<{ debit: string; credit: string }>(
      `SELECT coalesce(sum(l.debit),0)::text AS debit, coalesce(sum(l.credit),0)::text AS credit
         FROM journal_lines l JOIN journal_entries e ON e.id = l."journalEntryId"
        WHERE e."companyId"='${COMPANY}' AND l."accountId"='${accountId(code)}'`,
    );
    return new Prisma.Decimal(row.debit).minus(row.credit);
  };

  const journalTotals = async () =>
    one<{ debit: string; credit: string; entries: number }>(
      `SELECT coalesce(sum(l.debit),0)::text AS debit, coalesce(sum(l.credit),0)::text AS credit,
              count(DISTINCT e.id)::int AS entries
         FROM journal_lines l JOIN journal_entries e ON e.id = l."journalEntryId"
        WHERE e."companyId"='${COMPANY}'`,
    );

  const draftPurchase = async (quantity: number, unitPrice: number, taxRate: number) => {
    const net = quantity * unitPrice;
    const tax = Math.round(net * taxRate) / 100;
    await run(`INSERT INTO purchase_invoices (id,"companyId","branchId","warehouseId","invoiceNumber","invoiceDate","supplierId",status,currency,"subTotal","taxAmount","totalAmount","paidAmount","documentType","createdBy","updatedAt")
      VALUES ('${PI}','${COMPANY}','${BRANCH}','${WAREHOUSE}','PI-0001','2026-11-07','${SUPPLIER}','DRAFT','EGP',${net},${tax},${net + tax},0,'INVOICE','${USER}',now())`);
    await run(`INSERT INTO purchase_invoice_lines (id,"invoiceId","lineNumber","itemId",description,quantity,"unitPrice","taxRate","taxAmount","lineTotal","inventoryCostTotal")
      VALUES (gen_random_uuid(),'${PI}',1,'${ITEM}','Milk',${quantity},${unitPrice},${taxRate},${tax},${net},${net})`);
  };

  const draftSale = async (id: string, number: string, date: string, quantity: number, unitPrice: number, taxRate: number) => {
    const net = quantity * unitPrice;
    const tax = Math.round(net * taxRate) / 100;
    await run(`INSERT INTO sales_invoices (id,"companyId","branchId","warehouseId","invoiceNumber","invoiceDate","customerId",status,currency,"subTotal","taxAmount","totalAmount","paidAmount","costOfGoods","documentType","createdBy","updatedAt")
      VALUES ('${id}','${COMPANY}','${BRANCH}','${WAREHOUSE}','${number}','${date}','${CUSTOMER}','DRAFT','EGP',${net},${tax},${net + tax},0,0,'INVOICE','${USER}',now())`);
    await run(`INSERT INTO sales_invoice_lines (id,"invoiceId","lineNumber","itemId",description,quantity,"unitPrice","taxRate","taxAmount","lineTotal","unitCost","costTotal")
      VALUES (gen_random_uuid(),'${id}',1,'${ITEM}','Milk',${quantity},${unitPrice},${taxRate},${tax},${net},0,0)`);
  };

  beforeAll(async () => {
    // The batched test runner isolates any suite that opens its own connection,
    // so this scenario gets a freshly migrated database to itself.
    prisma = new PrismaService();
    await prisma.$connect();
    await run('TRUNCATE companies CASCADE');

    const accounts = ACCOUNTS.map(
      ([code, name, type]) =>
        `INSERT INTO accounts (id,"companyId",code,"nameEn","nameAr",type,"isPostable","isActive","updatedAt")
         VALUES ('${accountId(code)}','${COMPANY}','${code}','${name}','${name}','${type}',true,true,now());`,
    ).join('');
    for (const sql of [
      `INSERT INTO companies (id,code,"nameEn","nameAr","updatedAt") VALUES ('${COMPANY}','CO','Shop','محل',now())`,
      `INSERT INTO branches (id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BRANCH}','${COMPANY}','BR','Branch','فرع',now())`,
      `INSERT INTO warehouses (id,"companyId","branchId",code,"nameEn","nameAr","isDefault","isActive","updatedAt") VALUES ('${WAREHOUSE}','${COMPANY}','${BRANCH}','W1','Main','رئيسي',true,true,now())`,
      `INSERT INTO customers (id,"companyId",code,"nameEn","nameAr","isActive","creditLimit","updatedAt") VALUES ('${CUSTOMER}','${COMPANY}','C-1','Buyer','مشتري',true,1000000,now())`,
      `INSERT INTO suppliers (id,"companyId",code,"nameEn","nameAr","isActive","updatedAt") VALUES ('${SUPPLIER}','${COMPANY}','S-1','Supplier','مورد',true,now())`,
      `INSERT INTO users (id,"companyId",username,"fullNameEn","fullNameAr","passwordHash","updatedAt") VALUES ('${USER}','${COMPANY}','owner','Owner','صاحب','x',now())`,
      `INSERT INTO items (id,"companyId",code,"nameEn","nameAr",unit,"isStockTracked","requiresBatch","useFefo","allowExpiredIssue","salePrice","updatedAt") VALUES ('${ITEM}','${COMPANY}','IT-1','Milk','حليب','piece',true,false,false,false,80,now())`,
      accounts,
    ]) {
      await run(sql);
    }

    const ledger = new StockLedgerService();
    const audit = new AuditService(prisma as never);
    const posting = new PostingService(
      new DocumentNumberService(),
      new FiscalPeriodsService(prisma as never, audit as never),
      new CostCentersService(prisma as never, audit as never),
    );
    const warehouses = new WarehouseService(prisma as never, audit as never);
    const batches = new BatchesService(prisma as never, {} as never, {} as never, {} as never, {} as never, audit as never, ledger);
    // Tax is configuration, not what this scenario is about: 14% is seeded on the document lines
    // and the settings say the prices do not include it.
    const settings = {
      get: async () => ({
        defaultTaxRate: new Prisma.Decimal(14),
        pricesIncludeTax: false,
        allowZeroCostSale: false,
        allowNegativeStock: false,
      }),
    } as never;
    const credit = new CustomerCreditService(prisma as never, new PartiesService(prisma as never, audit as never), audit as never);
    sales = new SalesInvoicesService(
      prisma as never,
      new DocumentNumberService(),
      posting,
      new AccountMapService(),
      settings,
      warehouses,
      {} as never,
      audit as never,
      batches,
      ledger,
      credit,
    );
    purchases = new PurchaseInvoicesService(
      prisma as never,
      new DocumentNumberService(),
      posting,
      new AccountMapService(),
      settings,
      warehouses,
      ledger,
      {} as never,
      audit as never,
      batches,
    );
  });

  afterAll(async () => {
    // eslint-disable-next-line no-console
    console.log('\n  the figures this run produced:');
    for (const [label, value] of Object.entries(printed)) {
      // eslint-disable-next-line no-console
      console.log(`    ${label}: ${value}`);
    }
    if (prisma) await prisma.$disconnect();
  });

  it('step 1: buys 100 at 50 with 14% VAT, and the goods enter stock at cost, the VAT apart', async () => {
    await draftPurchase(100, 50, 14);
    await purchases.post(COMPANY, USER, PI);
    expect((await one<{ s: string }>(`SELECT status::text AS s FROM purchase_invoices WHERE id='${PI}'`)).s).toBe('POSTED');

    const shelf = await stock();
    show('stock after the purchase (qty)', shelf.quantity.toFixed(4));
    show('stock after the purchase (value)', shelf.value.toFixed(4));
    expect(shelf.quantity.toFixed(4)).toBe('100.0000');
    expect(shelf.value.toFixed(4)).toBe('5000.0000');

    expect((await balanceOf('1104')).toFixed(4)).toBe('5000.0000'); // inventory
    expect((await balanceOf('1105')).toFixed(4)).toBe('700.0000'); // VAT receivable
    expect((await balanceOf('2101')).toFixed(4)).toBe('-5700.0000'); // payable
    show('payable to the supplier', (await balanceOf('2101')).negated().toFixed(4));
  });

  it('step 2: sells 40 at 80, so revenue, VAT and the cost of those 40 all land', async () => {
    await draftSale(SI1, 'SI-0001', '2026-11-08', 40, 80, 14);
    await sales.post(COMPANY, USER, SI1);
    expect((await one<{ s: string }>(`SELECT status::text AS s FROM sales_invoices WHERE id='${SI1}'`)).s).toBe('POSTED');

    const shelf = await stock();
    show('stock after the sale (qty)', shelf.quantity.toFixed(4));
    show('stock after the sale (value)', shelf.value.toFixed(4));
    expect(shelf.quantity.toFixed(4)).toBe('60.0000');
    expect(shelf.value.toFixed(4)).toBe('3000.0000');

    expect((await balanceOf('4101')).negated().toFixed(4)).toBe('3200.0000'); // revenue
    expect((await balanceOf('2103')).negated().toFixed(4)).toBe('448.0000'); // VAT payable
    expect((await balanceOf('1103')).toFixed(4)).toBe('3648.0000'); // receivable
    expect((await balanceOf('5101')).toFixed(4)).toBe('2000.0000'); // cost of the 40
    show('cost of the 40 sold', (await balanceOf('5101')).toFixed(4));
  });

  it('step 3: cancels that sale, and every figure it touched goes back to where it was', async () => {
    await sales.reverse(COMPANY, USER, SI1);
    const status = await one<{ s: string }>(`SELECT status::text AS s FROM sales_invoices WHERE id='${SI1}'`);
    expect(status.s).toBe('REVERSED');

    const shelf = await stock();
    show('stock after the cancellation (qty)', shelf.quantity.toFixed(4));
    show('stock after the cancellation (value)', shelf.value.toFixed(4));
    expect(shelf.quantity.toFixed(4)).toBe('100.0000');
    expect(shelf.value.toFixed(4)).toBe('5000.0000');

    expect((await balanceOf('4101')).toFixed(4)).toBe('0.0000');
    expect((await balanceOf('2103')).toFixed(4)).toBe('0.0000');
    expect((await balanceOf('1103')).toFixed(4)).toBe('0.0000');
    expect((await balanceOf('5101')).toFixed(4)).toBe('0.0000');
    expect((await balanceOf('1104')).toFixed(4)).toBe('5000.0000');

    const totals = await journalTotals();
    show('journal entries so far', String(totals.entries));
    expect(new Prisma.Decimal(totals.debit).toFixed(4)).toBe(new Prisma.Decimal(totals.credit).toFixed(4));
  });

  it('step 4: sells 30 at 80 again, which is the year this scenario keeps', async () => {
    await draftSale(SI2, 'SI-0002', '2026-11-10', 30, 80, 14);
    await sales.post(COMPANY, USER, SI2);
    expect((await one<{ s: string }>(`SELECT status::text AS s FROM sales_invoices WHERE id='${SI2}'`)).s).toBe('POSTED');

    const shelf = await stock();
    show('closing stock (qty)', shelf.quantity.toFixed(4));
    show('closing stock (value)', shelf.value.toFixed(4));
    expect(shelf.quantity.toFixed(4)).toBe('70.0000');
    expect(shelf.value.toFixed(4)).toBe('3500.0000');
    expect((await balanceOf('5101')).toFixed(4)).toBe('1500.0000');
  });

  it('step 5: the trial balance balances and every account holds the hand-computed figure', async () => {
    const reports = new ReportsService(prisma as never);
    const tb = await reports.trialBalance(COMPANY, { from: '2026-01-01', to: EVERYTHING });

    show('trial balance total debit', tb.totals.debit);
    show('trial balance total credit', tb.totals.credit);
    show('trial balance difference', tb.totals.difference);
    expect(tb.totals.difference).toBe('0.0000');
    expect(tb.totals.debit).toBe(tb.totals.credit);
    expect(tb.totals.closingDebit).toBe(tb.totals.closingCredit);

    const closing = Object.fromEntries(tb.rows.map((row) => [row.code, row.closing]));
    const expected: Record<string, string> = {
      '1103': '2736.0000', // receivable
      '1104': '3500.0000', // inventory
      '1105': '700.0000', // VAT receivable
      '2101': '-5700.0000', // payable
      '2103': '-336.0000', // VAT payable
      '4101': '-2400.0000', // revenue
      '5101': '1500.0000', // cost of goods sold
    };
    for (const [code, value] of Object.entries(expected)) {
      show(`account ${code} closing`, closing[code] ?? '(missing)');
      expect(closing[code]).toBe(value);
    }
  });

  it('step 6: the profit and loss reads revenue 2,400 less cost 1,500, so 900', async () => {
    const reports = new ReportsService(prisma as never);
    const pnl = await reports.profitAndLoss(COMPANY, { from: '2026-01-01', to: EVERYTHING });

    show('revenue', pnl.totals.revenue);
    show('expenses', pnl.totals.expenses);
    show('net profit', pnl.totals.netProfit);
    expect(pnl.totals.revenue).toBe('2400.0000');
    expect(pnl.totals.expenses).toBe('1500.0000');
    expect(pnl.totals.netProfit).toBe('900.0000');
  });

  it('step 7: the balance sheet closes: assets 6,936 = liabilities 6,036 + result 900', async () => {
    const statements = new FinancialStatementsService(prisma as never);
    const sheet = await statements.balanceSheet(COMPANY, { asOf: EVERYTHING });
    const assets = new Prisma.Decimal(sheet.totals.assets);
    const liabilities = new Prisma.Decimal(sheet.totals.liabilities);
    const equity = new Prisma.Decimal(sheet.totals.equity);
    show('balance sheet difference', sheet.totals.difference);
    expect(sheet.isBalanced).toBe(true);
    show('assets', assets.toFixed(4));
    show('liabilities', liabilities.toFixed(4));
    show('equity including the result', equity.toFixed(4));
    expect(assets.toFixed(4)).toBe('6936.0000');
    expect(liabilities.toFixed(4)).toBe('6036.0000');
    expect(equity.toFixed(4)).toBe('900.0000');
    expect(assets.minus(liabilities).minus(equity).toFixed(4)).toBe('0.0000');
  });

  it('step 8: the stock valuation and the reconciliation centre agree with the ledger', async () => {
    const shelf = await stock();
    const unitCost = shelf.value.dividedBy(shelf.quantity);
    show('average cost per unit', unitCost.toFixed(4));
    expect(unitCost.toFixed(4)).toBe('50.0000');

    const audit = new AuditService(prisma as never);
    const center = new ReconciliationCenterService(
      prisma as never,
      new PartyReconciliationService(prisma as never),
      new FixedAssetsService(
        prisma as never,
        new DocumentNumberService(),
        new PostingService(
          new DocumentNumberService(),
          new FiscalPeriodsService(prisma as never, audit as never),
          new CostCentersService(prisma as never, audit as never),
        ),
        new AccountMapService(),
        audit as never,
        new WarehouseService(prisma as never, audit as never),
      ),
    );
    const answer = await center.center(COMPANY, { asOf: EVERYTHING });
    for (const section of answer.sections) {
      show(`reconciliation ${section.key}`, `${section.status} ${section.difference ?? ''}`.trim());
      expect(section.status).toBe('matched');
      expect(section.difference === null || new Prisma.Decimal(section.difference).isZero()).toBe(true);
    }
  });

  // A cost adjustment revalues a shelf without moving a single unit. It used to
  // write the value straight to the balance and the ledger and leave no stock
  // movement behind, so the shelf no longer equalled the movements that built
  // it and the reconciliation centre reported "inventory: difference 0.0000"
  // with an unexplained gap — the exact figure the installed proof failed on.
  it('step 9: a cost adjustment moves value and leaves a movement behind it', async () => {
    const audit = new AuditService(prisma as never);
    const adjustments = new CostAdjustmentsService(
      prisma as never,
      new StockLedgerService(),
      new PostingService(
        new DocumentNumberService(),
        new FiscalPeriodsService(prisma as never, audit as never),
        new CostCentersService(prisma as never, audit as never),
      ),
      new AccountMapService(),
      new DocumentNumberService(),
      audit as never,
    );
    await run(`INSERT INTO accounts (id,"companyId",code,"nameEn","nameAr",type,"isPostable","createdAt","updatedAt")
      VALUES ('${accountId('5107')}','${COMPANY}','5107','Inventory difference','فرق الجرد','EXPENSE',true,now(),now())
      ON CONFLICT DO NOTHING`);
    const adjustment = await adjustments.post(COMPANY, USER, {
      warehouseId: WAREHOUSE, itemId: ITEM, newUnitCost: 60, reason: 'إعادة تقييم', date: '2026-11-12',
    });
    show('cost adjustment difference', adjustment.difference);
    expect(adjustment.difference).toBe('700.0000');

    const shelf = await stock();
    show('stock after the adjustment (value)', shelf.value.toFixed(4));
    expect(shelf.quantity.toFixed(4)).toBe('70.0000');
    expect(shelf.value.toFixed(4)).toBe('4200.0000');
    expect((await balanceOf('1104')).toFixed(4)).toBe('4200.0000');

    const movements = await one<{ net: string }>(`SELECT coalesce(sum(CASE WHEN direction='IN' THEN "totalCost" ELSE -"totalCost" END),0)::text AS net
        FROM stock_movements WHERE "companyId"='${COMPANY}' AND "itemId"='${ITEM}'`);
    show('movements after the adjustment', movements.net);
    expect(new Prisma.Decimal(movements.net).toFixed(4)).toBe('4200.0000');

    const centre = new ReconciliationCenterService(
      prisma as never,
      new PartyReconciliationService(prisma as never),
      new FixedAssetsService(
        prisma as never,
        new DocumentNumberService(),
        new PostingService(
          new DocumentNumberService(),
          new FiscalPeriodsService(prisma as never, audit as never),
          new CostCentersService(prisma as never, audit as never),
        ),
        new AccountMapService(),
        audit as never,
        new WarehouseService(prisma as never, audit as never),
      ),
    );
    const answer = await centre.center(COMPANY, { asOf: EVERYTHING });
    const inventory = answer.sections.find((section) => section.key === 'inventory');
    show('reconciliation inventory after the adjustment', `${inventory?.status} ${inventory?.difference ?? ''} ${(inventory?.details as { movementGap?: string } | undefined)?.movementGap ?? ''}`.trim());
    expect(inventory?.status).toBe('matched');
    expect(inventory?.difference).toBe('0.0000');
    expect((inventory?.details as { movementGap?: string } | undefined)?.movementGap).toBe('0.0000');
  });
});
