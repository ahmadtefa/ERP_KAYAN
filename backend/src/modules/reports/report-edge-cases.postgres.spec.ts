import { randomUUID } from 'node:crypto';

import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { AccountMapService } from '../accounting/account-map.service';
import { CostCentersService } from '../accounting/cost-centers.service';
import { DocumentNumberService } from '../accounting/document-number.service';
import { FiscalPeriodsService } from '../accounting/fiscal-periods.service';
import { PostingService } from '../accounting/posting.service';
import { ReportsService } from './reports.service';
import { VatReturnService } from './vat-return.service';

const A = '11111111-1111-4111-8111-111111111111';
const B = '11111111-1111-4111-8111-222222222222';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const BRANCH_B = '22222222-2222-4222-8222-333333333333';
const USER = '33333333-3333-4333-8333-333333333333';
const WH = '44444444-4444-4444-8444-444444444401';
const C1 = '55555555-5555-4555-8555-555555555501';
const ITEM = '77777777-7777-4777-8777-777777777701';
const CASH = '99999999-9999-4999-8999-000000001101';
const AR = '99999999-9999-4999-8999-000000001103';
const INV = '99999999-9999-4999-8999-000000001104';
const VAT = '99999999-9999-4999-8999-000000002103';
const REV = '99999999-9999-4999-8999-000000004101';
const RET = '99999999-9999-4999-8999-000000004102';
const COGS = '99999999-9999-4999-8999-000000005101';

