import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { AuditService } from '../../common/audit/audit.service';
import { AccountMapService } from '../accounting/account-map.service';
import { CostCentersService } from '../accounting/cost-centers.service';
import { DocumentNumberService } from '../accounting/document-number.service';
import { FiscalPeriodsService } from '../accounting/fiscal-periods.service';
import { PostingService } from '../accounting/posting.service';
import { AgingService } from '../reports/aging.service';
import { ReportsService } from '../reports/reports.service';
import { PartiesService } from './parties.service';
import { PartyOffsetsService } from './party-offsets.service';

const CO = '11111111-1111-4111-8111-111111111111';
const BR = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const CUSTOMER = '55555555-5555-4555-8555-555555555501';
const SUPPLIER = '66666666-6666-4666-8666-666666666601';
const AR = '99999999-9999-4999-8999-000000001103';
const AP = '99999999-9999-4999-8999-000000002101';
const SALES = '99999999-9999-4999-8999-000000004101';
const PURCH = '99999999-9999-4999-8999-000000005201';
const SI1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01';
const PI1 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01';
const SI2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02';
const PI2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb02';

const vmReady =
  !!process.env.DATABASE_URL &&
  (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules');

/// The settlement between the two sides of one firm, on a real database.
///
/// The firm is a customer we sold 1000 to and a supplier we bought 700 from.
/// Settling 700 must leave the customer owing 300 and the supplier owing
/// nothing, and it must leave the two subledgers, the aging buckets and the
/// trial balance saying the same thing: one entry, Dr payables 700 / Cr
/// receivables 700, with the money never moving through a bank.
(vmReady ? describe : describe.skip)('settling one party against itself (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let offsets: PartyOffsetsService;
  let reports: ReportsService;
  let aging: AgingService;

  const seed = async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE companies, journal_entries, journal_lines, document_sequences, sales_invoices, sales_invoice_lines, purchase_invoices, purchase_invoice_lines, party_offsets, party_offset_lines, audit_logs CASCADE',
    );
    for (const stmt of [
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${CO}','CO','Company','شركة',now())`,
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BR}','${CO}','B1','Branch','فرع',now())`,
      `INSERT INTO users(id,"companyId",username,"fullNameEn","fullNameAr","passwordHash","updatedAt") VALUES ('${USER}','${CO}','u','U','م','x',now())`,
      `INSERT INTO accounts(id,"companyId",code,"nameEn","nameAr",type,"isPostable","isActive","updatedAt") VALUES
         ('${AR}','${CO}','1103','Receivables','مدينون','ASSET',true,true,now()),
         ('${AP}','${CO}','2101','Payables','دائنون','LIABILITY',true,true,now()),
         ('${SALES}','${CO}','4101','Sales','مبيعات','REVENUE',true,true,now()),
         ('${PURCH}','${CO}','5201','Purchases','مشتريات','EXPENSE',true,true,now())`,
      `INSERT INTO customers(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${CUSTOMER}','${CO}','C-100','Al Noor Trading','النور للتجارة',now())`,
      `INSERT INTO suppliers(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${SUPPLIER}','${CO}','S-100','Al Noor Trading','النور للتجارة',now())`,
      // We sold them 1000 on credit on 05/12, and bought 700 from them on 06/12.
      `INSERT INTO sales_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","customerId",status,"documentType","totalAmount","paidAmount","updatedAt")
         VALUES ('${SI1}','${CO}','${BR}','SI-1','2026-12-05','${CUSTOMER}','POSTED','INVOICE',1000,0,now())`,
      `INSERT INTO purchase_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","supplierId",status,"documentType","totalAmount","paidAmount","updatedAt")
         VALUES ('${PI1}','${CO}','${BR}','PI-1','2026-12-06','${SUPPLIER}','POSTED','INVOICE',700,0,now())`,
      // The control accounts carry the same two debts, so the difference
      // between a subledger and the ledger starts at zero.
      `INSERT INTO journal_entries(id,"companyId","branchId","entryNumber","entryDate",status,"totalDebit","totalCredit","sourceType","sourceId","sourceNumber","description","createdBy","updatedAt")
         VALUES (gen_random_uuid(),'${CO}','${BR}','JE-AR','2026-12-05','POSTED',1000,1000,'SALES_INVOICE','${SI1}','SI-1','بيع آجل','${USER}',now()),
                (gen_random_uuid(),'${CO}','${BR}','JE-AP','2026-12-06','POSTED',700,700,'PURCHASE_INVOICE','${PI1}','PI-1','شراء آجل','${USER}',now())`,
      `INSERT INTO journal_lines(id,"journalEntryId","lineNumber","accountId",debit,credit,description)
         SELECT gen_random_uuid(), id, 1, '${AR}'::uuid, 1000, 0, 'مدينون' FROM journal_entries WHERE "entryNumber" = 'JE-AR'
         UNION ALL SELECT gen_random_uuid(), id, 2, '${SALES}'::uuid, 0, 1000, 'مبيعات' FROM journal_entries WHERE "entryNumber" = 'JE-AR'
         UNION ALL SELECT gen_random_uuid(), id, 1, '${PURCH}'::uuid, 700, 0, 'مشتريات' FROM journal_entries WHERE "entryNumber" = 'JE-AP'
         UNION ALL SELECT gen_random_uuid(), id, 2, '${AP}'::uuid, 0, 700, 'دائنون' FROM journal_entries WHERE "entryNumber" = 'JE-AP'`,
    ]) {
      await prisma.$executeRawUnsafe(stmt);
    }
  };

  beforeAll(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    const audit = new AuditService(prisma as never);
    const numbers = new DocumentNumberService();
    const posting = new PostingService(numbers, new FiscalPeriodsService(prisma as never, audit as never), new CostCentersService(prisma as never, audit as never));
    offsets = new PartyOffsetsService(prisma as never, numbers, posting, new AccountMapService(), audit);
    reports = new ReportsService(prisma as never);
    aging = new AgingService(prisma as never);
    await seed();
  });

  afterAll(async () => { await prisma.$disconnect(); });

  const balances = async () => {
    const customers = await reports.customerBalances(CO, { asOf: '2026-12-31' });
    const suppliers = await reports.supplierBalances(CO, { asOf: '2026-12-31' });
    return {
      customers: customers.rows.map((row) => row.balance),
      suppliers: suppliers.rows.map((row) => row.balance),
    };
  };

  const trialBalance = async () => {
    const rows = await prisma.$queryRawUnsafe<Array<{ debit: string; credit: string }>>(
      `SELECT COALESCE(SUM(line.debit),0)::text AS debit, COALESCE(SUM(line.credit),0)::text AS credit
         FROM journal_lines line JOIN journal_entries entry ON entry.id = line."journalEntryId"
        WHERE entry."companyId" = '${CO}'`,
    );
    return { debit: Number(rows[0].debit), credit: Number(rows[0].credit) };
  };

  it('previews the most it may settle: the smaller of the two balances', async () => {
    const preview = await offsets.preview(CO, { customerId: CUSTOMER, supplierId: SUPPLIER, asOf: '2026-12-31' });
    expect(preview).toMatchObject({
      customerOpen: '1000.0000',
      supplierOpen: '700.0000',
      settleable: '700.0000',
    });
  });

  it('refuses more than the two sides can cover, and never posts a negative', async () => {
    const draft = await offsets.create(CO, USER, {
      customerId: CUSTOMER,
      supplierId: SUPPLIER,
      offsetDate: '2026-12-20',
      amount: '900',
    });
    await expect(offsets.post(CO, USER, draft.id)).rejects.toMatchObject({
      response: { code: 'PARTY_OFFSET_EXCEEDS_BALANCE' },
    });
    // Nothing was written: the document is still a draft and no entry exists.
    const row = await prisma.partyOffset.findUnique({ where: { id: draft.id } });
    expect(row?.status).toBe('DRAFT');
    expect(row?.journalEntryId).toBeNull();
    await expect(
      offsets.create(CO, USER, { customerId: CUSTOMER, supplierId: SUPPLIER, offsetDate: '2026-12-20', amount: '-5' }),
    ).rejects.toMatchObject({ response: { code: 'PARTY_OFFSET_AMOUNT_INVALID' } });
  });

  it('settles 700 of the 1000: customers 300, suppliers 0, aging and ledger agree', async () => {
    const draft = await offsets.create(CO, USER, {
      customerId: CUSTOMER,
      supplierId: SUPPLIER,
      offsetDate: '2026-12-20',
      amount: '700',
      reference: 'مقاصة ديسمبر',
    });
    const posted = await offsets.post(CO, USER, draft.id);
    expect(posted.journalEntryId).toBeTruthy();

    // The two balances the shop reads.
    const after = await balances();
    expect(after.customers).toEqual(['300.0000']);
    expect(after.suppliers).toEqual(['0.0000']);

    // The entry itself: payables debited, receivables credited, no cash.
    const lines = await prisma.journalLine.findMany({ where: { journalEntryId: posted.journalEntryId }, orderBy: { lineNumber: 'asc' } });
    expect(lines.map((line) => [line.accountId, Number(line.debit), Number(line.credit)])).toEqual([
      [AP, 700, 0],
      [AR, 0, 700],
    ]);

    // Both sides took the same 700: the purchase is closed and 300 of the
    // 1000 sale is left open.
    const purchase = await prisma.purchaseInvoice.findUnique({ where: { id: PI1 } });
    const sale = await prisma.salesInvoice.findUnique({ where: { id: SI1 } });
    expect(Number(purchase?.paidAmount)).toBe(700);
    expect(Number(sale?.paidAmount)).toBe(700);

    // Aging: the customer's 300 is still open and the supplier is empty; both
    // sides agree with their own control account.
    const custAging = await aging.receivables(CO, { asOf: '2026-12-31' } as never);
    const suppAging = await aging.payables(CO, { asOf: '2026-12-31' } as never);
    expect(custAging.totals.total).toBe('300.0000');
    expect(suppAging.totals.total).toBe('0.0000');
    expect(Number(custAging.totals.differenceFromLedger)).toBe(0);
    expect(Number(suppAging.totals.differenceFromLedger)).toBe(0);

    // The trial balance still balances after the settlement.
    const trial = await trialBalance();
    expect(trial.debit).toBe(trial.credit);
    const sums = await prisma.$queryRawUnsafe<Array<{ account: string; net: string }>>(
      `SELECT "accountId"::text AS account, COALESCE(SUM(debit) - SUM(credit), 0)::text AS net
         FROM journal_lines WHERE "accountId" IN ('${AR}','${AP}') GROUP BY 1`,
    );
    const net = (id: string) => Number(sums.find((row) => row.account === id)?.net ?? 0);
    expect(net(AR)).toBe(300);
    expect(net(AP)).toBe(0);

    // A posted settlement is not edited again.
    await expect(offsets.post(CO, USER, draft.id)).rejects.toMatchObject({ response: { code: 'PARTY_OFFSET_NOT_DRAFT' } });
  });

  it('cancels by mirroring the entry and giving the invoice its open amount back', async () => {
    const rows = await prisma.partyOffset.findMany({ where: { companyId: CO, status: 'POSTED' } });
    const reversed = await offsets.reverse(CO, USER, rows[0].id, 'مقاصة غلط');
    expect(reversed.status).toBe('reversed');

    const after = await balances();
    expect(after.customers).toEqual(['1000.0000']);
    expect(after.suppliers).toEqual(['700.0000']);
    const purchase = await prisma.purchaseInvoice.findUnique({ where: { id: PI1 } });
    expect(Number(purchase?.paidAmount)).toBe(0);

    // The original document is untouched; the cancellation is its own entry.
    const original = await prisma.partyOffset.findUnique({ where: { id: rows[0].id } });
    expect(original?.amount.toString()).toBe('700');
    const trial = await trialBalance();
    expect(trial.debit).toBe(trial.credit);
    await expect(offsets.reverse(CO, USER, rows[0].id)).rejects.toMatchObject({ response: { code: 'ONLY_POSTED_REVERSE' } });
  });

  // A settlement is a movement on the partner's statement like any other, and a
  // cancelled one must not vanish: the shop reads the sheet to answer "where did
  // the money go", so both the offset and the entry that cancelled it stand there.
  it('the statement carries the settlement, and the mirror that cancelled it', async () => {
    const parties = new PartiesService(prisma as never, new AuditService(prisma as never));

    // The window has to reach today, not just the day the settlement was dated: the
// cancellation is written when it happens, so a window that ends on the anchor
// date silently drops it the morning after.
    const customer = await parties.statement(CO, 'customer', CUSTOMER, { to: '2099-12-31' });
    const offsetRow = customer.rows.find((row) => row.type === 'PARTY_OFFSET');
    const mirrorRow = customer.rows.find((row) => row.type === 'PARTY_OFFSET_REVERSAL');
    expect(offsetRow).toBeDefined();
    expect(mirrorRow).toBeDefined();
    // The settlement lowered what the customer owed, so it credits them; the
    // mirror gives it back, so it debits.
    expect(offsetRow).toMatchObject({ credit: '700.0000', debit: '0.0000', status: 'REVERSED' });
    expect(mirrorRow).toMatchObject({ debit: '700.0000', credit: '0.0000' });
    expect(customer.closingBalance).toBe('1000.0000');

    const supplier = await parties.statement(CO, 'supplier', SUPPLIER, { to: '2099-12-31' });
    const supplierOffset = supplier.rows.find((row) => row.type === 'PARTY_OFFSET');
    const supplierMirror = supplier.rows.find((row) => row.type === 'PARTY_OFFSET_REVERSAL');
    expect(supplierOffset).toMatchObject({ debit: '700.0000', credit: '0.0000' });
    expect(supplierMirror).toMatchObject({ credit: '700.0000', debit: '0.0000' });
    // The statement is debit-positive, so a supplier we owe 700 closes at -700.
    expect(supplier.closingBalance).toBe('-700.0000');
  });

  it('settles the oldest invoice first, not the largest', async () => {
    await prisma.$executeRawUnsafe(
      `INSERT INTO sales_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","customerId",status,"documentType","totalAmount","paidAmount","updatedAt")
         VALUES ('${SI2}','${CO}','${BR}','SI-2','2026-12-10','${CUSTOMER}','POSTED','INVOICE',400,0,now())`,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO purchase_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","supplierId",status,"documentType","totalAmount","paidAmount","updatedAt")
         VALUES ('${PI2}','${CO}','${BR}','PI-2','2026-12-11','${SUPPLIER}','POSTED','INVOICE',400,0,now())`,
    );
    const draft = await offsets.create(CO, USER, {
      customerId: CUSTOMER,
      supplierId: SUPPLIER,
      offsetDate: '2026-12-21',
      amount: '400',
    });
    await offsets.post(CO, USER, draft.id);
    const detail = await offsets.findOne(CO, draft.id);
    const sales = detail.lines.filter((line) => line.side === 'sales');
    // The older sale (05/12) is closed before the newer one (10/12).
    expect(sales).toEqual([{ side: 'sales', invoiceId: SI1, amount: '400.0000' }]);
    const sale2 = await prisma.salesInvoice.findUnique({ where: { id: SI2 } });
    expect(Number(sale2?.paidAmount)).toBe(0);
    const after = await balances();
    expect(after.customers).toEqual(['1000.0000']);
    expect(after.suppliers).toEqual(['700.0000']);
  });

  it('closes the document when the setting is off', async () => {
    await prisma.companySetting.upsert({
      where: { companyId: CO },
      create: { companyId: CO, partyOffsetEnabled: false, updatedAt: new Date() } as never,
      update: { partyOffsetEnabled: false },
    });
    const draft = await offsets.create(CO, USER, {
      customerId: CUSTOMER,
      supplierId: SUPPLIER,
      offsetDate: '2026-12-22',
      amount: '100',
    });
    await expect(offsets.post(CO, USER, draft.id)).rejects.toMatchObject({ response: { code: 'PARTY_OFFSET_DISABLED' } });
    await prisma.companySetting.update({ where: { companyId: CO }, data: { partyOffsetEnabled: true } });
    await expect(offsets.post(CO, USER, draft.id)).resolves.toMatchObject({ offsetNumber: expect.stringContaining('POF') });
  });
});
