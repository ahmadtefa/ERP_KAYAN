import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { AccountMapService } from '../accounting/account-map.service';
import { CostCentersService } from '../accounting/cost-centers.service';
import { DocumentNumberService } from '../accounting/document-number.service';
import { FiscalPeriodsService } from '../accounting/fiscal-periods.service';
import { PostingService } from '../accounting/posting.service';
import { CashVouchersService } from '../cash/cash-vouchers.service';
import { ReturnsService } from './returns.service';

const Decimal = Prisma.Decimal;
const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const GL_EGP = 'b0000000-0000-4000-8000-a00000000011';
const GL_USD = 'b0000000-0000-4000-8000-a00000000012';
const AR = 'a0000000-0000-4000-8000-0000000000a1';
const OTHER_INCOME = 'a0000000-0000-4000-8000-0000000000a3';
const BANK_EGP = 'b0000000-0000-4000-8000-b00000000011';
const BANK_USD = 'b0000000-0000-4000-8000-b00000000012';
const CUST = 'c0000000-0000-4000-8000-000000000001';
const OTHER_CUST = 'c0000000-0000-4000-8000-000000000002';

jest.setTimeout(120_000);
const vmReady =
  !!process.env.DATABASE_URL &&
  (process.execArgv.includes('--experimental-vm-modules') || (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules'));

/// Returns against a foreign-currency sales invoice: the receivable leaves at the invoice's
/// own rate, the cash arrives at the receipt's rate, and the difference is a realised exchange
/// gain or loss. Real migrated PostgreSQL.
(vmReady ? describe : describe.skip)('settling a foreign-currency sales invoice (real schema)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let prisma: any;
  let vouchers: CashVouchersService;
  let returns: ReturnsService;
  let seq = 0;
  const run = (sql: string) => prisma.$executeRawUnsafe(sql);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const query = (sql: string) => prisma.$queryRawUnsafe(sql) as Promise<Array<Record<string, any>>>;

  /** A posted invoice of 34.20 USD booked at 50, so 1,710.00 in company currency. */
  const invoice = async (customer = CUST) => {
    seq += 1;
    const id = `d0000000-0000-4000-8000-0000000000${String(seq).padStart(2, '0')}`;
    await run(`INSERT INTO sales_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","customerId","updatedAt",status,"documentType","subTotal","taxAmount","totalAmount","paidAmount")
               VALUES ('${id}','${COMPANY}','${BRANCH}','SI-${seq}','2026-03-01','${customer}',now(),'POSTED','INVOICE',1500,210,1710,0)`);
    await run(`INSERT INTO sales_invoice_fx("invoiceId","companyId",currency,rate,"rateSource","foreignSubTotal","foreignTaxAmount","foreignTotal")
               VALUES ('${id}','${COMPANY}','USD',50,'TYPED',30,4.2,34.2)`);
    return id;
  };
  const receipt = (cash: string, amount: string, allocations: Array<{ salesInvoiceId: string; amount: string }>, extra: Record<string, unknown> = {}) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vouchers.create(COMPANY, BRANCH, USER, { kind: 'RECEIPT', cashAccountId: cash, voucherDate: '2026-03-10', amount, customerId: CUST, allocations, ...extra } as never,
      // typed by a user who may approve it, as the controller sends in production
      { canApprove: true }) as Promise<any>;
  const lines = (voucherId: string) =>
    query(`SELECT l."accountId", l.debit::text AS debit, l.credit::text AS credit
             FROM journal_lines l JOIN journal_entries e ON e.id = l."journalEntryId"
            WHERE e."sourceId" = '${voucherId}' AND e."sourceType" = 'CASH_VOUCHER' ORDER BY e."createdAt", l."lineNumber"`);
  /** A posted credit note for the invoice, then the foreign step a posting runs inside its transaction. */
  const creditNote = async (inv: string, total: string) => {
    seq += 1;
    const id = `e0000000-0000-4000-8000-0000000000${String(seq).padStart(2, '0')}`;
    await run(`INSERT INTO sales_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","customerId","updatedAt",status,"documentType","subTotal","taxAmount","totalAmount","paidAmount","originalInvoiceId")
               VALUES ('${id}','${COMPANY}','${BRANCH}','CN-${seq}','2026-03-05','${CUST}',now(),'POSTED','CREDIT_NOTE',${total},0,${total},0,'${inv}')`);
    return id;
  };
  const applyReturn = (inv: string, id: string, total: string) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prisma.$transaction((tx: any) => (returns as any).applyForeignReturn(tx, 'sales', COMPANY, id, inv, new Decimal(total)));
  const undoReturn = (id: string) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prisma.$transaction((tx: any) => (returns as any).undoForeignReturn(tx, 'sales', COMPANY, id));
  const state = async (id: string) => (await query(`SELECT i."paidAmount"::text AS paid, f."foreignPaid"::text AS fpaid, f."foreignReturned"::text AS fret FROM sales_invoices i JOIN sales_invoice_fx f ON f."invoiceId" = i.id WHERE i.id = '${id}'`))[0];

  beforeAll(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await run('TRUNCATE companies CASCADE');
    await run(`INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${COMPANY}','CO','Company','شركة',now())`);
    await run(`INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BRANCH}','${COMPANY}','A','A','أ',now())`);
    await run(`INSERT INTO users(id,"companyId",username,"fullNameEn","fullNameAr","passwordHash","updatedAt") VALUES ('${USER}','${COMPANY}','fx','Fx','ش','x',now())`);
    await run(`INSERT INTO accounts(id,"companyId",code,"nameEn","nameAr",type,"updatedAt") VALUES
      ('${AR}','${COMPANY}','1103','Receivable','عملاء','ASSET',now()),
      ('a0000000-0000-4000-8000-0000000000a2','${COMPANY}','2101','Payable','موردون','LIABILITY',now()),
      ('${OTHER_INCOME}','${COMPANY}','4103','Other income','إيرادات أخرى','REVENUE',now()),
      ('${GL_EGP}','${COMPANY}','1011','Bank','بنك','ASSET',now()),
      ('${GL_USD}','${COMPANY}','1012','Dollar bank','بنك دولار','ASSET',now())`);
    await run(`INSERT INTO cash_accounts(id,"companyId","branchId",code,"nameEn","nameAr",kind,"accountId",currency,"updatedAt") VALUES
      ('${BANK_EGP}','${COMPANY}','${BRANCH}','BKE','Bank','بنك','BANK','${GL_EGP}','EGP',now()),
      ('${BANK_USD}','${COMPANY}','${BRANCH}','BKU','Dollar bank','بنك دولار','BANK','${GL_USD}','USD',now())`);
    await run(`INSERT INTO customers(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES
      ('${CUST}','${COMPANY}','C','C','ع',now()), ('${OTHER_CUST}','${COMPANY}','D','D','د',now())`);
    await run(`INSERT INTO currencies(id,"companyId",code,"nameAr","nameEn") VALUES (gen_random_uuid(),'${COMPANY}','USD','دولار','Dollar')`);
    const numbers = new DocumentNumberService();
    const audit: never = { record: async () => {}, recordRequired: async () => {} } as never;
    const posting = new PostingService(numbers, new FiscalPeriodsService(prisma as never, audit), new CostCentersService(prisma as never, audit));
    returns = new ReturnsService(prisma as never, numbers, posting, new AccountMapService(), audit, null as never);
    vouchers = new CashVouchersService(prisma as never, numbers, posting, new AccountMapService(), audit);
  });
  afterAll(async () => { await prisma.$disconnect(); });

  it('a part return takes its foreign share at the invoice rate, and reversing it puts exactly that back', async () => {
    const inv = await invoice();
    const cn = await creditNote(inv, '855');
    await applyReturn(inv, cn, '855');
    expect(await state(inv)).toEqual({ paid: '0.0000', fpaid: '0.0000', fret: '17.1000' });
    await undoReturn(cn);
    expect(await state(inv)).toEqual({ paid: '0.0000', fpaid: '0.0000', fret: '0.0000' });
  });

  it('after a part return only the rest can be paid, and the last payment clears the invoice', async () => {
    const inv = await invoice();
    const cn = await creditNote(inv, '855');
    await applyReturn(inv, cn, '855');
    await expect(receipt(BANK_USD, '20', [{ salesInvoiceId: inv, amount: '20' }], { exchangeRate: '50' })).rejects.toMatchObject({ response: { code: 'VOUCHER_INVOICE_OVERPAID' } });
    const rest = await receipt(BANK_USD, '17.10', [{ salesInvoiceId: inv, amount: '17.10' }], { exchangeRate: '50' });
    await vouchers.post(COMPANY, USER, rest.id);
    expect(await state(inv)).toEqual({ paid: '855.0000', fpaid: '17.1000', fret: '17.1000' });
  });

  it('a company-currency receipt after a return clears the foreign balance too', async () => {
    const inv = await invoice();
    const cn = await creditNote(inv, '855');
    await applyReturn(inv, cn, '855');
    const rest = await receipt(BANK_EGP, '855', [{ salesInvoiceId: inv, amount: '855' }]);
    await vouchers.post(COMPANY, USER, rest.id);
    expect(await state(inv)).toEqual({ paid: '855.0000', fpaid: '17.1000', fret: '17.1000' });
  });

  it('returning the whole invoice takes the whole foreign balance, and a return above what is unpaid is refused', async () => {
    const inv = await invoice();
    const part = await receipt(BANK_USD, '10', [{ salesInvoiceId: inv, amount: '10' }], { exchangeRate: '50' });
    await vouchers.post(COMPANY, USER, part.id);
    const tooBig = await creditNote(inv, '1300');
    await expect(applyReturn(inv, tooBig, '1300')).rejects.toMatchObject({ response: { code: 'RETURN_FX_EXCEEDS_UNPAID' } });
    // The refused credit note was never posted, so it must not count against the next one.
    await run(`DELETE FROM sales_invoices WHERE id = '${tooBig}'`);
    const cn = await creditNote(inv, '1210');
    await applyReturn(inv, cn, '1210');
    expect(await state(inv)).toEqual({ paid: '500.0000', fpaid: '10.0000', fret: '24.2000' });
  });
});