const vmReady =
  !!process.env.DATABASE_URL &&
  (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules');

/// The filters and the empty answers, on a real database: a period with no
/// document, a period before the first document, a party whose movements
/// cancel out, a credit note that covers its invoice, a zero-rate sale, a
/// company with nothing in it, and a second company's books that must never
/// appear in the first one's report.
(vmReady ? describe : describe.skip)('report edge cases (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let posting: PostingService;
  let reports: ReportsService;
  let vat: VatReturnService;

  const entry = async (date: string, sourceType: string, number: string, lines: Array<[string, string, string]>) => {
    await prisma.$transaction(async (tx) => {
      await posting.post(tx as never, {
        companyId: A,
        branchId: BRANCH,
        userId: USER,
        entryDate: new Date(`${date}T00:00:00.000Z`),
        description: number,
        sourceType: sourceType as never,
        sourceId: randomUUID() as never,
        sourceNumber: number,
        lines: lines.map(([accountId, debit, credit]) => ({ accountId, debit, credit, description: number })),
      });
    });
  };

  const invoice = async (opts: {
    id: string; number: string; date: string; customerId: string; type: 'INVOICE' | 'CREDIT_NOTE';
    base: string; tax: string; total: string; paid: string; cost: string; qty: number; unit: number; rate: number; original?: string;
  }) => {
    await prisma.$executeRawUnsafe(
      `INSERT INTO sales_invoices(id,"companyId","branchId","warehouseId","invoiceNumber","invoiceDate","customerId",status,"documentType","originalInvoiceId","subTotal","taxAmount","totalAmount","paidAmount","costOfGoods",currency,"updatedAt")
       VALUES ('${opts.id}','${A}','${BRANCH}','${WH}','${opts.number}','${opts.date}','${opts.customerId}','POSTED','${opts.type}',
               ${opts.original ? `'${opts.original}'` : 'NULL'},${opts.base},${opts.tax},${opts.total},${opts.paid},${opts.cost},'EGP',now())`,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO sales_invoice_lines(id,"invoiceId","lineNumber","itemId",description,quantity,"unitPrice","taxRate","taxAmount","lineTotal","unitCost","costTotal","returnedQuantity")
       VALUES (gen_random_uuid(),'${opts.id}',1,'${ITEM}','صنف',${opts.qty},${opts.unit},${opts.rate},${opts.tax},${opts.base},60,${opts.cost},0)`,
    );
  };

  beforeAll(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await prisma.$executeRawUnsafe(
      'TRUNCATE companies, journal_entries, journal_lines, document_sequences, sales_invoices, sales_invoice_lines, purchase_invoices, purchase_invoice_lines, stock_movements, warehouse_stock_balances CASCADE',
    );
    const accounts: Array<[string, string, string, string]> = [
      [CASH, '1101', 'Cash', 'نقدية'],
      [AR, '1103', 'Receivables', 'مدينون'],
      [INV, '1104', 'Inventory', 'مخزون'],
      [VAT, '2103', 'VAT payable', 'ضريبة مستحقة'],
      [REV, '4101', 'Sales', 'مبيعات'],
      [RET, '4102', 'Sales returns', 'مردودات'],
      [COGS, '5101', 'Cost of goods sold', 'تكلفة المبيعات'],
    ];
    for (const stmt of [
      // The installation runs one company unless the switch says otherwise; this spec
      // needs a second set of books to prove the first one never shows them.
      `INSERT INTO installation_flags(key,enabled) VALUES ('multi_company', true) ON CONFLICT (key) DO UPDATE SET enabled = true`,
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${A}','A','Company A','شركة أ',now()),('${B}','B','Company B','شركة ب',now())`,
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BRANCH}','${A}','B1','Branch','فرع',now()),('${BRANCH_B}','${B}','B2','Branch B','فرع ب',now())`,
      `INSERT INTO users(id,"companyId",username,"fullNameEn","fullNameAr","passwordHash","updatedAt") VALUES ('${USER}','${A}','u','U','م','x',now())`,
      `INSERT INTO warehouses(id,"companyId","branchId",code,"nameEn","nameAr","isActive","updatedAt") VALUES ('${WH}','${A}','${BRANCH}','W1','Store','مخزن',true,now())`,
      `INSERT INTO items(id,"companyId",code,"nameEn","nameAr",unit,"isStockTracked","isActive","salePrice","purchasePrice","updatedAt")
         VALUES ('${ITEM}','${A}','I1','Item','صنف','قطعة',true,true,100,60,now())`,
      `INSERT INTO customers(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${C1}','${A}','C1','Customer 1','عميل 1',now())`,
      `INSERT INTO fiscal_periods(id,"companyId",code,"nameEn","nameAr","startDate","endDate",status,"updatedAt")
         VALUES (gen_random_uuid(),'${A}','2026','2026','٢٠٢٦','2026-01-01','2026-12-31','OPEN',now())`,
      ...accounts.map(([id, code, en, ar]) =>
        `INSERT INTO accounts(id,"companyId",code,"nameEn","nameAr",type,"isPostable","isActive","updatedAt")
           VALUES ('${id}','${A}','${code}','${en}','${ar}',
             (CASE WHEN '${code}' LIKE '1%' THEN 'ASSET' WHEN '${code}' LIKE '2%' THEN 'LIABILITY'
                   WHEN '${code}' LIKE '3%' THEN 'EQUITY' WHEN '${code}' LIKE '4%' THEN 'REVENUE' ELSE 'EXPENSE' END)::"AccountType",
             true,true,now())`),
    ]) {
      await prisma.$executeRawUnsafe(stmt);
    }

    const audit = { record: async () => undefined } as never;
    posting = new PostingService(new DocumentNumberService(), new FiscalPeriodsService(prisma as never, audit), new CostCentersService(prisma as never, audit));
    reports = new ReportsService(prisma as never);
    vat = new VatReturnService(prisma as never);

    // 1. A sale on 05/12 that leaves 1000 owed: base 1000, VAT 150, cost 600.
    await invoice({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01', number: 'SI-1', date: '2026-12-05', customerId: C1, type: 'INVOICE', base: '1000', tax: '150', total: '1150', paid: '150', cost: '600', qty: 10, unit: 100, rate: 15 });
    await entry('2026-12-05', 'SALES_INVOICE', 'SI-1', [[AR, '1150', '0'], [REV, '0', '1000'], [VAT, '0', '150']]);
    await entry('2026-12-05', 'SALES_INVOICE', 'SI-1-COST', [[COGS, '600', '0'], [INV, '0', '600']]);

    // 2. A sale on 06/12 that a credit note takes back in full: base 200, VAT 30, cost 120.
    await invoice({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02', number: 'SI-2', date: '2026-12-06', customerId: C1, type: 'INVOICE', base: '200', tax: '30', total: '230', paid: '0', cost: '120', qty: 2, unit: 100, rate: 15 });
    await entry('2026-12-06', 'SALES_INVOICE', 'SI-2', [[AR, '230', '0'], [REV, '0', '200'], [VAT, '0', '30']]);
    await entry('2026-12-06', 'SALES_INVOICE', 'SI-2-COST', [[COGS, '120', '0'], [INV, '0', '120']]);
    await invoice({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa03', number: 'CN-1', date: '2026-12-06', customerId: C1, type: 'CREDIT_NOTE', base: '200', tax: '30', total: '230', paid: '0', cost: '120', qty: 2, unit: 100, rate: 15, original: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02' });
    await entry('2026-12-06', 'SALES_RETURN', 'CN-1', [[RET, '200', '0'], [VAT, '30', '0'], [AR, '0', '230']]);
    await entry('2026-12-06', 'SALES_RETURN', 'CN-1-COST', [[INV, '120', '0'], [COGS, '0', '120']]);

    // 3. A zero-rate sale on 08/12: base 50, no VAT, cost 30.
    await invoice({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa04', number: 'SI-3', date: '2026-12-08', customerId: C1, type: 'INVOICE', base: '50', tax: '0', total: '50', paid: '50', cost: '30', qty: 1, unit: 50, rate: 0 });
    await entry('2026-12-08', 'SALES_INVOICE', 'SI-3', [[CASH, '50', '0'], [REV, '0', '50']]);
    await entry('2026-12-08', 'SALES_INVOICE', 'SI-3-COST', [[COGS, '30', '0'], [INV, '0', '30']]);
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it('a period with no document answers with nothing, and does not touch the position', async () => {
    const sales = await reports.customerBalances(A, { asOf: '2026-12-31' });
    // The position still stands: 1000 left on SI-1, and SI-2/CN-1 cancel, SI-3 is paid.
    expect(sales.rows).toHaveLength(1);
    expect(sales.rows[0].balance).toBe('1000.0000');
    const pnl = await reports.profitAndLoss(A, { from: '2026-12-10', to: '2026-12-12' });
    const revenue = (pnl.revenue ?? []).reduce((sum: number, r: { amount: string }) => sum + Number(r.amount), 0);
    const expenses = (pnl.expenses ?? []).reduce((sum: number, r: { amount: string }) => sum + Number(r.amount), 0);
    expect(revenue).toBe(0);
    expect(expenses).toBe(0);
  });

  it('a period before the first document answers with nothing at all', async () => {
    const trial = await reports.trialBalance(A, { from: '2026-11-01', to: '2026-11-30' });
    const debit = trial.rows.reduce((sum: number, r: { debit: string }) => sum + Number(r.debit), 0);
    const credit = trial.rows.reduce((sum: number, r: { credit: string }) => sum + Number(r.credit), 0);
    expect(debit).toBe(0);
    expect(credit).toBe(0);
  });

  it('a credit note that covers its invoice nets to zero in profit and loss and in VAT', async () => {
    const pnl = await reports.profitAndLoss(A, { from: '2026-12-06', to: '2026-12-06' });
    const revenue = (pnl.revenue ?? []).reduce((sum: number, r: { amount: string }) => sum + Number(r.amount), 0);
    const expenses = (pnl.expenses ?? []).reduce((sum: number, r: { amount: string }) => sum + Number(r.amount), 0);
    // 200 sold, 200 returned; 120 cost in, 120 cost back.
    expect(revenue).toBe(0);
    expect(expenses).toBe(0);
    const vatDay = await vat.report(A, { from: '2026-12-06', to: '2026-12-06' });
    expect(vatDay.totals.outputTax).toBe('0.0000');
    expect(vatDay.position).toBe('NIL');
  });

  it('a zero-rate sale adds its base and no tax', async () => {
    const vatDay = await vat.report(A, { from: '2026-12-08', to: '2026-12-08' });
    expect(vatDay.totals.outputTax).toBe('0.0000');
    expect(vatDay.output.taxableBase).toBe('50.0000');
  });

  it('the whole period adds up the way the ledger does', async () => {
    const trial = await reports.trialBalance(A, { from: '2026-12-01', to: '2026-12-31' });
    const byCode = new Map(trial.rows.map((r) => [r.code, r]));
    // Cash 50 in, receivables 1150 + 230 - 230, VAT 150 + 30 - 30, revenue 1000 + 200 + 50 - 200, cost 600 + 120 + 30 - 120.
    expect(byCode.get('1101')?.closing).toBe('50.0000');
    expect(byCode.get('1103')?.closing).toBe('1150.0000');
    expect(byCode.get('2103')?.closing).toBe('-150.0000');
    expect(byCode.get('4101')?.closing).toBe('-1250.0000');
    expect(byCode.get('4102')?.closing).toBe('200.0000');
    expect(byCode.get('5101')?.closing).toBe('630.0000');
    const debit = trial.rows.reduce((sum: number, r: { debit: string }) => sum + Number(r.debit), 0);
    const credit = trial.rows.reduce((sum: number, r: { credit: string }) => sum + Number(r.credit), 0);
    expect(debit).toBe(credit);
  });

  it('a company with no document reports zeros, and never shows the other company', async () => {
    const trialB = await reports.trialBalance(B, { from: '2026-12-01', to: '2026-12-31' });
    expect(trialB.rows).toHaveLength(0);
    const balancesB = await reports.customerBalances(B, { asOf: '2026-12-31' });
    expect(balancesB.rows).toHaveLength(0);
    expect(balancesB.totalBalance).toBe('0.0000');
    const vatB = await vat.report(B, { from: '2026-12-01', to: '2026-12-31' });
    expect(vatB.totals.outputTax).toBe('0.0000');
    // And company A's own figures are untouched by asking for B.
    const balancesA = await reports.customerBalances(A, { asOf: '2026-12-31' });
    expect(balancesA.totalBalance).toBe('1000.0000');
  });

  it('a reversed period is refused in words, not answered with a wrong number', async () => {
    await expect(reports.profitAndLoss(A, { from: '2026-12-08', to: '2026-12-06' })).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DATE_RANGE_REVERSED' }),
    });
  });
});
